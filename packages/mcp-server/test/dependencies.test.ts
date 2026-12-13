/**
 * Group dependencies (§4.7): dependencyChain lists every transitive dependency
 * once, dependencies first, and rejects cycles; a group that depends on two
 * groups sharing a dependency (a diamond) is prepared on base + each commit once;
 * stack_commits rejects a cycle recorded after the groups were committed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FixGroup } from "../src/model.js";
import { startRun } from "../src/pipeline/context.js";
import { checkCherryPickTool, cleanupRunTool, dependencyChain, gitCommitFixTool, prepareFixWorktreeTool, stackCommitsTool } from "../src/pipeline/fix.js";
import { recordDecisionTool } from "../src/pipeline/triage.js";
import { loadRun, updateRun, type RunState } from "../src/runStore.js";
import { git, removeRepo, tempRepo } from "./helpers.js";

function group(id: string, file: string, dependsOn?: string[]): FixGroup {
  return { id, ruleId: "label", ruleIds: ["label"], tool: "axe-core", component: file, files: [file], findingIds: [], class: "auto", wcag: ["1.3.1"], mappingConfidence: 0.9, dependsOn };
}

function runWith(deps: Record<string, string[]>): RunState {
  return { id: "run-test", groups: Object.entries(deps).map(([id, d]) => group(id, `${id}.html`, d)) } as unknown as RunState;
}

describe("dependencyChain", () => {
  it("returns nothing for a group without dependencies", () => {
    expect(dependencyChain(runWith({ A: [] }), "A")).toEqual([]);
  });

  it("lists a chain dependencies first", () => {
    expect(dependencyChain(runWith({ A: ["B"], B: ["C"], C: [] }), "A")).toEqual(["C", "B"]);
  });

  it("lists a diamond's shared dependency once, before both branches", () => {
    const run = runWith({ A: ["B", "C"], B: ["D"], C: ["D"], D: [] });
    expect(dependencyChain(run, "A")).toEqual(["D", "B", "C"]);
    expect(dependencyChain(run, "B")).toEqual(["D"]);
  });

  it("handles a shared dependency reached at different depths", () => {
    // A -> B -> C -> D and A -> D directly.
    expect(dependencyChain(runWith({ A: ["B", "D"], B: ["C"], C: ["D"], D: [] }), "A")).toEqual(["D", "C", "B"]);
  });

  it("reports a cycle back to the group", () => {
    expect(() => dependencyChain(runWith({ A: ["B"], B: ["A"] }), "A")).toThrow(/Dependency cycle: A -> B -> A/);
  });

  it("reports a cycle further down the chain", () => {
    expect(() => dependencyChain(runWith({ A: ["B"], B: ["C"], C: ["B"] }), "A")).toThrow(/Dependency cycle: B -> C -> B/);
  });

  it("reports a self-dependency", () => {
    expect(() => dependencyChain(runWith({ A: ["A"] }), "A")).toThrow(/Dependency cycle: A -> A/);
  });

  it("reports an unknown dependency", () => {
    expect(() => dependencyChain(runWith({ A: ["Z"] }), "A")).toThrow(/Fix group Z not in run/);
  });
});

describe("diamond dependencies in worktrees", () => {
  const repos: string[] = [];
  afterEach(() => {
    while (repos.length) removeRepo(repos.pop()!);
  });

  const FILES = ["a.html", "b.html", "c.html", "d.html"];

  function editLine(wt: string, file: string, line: number, text: string): void {
    const p = path.join(wt, file);
    const lines = readFileSync(p, "utf8").split("\n");
    lines[line] = text;
    writeFileSync(p, lines.join("\n"));
  }

  it("prepares a diamond-dependent group on base + each dependency's commit once", async () => {
    const files: Record<string, string> = {};
    for (const f of FILES) files[f] = Array.from({ length: 10 }, (_, i) => `<p id="${f}-${i}">line ${i}</p>`).join("\n") + "\n";
    const repo = tempRepo(files);
    repos.push(repo);
    const headBefore = git(repo, "rev-parse", "HEAD");

    // FG-01 depends on FG-02 and FG-03, which both depend on FG-04.
    const groups = [group("FG-01", "a.html", ["FG-02", "FG-03"]), group("FG-02", "b.html", ["FG-04"]), group("FG-03", "c.html", ["FG-04"]), group("FG-04", "d.html")];
    const { run } = await startRun({ root: repo });
    const runId = run.id;
    await updateRun(repo, runId, (r) => {
      r.groups = groups;
      r.groupState = Object.fromEntries(groups.map((g) => [g.id, { notes: [] }]));
    });

    const shas: Record<string, string> = {};
    for (const id of ["FG-04", "FG-02", "FG-03", "FG-01"]) {
      const g = groups.find((x) => x.id === id)!;
      const prep = await prepareFixWorktreeTool({ root: repo, runId, groupId: id });
      if (id === "FG-01") {
        expect(prep.dependsOn).toEqual(["FG-04", "FG-02", "FG-03"]);
        // The parent is base + FG-04 + FG-02 + FG-03, each applied once.
        expect(git(repo, "rev-list", "--count", `${headBefore}..${prep.parentSha}`)).toBe("3");
        expect(git(repo, "diff", "--name-only", headBefore, prep.parentSha).split("\n").sort()).toEqual(["b.html", "c.html", "d.html"]);
        for (const dep of ["FG-02", "FG-03", "FG-04"]) {
          const file = groups.find((x) => x.id === dep)!.files[0]!;
          expect(readFileSync(path.join(prep.worktree, file), "utf8")).toContain(`fixed by ${dep}`);
        }
      }
      editLine(prep.worktree, g.files[0]!, 3, `<label for="x-${id}">fixed by ${id}</label>`);
      const c = await gitCommitFixTool({ root: repo, runId, groupId: id, subject: `label the field (${id})`, body: "Inputs had no label. Add one." });
      expect(c.parent).toBe(prep.parentSha);
      expect(c.filesChanged).toEqual([g.files[0]]);
      shas[id] = c.sha;
    }

    const stacked = await stackCommitsTool({ root: repo, runId });
    expect(stacked.conflicts).toEqual([]);
    expect(stacked.stacked).toBe(4);
    const check = await checkCherryPickTool({ root: repo, runId });
    expect(check.clean).toBe(4);
    expect(check.results.find((r) => r.groupId === "FG-01")).toMatchObject({ clean: true, onto: "base + FG-04 + FG-02 + FG-03" });

    // The user's branch is untouched.
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(repo, "status", "--porcelain")).toBe("");
    await cleanupRunTool({ root: repo, runId });
  }, 120_000);
});

describe("dependency cycles in stack_commits", () => {
  const repos: string[] = [];
  afterEach(() => {
    while (repos.length) removeRepo(repos.pop()!);
  });

  it("rejects a cycle recorded after the groups were committed, leaving no integration branch", async () => {
    const repo = tempRepo({ "a.html": "<p>a</p>\n", "b.html": "<p>b</p>\n", "c.html": "<p>c</p>\n" });
    repos.push(repo);
    const groups = [group("FG-01", "a.html"), group("FG-02", "b.html"), group("FG-03", "c.html")];
    const { run } = await startRun({ root: repo });
    const runId = run.id;
    await updateRun(repo, runId, (r) => {
      r.groups = groups;
      r.groupState = Object.fromEntries(groups.map((g) => [g.id, { notes: [] }]));
    });
    for (const g of groups) {
      const prep = await prepareFixWorktreeTool({ root: repo, runId, groupId: g.id });
      writeFileSync(path.join(prep.worktree, g.files[0]!), `<label>fixed by ${g.id}</label>\n`);
      await gitCommitFixTool({ root: repo, runId, groupId: g.id, subject: `label the field (${g.id})`, body: "Inputs had no label. Add one." });
    }

    // Each decision only names another group, so record_decision accepts both.
    await recordDecisionTool({ root: repo, runId, decision: { type: "dependsOn", groupId: "FG-01", dependsOn: ["FG-02"], reason: "test" } });
    await recordDecisionTool({ root: repo, runId, decision: { type: "dependsOn", groupId: "FG-02", dependsOn: ["FG-01"], reason: "test" } });

    await expect(stackCommitsTool({ root: repo, runId })).rejects.toThrow(/Dependency cycle: FG-01 -> FG-02 -> FG-01/);
    expect(git(repo, "branch", "--list", "a11y-fixup/*")).toBe("");
    expect((await loadRun(repo, runId)).integration).toBeUndefined();
    await cleanupRunTool({ root: repo, runId });
  }, 120_000);
});
