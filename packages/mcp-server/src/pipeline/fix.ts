/**
 * prepare_fix_worktree, git_commit_fix, stack_commits, check_cherry_pick,
 * cleanup_run (§4.7: cherry-pickable by construction).
 */
import path from "node:path";
import {
  addWorktree,
  cherryPick,
  cherryPickApplies,
  commit,
  deleteRunBranch,
  gitOut,
  pruneWorktreeBase,
  removeWorktree,
  setRunRef,
  stageAll,
  stagedDiff,
  stagedDiffStat,
  worktreeBase,
  branchExists,
} from "../git.js";
import type { FixCommit, FixGroup } from "../model.js";
import { logDecision, updateRun, type RunState } from "../runStore.js";
import { sha1 } from "../util/text.js";
import { requireRun, type RunRef } from "./context.js";
import { reviewKinds } from "./triage.js";
import { stopVerifyServers } from "./verify.js";

function findGroup(run: RunState, id: string): FixGroup {
  const g = run.groups.find((x) => x.id === id);
  if (!g) throw new Error(`Fix group ${id} not in run ${run.id}`);
  return g;
}

/**
 * Dependencies of a group, transitively, dependencies first, each once (a shared
 * dependency in a diamond is listed once). Throws on a cycle.
 */
export function dependencyChain(run: RunState, groupId: string): string[] {
  const out: string[] = [];
  // `path` is the chain from groupId to the current group: a cycle is a dependency already on it.
  const visit = (id: string, path: string[]) => {
    for (const dep of findGroup(run, id).dependsOn ?? []) {
      if (path.includes(dep)) {
        const cycle = [...path.slice(path.indexOf(dep)), dep].join(" -> ");
        throw new Error(`Dependency cycle: ${cycle}. Groups in a cycle cannot be committed separately: merge them with record_decision merge.`);
      }
      if (out.includes(dep)) continue;
      visit(dep, [...path, dep]);
      out.push(dep);
    }
  };
  visit(groupId, [groupId]);
  return out;
}

export async function prepareFixWorktreeTool(input: RunRef & { runId: string; groupId: string; redo?: boolean }) {
  const run = await requireRun(input);
  const g = findGroup(run, input.groupId);
  const warnings: string[] = [];
  if (run.commits.some((c) => c.groupId === g.id) && !input.redo) {
    throw new Error(`${g.id} is already committed. Pass redo: true to start it again (the old commit is dropped from this run).`);
  }
  if (g.class === "manual") warnings.push(`${g.id} is classed manual (${g.classReason ?? "outside safe automation"}). Only continue if the user asked for it.`);
  if (g.mappingConfidence < run.config.locate.minConfidence) warnings.push(`Source mapping confidence ${g.mappingConfidence} is below ${run.config.locate.minConfidence}: confirm the files by reading the code before editing.`);

  const deps = dependencyChain(run, g.id);
  const depCommits = deps.map((d) => {
    const c = run.commits.find((x) => x.groupId === d);
    if (!c) throw new Error(`${g.id} depends on ${d}, which has no commit yet. Fix ${d} first.`);
    return c;
  });

  const wtPath = path.join(worktreeBase(run.root, run.id), g.id);
  const old = run.worktrees[g.id];
  if (old) await removeWorktree(run.root, old.path, old.links);
  const info = await addWorktree(run.root, wtPath, run.baseSha);
  for (const c of depCommits) {
    const r = await cherryPick(run.root, wtPath, c.standaloneSha);
    if (!r.ok) {
      await removeWorktree(run.root, wtPath, info.links);
      throw new Error(`Could not apply dependency ${c.groupId} in the worktree: conflicts in ${r.conflicts.join(", ")}`);
    }
  }
  const parentSha = await gitOut(["rev-parse", "HEAD"], wtPath);

  await updateRun(run.root, run.id, (r) => {
    r.worktrees[g.id] = { path: wtPath, links: info.links };
    r.groupState[g.id] ??= { notes: [] };
    const st = r.groupState[g.id]!;
    st.worktree = wtPath;
    st.parentSha = parentSha;
    delete st.verification;
    delete st.verifiedDiffHash;
    delete st.checks;
    if (input.redo) r.commits = r.commits.filter((c) => c.groupId !== g.id);
    logDecision(r, "worktree", { groupId: g.id, path: wtPath, parentSha, dependsOn: deps });
  });

  return {
    groupId: g.id,
    worktree: wtPath,
    parentSha,
    dependsOn: deps,
    files: g.files.map((f) => ({ file: f, path: path.join(wtPath, f) })),
    appDir: run.targets.web?.appDir ?? run.appDir,
    warnings,
    rule: "Edit files only inside this worktree. Do not run git here; call verify_fix and git_commit_fix.",
  };
}

function wrap(text: string, width = 72): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const words = para.replace(/\s+/g, " ").trim().split(" ");
      const lines: string[] = [];
      let cur = "";
      for (const w of words) {
        if (cur && (cur + " " + w).length > width) {
          lines.push(cur);
          cur = w;
        } else cur = cur ? cur + " " + w : w;
      }
      if (cur) lines.push(cur);
      return lines.join("\n");
    })
    .join("\n\n");
}

export function buildCommitMessage(run: RunState, g: FixGroup, subject: string, body: string, review: string[]): string {
  const findings = run.findings.filter((f) => g.findingIds.includes(f.id));
  const tool = findings[0]?.tool ?? g.tool;
  const version = findings.find((f) => f.toolVersion)?.toolVersion;
  const cleanSubject = subject.replace(/^fix\(a11y\):\s*/i, "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  const trailers = [
    `A11y-Finding: ${g.id} (${g.findingIds.length} finding${g.findingIds.length === 1 ? "" : "s"})`,
    `A11y-Rule: ${g.ruleIds.map((r) => `${g.tool}/${r}`).join(", ")}`,
    g.wcag.length ? `WCAG: ${g.wcag.join(", ")}` : undefined,
    `A11y-Tool: ${tool}${version ? " " + version : ""}`,
    `A11y-Run: ${run.id}`,
    ...review.map((k) => `A11y-Review: ${k}`),
    g.dependsOn?.length ? `A11y-Depends-On: ${g.dependsOn.join(", ")}` : undefined,
  ].filter(Boolean);
  return `fix(a11y): ${cleanSubject}\n\n${wrap(body.trim())}\n\n${trailers.join("\n")}\n`;
}

export interface CommitInput extends RunRef {
  runId: string;
  groupId: string;
  subject: string;
  body: string;
  /** The user approved going over maxChangedLinesPerGroup; the reason is logged. */
  overrideSizeLimit?: { reason: string };
  /** The user said visual changes need no preview in this run. */
  previewWaived?: boolean;
}

export async function gitCommitFixTool(input: CommitInput) {
  const run = await requireRun(input);
  const g = findGroup(run, input.groupId);
  const st = run.groupState[g.id];
  const wt = st?.worktree;
  if (!wt || !st?.parentSha) throw new Error(`No worktree for ${g.id}. Call prepare_fix_worktree first.`);
  if (run.commits.some((c) => c.groupId === g.id)) throw new Error(`${g.id} is already committed.`);

  const review = reviewKinds(g);
  if (review.includes("visual") && !st.previewApproved && !input.previewWaived) {
    throw new Error(`${g.id} is a visual change. Show the user the diff first and record record_decision {type:'previewApproved'} (or pass previewWaived if they opted out of previews).`);
  }

  await stageAll(wt, run.worktrees[g.id]?.links ?? []);
  const stat = await stagedDiffStat(wt);
  if (!stat.files.length) throw new Error(`Nothing to commit in ${g.id}'s worktree.`);
  const warnings: string[] = [];
  const max = run.config.grouping.maxChangedLinesPerGroup;
  if (stat.linesChanged > max && !input.overrideSizeLimit) {
    throw new Error(
      `${g.id} changes ${stat.linesChanged} lines (limit ${max}). Split the group (fix fewer files per commit) or ask the user and pass overrideSizeLimit with their reason.`,
    );
  }
  const outside = stat.files.filter((f) => !g.files.includes(f));
  if (outside.length && g.files.length) warnings.push(`Files outside the group's mapped files were changed: ${outside.join(", ")}. The reviewer should confirm they are needed.`);
  if (stat.files.length > run.config.grouping.maxFilesPerGroup) warnings.push(`${stat.files.length} files changed (guide: ${run.config.grouping.maxFilesPerGroup}).`);

  const patchHash = sha1(await stagedDiff(wt));
  const message = buildCommitMessage(run, g, input.subject, input.body, review);
  const sha = await commit(run.root, wt, message);
  const parent = await gitOut(["rev-parse", `${sha}^`], wt);
  if (parent !== st.parentSha) throw new Error(`Internal error: ${g.id} commit parent ${parent} is not the expected ${st.parentSha}`);
  await setRunRef(run.root, `refs/a11y-fixup/${run.id}/${g.id}`, sha);

  const fc: FixCommit = {
    groupId: g.id,
    standaloneSha: sha,
    parentSha: parent,
    filesChanged: stat.files,
    linesChanged: stat.linesChanged,
    review,
    subject: message.split("\n")[0]!,
  };
  let stale = false;
  await updateRun(run.root, run.id, (r) => {
    r.commits = r.commits.filter((c) => c.groupId !== g.id);
    r.commits.push(fc);
    const s = r.groupState[g.id]!;
    if (s.verification && s.verifiedDiffHash && s.verifiedDiffHash !== patchHash) {
      delete s.verification;
      stale = true;
    }
    if (s.verification?.scope === "isolated") fc.verifiedIn = "isolated";
    if (input.overrideSizeLimit) logDecision(r, "sizeOverride", { groupId: g.id, lines: stat.linesChanged, reason: input.overrideSizeLimit.reason });
    logDecision(r, "commit", { groupId: g.id, sha });
  });
  if (stale) warnings.push("The diff changed after verify_fix; the verification was cleared. Run verify_fix again.");
  return { groupId: g.id, sha, parent, ref: `refs/a11y-fixup/${run.id}/${g.id}`, filesChanged: stat.files, linesChanged: stat.linesChanged, review, warnings, message };
}

/**
 * Commits in stacking order: group order, each after its dependencies. Throws on a
 * dependency cycle (record_decision only rejects a direct self-dependency).
 */
function stackOrder(run: RunState): FixCommit[] {
  const order: FixCommit[] = [];
  for (const g of run.groups) {
    for (const id of [...dependencyChain(run, g.id), g.id]) {
      const c = run.commits.find((x) => x.groupId === id);
      if (c && !order.includes(c)) order.push(c);
    }
  }
  return order;
}

export async function stackCommitsTool(input: RunRef & { runId: string }) {
  const run = await requireRun(input);
  if (!run.commits.length) throw new Error("No fix commits to stack yet.");
  // Before any worktree or branch is touched, so a cycle leaves nothing behind.
  const order = stackOrder(run);
  const branch = `a11y-fixup/${run.id}`;
  const wtPath = path.join(worktreeBase(run.root, run.id), "integration");
  if (run.integration?.worktree) await removeWorktree(run.root, run.integration.worktree, run.integration.worktreeLinks ?? []);
  await stopVerifyServers(run.id, "integration");
  if (await branchExists(run.root, branch)) await deleteRunBranch(run.root, branch);
  const info = await addWorktree(run.root, wtPath, run.baseSha, branch);

  const shaMap: Record<string, string> = {};
  const conflicts: { groupId: string; files: string[] }[] = [];
  for (const c of order) {
    const deps = findGroup(run, c.groupId).dependsOn ?? [];
    if (deps.some((d) => conflicts.some((x) => x.groupId === d) || !shaMap[d])) {
      conflicts.push({ groupId: c.groupId, files: [`(dependency ${deps.join(", ")} not stacked)`] });
      continue;
    }
    const r = await cherryPick(run.root, wtPath, c.standaloneSha);
    if (r.ok && r.sha) shaMap[c.groupId] = r.sha;
    else conflicts.push({ groupId: c.groupId, files: r.conflicts });
  }
  const head = await gitOut(["rev-parse", "HEAD"], wtPath);

  await updateRun(run.root, run.id, (r) => {
    r.integration = { branch, worktree: wtPath, worktreeLinks: info.links, headSha: head, conflicts };
    for (const c of r.commits) {
      c.integrationSha = shaMap[c.groupId];
      delete c.cherryPickClean;
      delete c.cherryPickConflicts;
    }
    logDecision(r, "stack", { branch, head, conflicts: conflicts.map((c) => c.groupId) });
  });

  return {
    branch,
    head,
    worktree: wtPath,
    stacked: Object.keys(shaMap).length,
    shaMap,
    conflicts,
    guidance: conflicts.length
      ? "Conflicting groups overlap with earlier ones. Either merge them before committing (record_decision merge) or declare a dependency (record_decision dependsOn), redo the group with prepare_fix_worktree, and stack again."
      : "Next: check_cherry_pick, then verify_fix with scope 'integration' (if needed) and 'final'.",
  };
}

export async function checkCherryPickTool(input: RunRef & { runId: string }) {
  const run = await requireRun(input);
  if (!run.integration) throw new Error("Stack the commits first (stack_commits).");
  const scratch = worktreeBase(run.root, run.id);
  const results: { groupId: string; integrationSha?: string; onto: string; clean: boolean; conflicts: string[]; dependsOn: string[] }[] = [];
  for (const c of run.commits) {
    const deps = dependencyChain(run, c.groupId);
    if (!c.integrationSha) {
      results.push({ groupId: c.groupId, onto: "base", clean: false, conflicts: ["not on the integration branch (stacking conflict)"], dependsOn: deps });
      continue;
    }
    // A commit with dependencies is checked on base + its dependencies (its declared parent).
    const onto = deps.length ? c.parentSha : run.baseSha;
    const r = await cherryPickApplies(run.root, onto, c.integrationSha, scratch);
    results.push({ groupId: c.groupId, integrationSha: c.integrationSha, onto: deps.length ? `base + ${deps.join(" + ")}` : "base", clean: r.ok, conflicts: r.conflicts, dependsOn: deps });
  }
  await updateRun(run.root, run.id, (r) => {
    for (const res of results) {
      const c = r.commits.find((x) => x.groupId === res.groupId);
      if (!c) continue;
      c.cherryPickClean = res.clean;
      c.cherryPickConflicts = res.conflicts.length ? res.conflicts : undefined;
    }
  });
  const clean = results.filter((r) => r.clean).length;
  return { runId: run.id, base: run.baseSha, total: results.length, clean, results };
}

export async function cleanupRunTool(input: RunRef & { runId: string; keepIntegrationWorktree?: boolean }) {
  const run = await requireRun(input);
  await stopVerifyServers(run.id);
  const removed: string[] = [];
  for (const [name, wt] of Object.entries(run.worktrees)) {
    await removeWorktree(run.root, wt.path, wt.links);
    removed.push(name);
  }
  if (run.integration?.worktree && !input.keepIntegrationWorktree) {
    await removeWorktree(run.root, run.integration.worktree, run.integration.worktreeLinks ?? []);
    removed.push("integration");
  }
  await updateRun(run.root, run.id, (r) => {
    r.worktrees = {};
    for (const st of Object.values(r.groupState)) delete st.worktree;
    if (r.integration && !input.keepIntegrationWorktree) {
      delete r.integration.worktree;
      delete r.integration.worktreeLinks;
    }
  });
  if (!input.keepIntegrationWorktree) await pruneWorktreeBase(run.root, run.id);
  return {
    removedWorktrees: removed,
    kept: [
      run.integration ? `branch ${run.integration.branch}` : undefined,
      `refs/a11y-fixup/${run.id}/*`,
      `.a11y-fixup/runs/${run.id}`,
    ].filter(Boolean),
  };
}
