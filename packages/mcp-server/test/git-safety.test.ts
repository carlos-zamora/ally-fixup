/**
 * Git safety (§8): for any set of fix groups, every emitted commit cherry-picks
 * cleanly onto the base on its own, or carries a declared dependency; the
 * user's branch and working tree are never modified.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { assertOwnWorktree, commit, git as gitRun, GitError, setRunRef, worktreeBase } from "../src/git.js";
import type { FixGroup } from "../src/model.js";
import { startRun } from "../src/pipeline/context.js";
import { checkCherryPickTool, cleanupRunTool, gitCommitFixTool, prepareFixWorktreeTool, stackCommitsTool } from "../src/pipeline/fix.js";
import { recordDecisionTool } from "../src/pipeline/triage.js";
import { loadRun, updateRun } from "../src/runStore.js";
import { git, removeRepo, tempRepo } from "./helpers.js";

const repos: string[] = [];
afterEach(() => {
  while (repos.length) removeRepo(repos.pop()!);
});

const FILES = ["a.html", "b.html", "c.html", "d.html"];
const LINES = 30;

function makeRepo(): string {
  const files: Record<string, string> = {};
  for (const f of FILES) files[f] = Array.from({ length: LINES }, (_, i) => `<p id="${f}-${i}">line ${i}</p>`).join("\n") + "\n";
  const repo = tempRepo(files);
  repos.push(repo);
  return repo;
}

function group(id: string, file: string): FixGroup {
  return { id, ruleId: "label", ruleIds: ["label"], tool: "axe-core", component: file, files: [file], findingIds: [], class: "auto", wcag: ["1.3.1"], mappingConfidence: 0.9 };
}

function editLine(wt: string, file: string, line: number, text: string): void {
  const p = path.join(wt, file);
  const lines = readFileSync(p, "utf8").split("\n");
  lines[line] = text;
  writeFileSync(p, lines.join("\n"));
}

async function setup(repo: string, groups: FixGroup[]) {
  const { run } = await startRun({ root: repo });
  await updateRun(repo, run.id, (r) => {
    r.groups = groups;
    r.groupState = Object.fromEntries(groups.map((g) => [g.id, { notes: [] }]));
  });
  return run.id;
}

async function fix(repo: string, runId: string, g: FixGroup, line: number, redo = false) {
  const prep = await prepareFixWorktreeTool({ root: repo, runId, groupId: g.id, redo });
  editLine(prep.worktree, g.files[0]!, line, `<label for="x-${g.id}">fixed by ${g.id}</label>`);
  return gitCommitFixTool({ root: repo, runId, groupId: g.id, subject: `label the field (${g.id})`, body: "Inputs had no label. Add one." });
}

describe("git safety", () => {
  it("property: separate fixes always cherry-pick cleanly onto the base, user branch untouched", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Each group edits one line; groups never share a file+line neighbourhood.
        fc.uniqueArray(fc.record({ file: fc.constantFrom(...FILES), slot: fc.integer({ min: 0, max: 2 }) }), { minLength: 1, maxLength: 4, selector: (x) => `${x.file}:${x.slot}` }),
        async (edits) => {
          const repo = makeRepo();
          const headBefore = git(repo, "rev-parse", "HEAD");
          const groups = edits.map((e, i) => group(`FG-${String(i + 1).padStart(2, "0")}`, e.file));
          const runId = await setup(repo, groups);
          for (const [i, e] of edits.entries()) {
            const c = await fix(repo, runId, groups[i]!, 2 + e.slot * 10);
            expect(c.parent).toBe(headBefore); // parented on the base
            expect(c.message).toMatch(/A11y-Finding: FG-\d\d/);
            expect(c.message).toMatch(new RegExp(`A11y-Run: ${runId}`));
          }
          const stacked = await stackCommitsTool({ root: repo, runId });
          expect(stacked.conflicts).toEqual([]);
          const check = await checkCherryPickTool({ root: repo, runId });
          expect(check.clean).toBe(edits.length);

          // The user's branch, HEAD and working tree are unchanged.
          expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore);
          expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("main");
          expect(git(repo, "status", "--porcelain")).toBe("");
          // Standalone refs exist for every group.
          for (const g of groups) expect(git(repo, "rev-parse", `refs/a11y-fixup/${runId}/${g.id}`)).toMatch(/^[0-9a-f]{40}$/);
          await cleanupRunTool({ root: repo, runId });
        },
      ),
      { numRuns: 4 },
    );
  }, 240_000);

  it("overlapping fixes: stacking reports the conflict; a declared dependency makes them independent again", async () => {
    const repo = makeRepo();
    const g1 = group("FG-01", "a.html");
    const g2 = group("FG-02", "a.html");
    const runId = await setup(repo, [g1, g2]);
    await fix(repo, runId, g1, 5);
    await fix(repo, runId, g2, 5);
    const first = await stackCommitsTool({ root: repo, runId });
    expect(first.conflicts.map((c) => c.groupId)).toEqual(["FG-02"]);

    await recordDecisionTool({ root: repo, runId, decision: { type: "dependsOn", groupId: "FG-02", dependsOn: ["FG-01"], reason: "same line" } });
    const redo = await fix(repo, runId, g2, 5, true);
    expect(redo.message).toMatch(/A11y-Depends-On: FG-01/);
    const run = await loadRun(repo, runId);
    expect(redo.parent).not.toBe(run.baseSha);

    const second = await stackCommitsTool({ root: repo, runId });
    expect(second.conflicts).toEqual([]);
    const check = await checkCherryPickTool({ root: repo, runId });
    expect(check.results.find((r) => r.groupId === "FG-01")).toMatchObject({ clean: true, onto: "base" });
    expect(check.results.find((r) => r.groupId === "FG-02")).toMatchObject({ clean: true, onto: "base + FG-01" });
    await cleanupRunTool({ root: repo, runId });
  }, 120_000);

  it("refuses commits above the size limit unless the user approved", async () => {
    const repo = makeRepo();
    const g = group("FG-01", "a.html");
    const { run } = await startRun({ root: repo, overrides: { grouping: { maxChangedLinesPerGroup: 2 } } });
    await updateRun(repo, run.id, (r) => {
      r.groups = [g];
      r.groupState = { "FG-01": { notes: [] } };
    });
    const prep = await prepareFixWorktreeTool({ root: repo, runId: run.id, groupId: "FG-01" });
    for (const l of [1, 5, 9]) editLine(prep.worktree, "a.html", l, "changed");
    await expect(gitCommitFixTool({ root: repo, runId: run.id, groupId: "FG-01", subject: "s", body: "b" })).rejects.toThrow(/limit 2/);
    const c = await gitCommitFixTool({ root: repo, runId: run.id, groupId: "FG-01", subject: "s", body: "b", overrideSizeLimit: { reason: "user approved" } });
    expect(c.linesChanged).toBe(6);
    await cleanupRunTool({ root: repo, runId: run.id });
  }, 60_000);

  it("requires an approved preview for visual changes", async () => {
    const repo = makeRepo();
    const g: FixGroup = { ...group("FG-01", "a.html"), ruleId: "color-contrast", ruleIds: ["color-contrast"], class: "assisted" };
    const runId = await setup(repo, [g]);
    const prep = await prepareFixWorktreeTool({ root: repo, runId, groupId: "FG-01" });
    editLine(prep.worktree, "a.html", 1, '<p style="color:#595959">');
    await expect(gitCommitFixTool({ root: repo, runId, groupId: "FG-01", subject: "s", body: "b" })).rejects.toThrow(/visual change/);
    await recordDecisionTool({ root: repo, runId, decision: { type: "previewApproved", groupIds: ["FG-01"] } });
    const c = await gitCommitFixTool({ root: repo, runId, groupId: "FG-01", subject: "darken note text", body: "b" });
    expect(c.message).toMatch(/A11y-Review: visual/);
    await cleanupRunTool({ root: repo, runId });
  }, 60_000);

  it.each([
    ["ignored by the project", "node_modules/\n"],
    ["not ignored by the project", "dist/\n"],
  ])("links node_modules into worktrees and never commits it (%s)", async (_label, gitignore) => {
    const repo = tempRepo({ ".gitignore": gitignore, "a.html": "<p>a</p>\n" });
    repos.push(repo);
    mkdirSync(path.join(repo, "node_modules", "dep"), { recursive: true });
    writeFileSync(path.join(repo, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
    const g = group("FG-01", "a.html");
    const runId = await setup(repo, [g]);
    const prep = await prepareFixWorktreeTool({ root: repo, runId, groupId: "FG-01" });
    expect(existsSync(path.join(prep.worktree, "node_modules", "dep", "index.js"))).toBe(true);
    editLine(prep.worktree, "a.html", 0, '<p lang="en">a</p>');
    const c = await gitCommitFixTool({ root: repo, runId, groupId: "FG-01", subject: "s", body: "b" });
    expect(c.filesChanged).toEqual(["a.html"]);
    await cleanupRunTool({ root: repo, runId });
    // Removing the worktree must not follow the link into the real node_modules.
    expect(existsSync(path.join(repo, "node_modules", "dep", "index.js"))).toBe(true);
    // And no empty worktree folders are left behind.
    expect(existsSync(worktreeBase(repo, runId))).toBe(false);
  }, 60_000);

  it("the git wrapper refuses push, foreign refs and the user's working tree", async () => {
    const repo = makeRepo();
    await expect(gitRun(["push", "origin", "main"], { cwd: repo })).rejects.toBeInstanceOf(GitError);
    await expect(setRunRef(repo, "refs/heads/main", "HEAD")).rejects.toThrow(/outside refs\/a11y-fixup/);
    expect(() => assertOwnWorktree(repo, repo)).toThrow(/user's working tree/);
    await expect(commit(repo, repo, "x")).rejects.toThrow(/user's working tree/);
  });
});
