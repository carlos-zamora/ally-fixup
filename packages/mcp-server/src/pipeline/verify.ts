/**
 * verify_fix and run_project_checks (§4.8, decision D3).
 *
 * isolated   base (+ dependencies) + this group's change, re-scanned for the group's targets and rules
 * integration all commits stacked, re-scanned once
 * final       full re-scan of the integration branch: regressions are reported, never hidden
 *
 * Web isolated checks share one long-running dev server in a dedicated verify
 * worktree: apply the patch, wait for hot reload, scan, reset.
 */
import path from "node:path";
import { scanWeb, tagsFor, type WebStep } from "@a11y-fixup/engine-web";
import {
  addWorktree,
  applyPatch,
  changedPaths,
  restoreChangesSince,
  checkoutDetached,
  commitDiff,
  resetWorktree,
  stageAll,
  stagedDiff,
  worktreeBase,
} from "../git.js";
import type { CheckResult, Finding, FixGroup, Verification } from "../model.js";
import { webFindings, windowsFindings } from "../normalize.js";
import { logDecision, updateRun, writeArtifact, type RunState } from "../runStore.js";
import { getSidecar, type WinScanResult, type WinStep } from "../sidecar.js";
import { launchWeb, listTargets, stopTarget } from "../targets.js";
import { run as runProc } from "../util/proc.js";
import { redactSnippet, sha1, untrusted } from "../util/text.js";
import { requireRun, type RunRef } from "./context.js";

// --- verify servers & locks -----------------------------------------------------

const servers = new Map<string, { targetId: string; url: string; worktree: string }>();
const locks = new Map<string, Promise<unknown>>();

function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(key, next.catch(() => undefined));
  return next;
}

export async function stopVerifyServers(runId: string, name?: string): Promise<void> {
  for (const [key, s] of servers) {
    if (key.startsWith(runId + ":") && (!name || key === `${runId}:${name}`)) {
      await stopTarget(s.targetId);
      servers.delete(key);
    }
  }
}

async function ensureWorktree(run: RunState, name: string, at: string): Promise<string> {
  const existing = run.worktrees[name];
  if (existing) return existing.path;
  const wt = path.join(worktreeBase(run.root, run.id), name);
  const info = await addWorktree(run.root, wt, at);
  run.worktrees[name] = { path: wt, links: info.links };
  await updateRun(run.root, run.id, (r) => {
    r.worktrees[name] = { path: wt, links: info.links };
  });
  return wt;
}

async function ensureWebServer(run: RunState, name: string, worktree: string): Promise<string> {
  const key = `${run.id}:${name}`;
  const cur = servers.get(key);
  if (cur && cur.worktree === worktree && listTargets().some((t) => t.id === cur.targetId)) return cur.url;
  if (cur) await stopVerifyServers(run.id, name);
  const web = run.targets.web;
  if (!web) throw new Error("No web target recorded for this run.");
  let target;
  if (web.staticDir !== undefined) {
    target = await launchWeb({ staticDir: path.join(worktree, web.staticDir), cwd: worktree });
  } else if (web.startCommand) {
    // Only one dev server can own the port: stop servers we started for this command elsewhere.
    for (const t of listTargets()) {
      if (t.kind === "web" && t.command === web.startCommand) await stopTarget(t.id);
    }
    for (const k of [...servers.keys()]) if (k.startsWith(run.id + ":")) servers.delete(k);
    target = await launchWeb({ command: web.startCommand, cwd: path.join(worktree, web.appDir ?? ""), url: web.baseUrl });
  } else {
    throw new Error("Re-scanning a changed tree needs a start command or static dir; this run attached to an already running URL. Relaunch with launch_target {command} to verify fixes.");
  }
  servers.set(key, { targetId: target.id, url: target.url, worktree });
  return target.url;
}

// --- re-scans --------------------------------------------------------------------

interface Rescan {
  findings: Finding[];
  scanRef: string;
  failed: string[];
}

function webTargetsFor(run: RunState, findings: Finding[]) {
  const seen = new Set<string>();
  const out: { route: string; state?: string; steps?: WebStep[] }[] = [];
  for (const f of findings) {
    if (f.location.route === undefined) continue;
    const key = `${f.location.route}#${f.location.state ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const st = f.location.state ? run.plan.webStates.find((s) => s.route === f.location.route && s.name === f.location.state) : undefined;
    out.push({ route: f.location.route, state: f.location.state, steps: st?.steps as WebStep[] | undefined });
  }
  return out;
}

async function rescanWeb(run: RunState, url: string, targets: { route: string; state?: string; steps?: WebStep[] }[], rules: string[] | undefined, label: string): Promise<Rescan> {
  const raw = await scanWeb({
    baseUrl: url,
    targets,
    rules,
    tags: rules ? undefined : tagsFor(run.config.scan.wcagLevel, run.config.scan.includeBestPractices),
    browser: run.config.scan.browser,
    storageStatePath: run.targets.web?.storageStatePath,
    collectSourceHints: false,
  });
  const scanRef = await writeArtifact(run.root, run.id, `${label}.json`, JSON.stringify(raw, null, 2));
  const coverage = { coverage: { scanned: [], failed: [], incomplete: {}, testedRules: [], a11ytestFiles: [] } as RunState["coverage"] };
  const findings = webFindings(raw, scanRef, coverage);
  return { findings, scanRef, failed: coverage.coverage.failed.map((f) => `${f.route}${f.state ? ` (${f.state})` : ""}: ${f.error}`) };
}

async function buildWindows(run: RunState, worktree: string): Promise<void> {
  const project = run.targets.windows?.project;
  if (!project) throw new Error("No Windows project recorded; pass project to scan_windows so fixes can be rebuilt.");
  const res = await runProc("dotnet", ["build", path.join(worktree, project), "-c", "Debug", "-nologo", "-v:q"], { cwd: worktree, timeoutMs: run.config.checks.timeoutMs });
  if (res.code !== 0) throw new Error(`dotnet build failed in ${worktree}:\n${(res.stdout + res.stderr).slice(-3000)}`);
}

async function rescanWindows(run: RunState, worktree: string, states: (string | undefined)[], rules: string[] | undefined, label: string): Promise<Rescan> {
  const exeRel = run.targets.windows?.exe;
  if (!exeRel || path.isAbsolute(exeRel)) throw new Error("The scanned exe is not a build output inside the repo, so a changed build cannot be launched for verification.");
  await buildWindows(run, worktree);
  const sidecar = getSidecar(run.config.windowsSidecarPath);
  const { processId } = await sidecar.call<{ processId: number }>("launch", { exe: path.join(worktree, exeRel), args: run.targets.windows?.args ?? [] });
  const findings: Finding[] = [];
  const failed: string[] = [];
  const raws: WinScanResult[] = [];
  try {
    for (const state of states) {
      const spec = state ? run.plan.windowsStates.find((s) => s.name === state) : undefined;
      const raw = await sidecar.call<WinScanResult>("scan", {
        processId,
        windowTitle: spec?.window ?? run.targets.windows?.windowTitle,
        steps: (spec?.steps as WinStep[] | undefined) ?? [],
        state,
        rules,
      });
      raws.push(raw);
      const cov = { coverage: { scanned: [], failed: [], incomplete: {}, testedRules: [], a11ytestFiles: [] } as RunState["coverage"] };
      findings.push(...windowsFindings(raw, "", cov));
      failed.push(...cov.coverage.failed.map((f) => `${f.window}: ${f.error}`));
    }
  } finally {
    await sidecar.call("kill", { processId }).catch(() => undefined);
  }
  const scanRef = await writeArtifact(run.root, run.id, `${label}.json`, JSON.stringify(raws, null, 2));
  for (const f of findings) f.scanRef = scanRef;
  return { findings, scanRef, failed };
}

function compare(group: FixGroup, allOriginalIds: Set<string>, rescan: Finding[], targetsKey: Set<string>): { remaining: string[]; introduced: string[] } {
  const now = new Set(rescan.map((f) => f.id));
  const remaining = group.findingIds.filter((id) => now.has(id));
  const introduced = rescan
    .filter((f) => group.ruleIds.includes(f.ruleId) && !allOriginalIds.has(f.id) && targetsKey.has(`${f.location.route ?? f.location.window}#${f.location.state ?? ""}`))
    .map((f) => f.id);
  return { remaining, introduced };
}

/** A note that quotes re-scan errors (they can quote the page or window): redacted and marked as data for the model. */
function scannedNote(note: string | undefined) {
  return untrusted(redactSnippet(note, 1500));
}

/** A finding's selector or UIA path for the model: built from the scanned app, so redacted and marked as data. */
function scannedSelector(f: Finding) {
  return untrusted(redactSnippet(f.location.selector ?? f.location.uiaPath));
}

function whereKeys(findings: Finding[]): Set<string> {
  return new Set(findings.map((f) => `${f.location.route ?? f.location.window}#${f.location.state ?? ""}`));
}

// --- verify_fix ------------------------------------------------------------------

export interface VerifyInput extends RunRef {
  runId: string;
  groupId?: string;
  scope?: "group" | "integration" | "final";
}

export async function verifyFixTool(input: VerifyInput) {
  const scope = input.scope ?? "group";
  return withLock(`verify:${input.runId}`, async () => {
    const run = await requireRun(input);
    if (scope === "group") {
      if (!input.groupId) throw new Error("verify_fix with scope 'group' needs groupId");
      return verifyGroup(run, input.groupId);
    }
    if (scope === "integration") return verifyIntegration(run);
    return verifyFinal(run);
  });
}

function effectiveMode(run: RunState, g: FixGroup): "isolated" | "integration" {
  const mode = run.config.verify.mode;
  if (mode !== "auto") return mode;
  if (g.tool !== "axe-windows") return "isolated";
  const windowsGroups = run.groups.filter((x) => x.tool === "axe-windows" && x.class !== "manual").length;
  return windowsGroups <= run.config.verify.windowsIsolatedMaxGroups ? "isolated" : "integration";
}

async function verifyGroup(run: RunState, groupId: string) {
  const g = run.groups.find((x) => x.id === groupId);
  if (!g) throw new Error(`Fix group ${groupId} not in run ${run.id}`);
  const st = run.groupState[g.id];
  const commit = run.commits.find((c) => c.groupId === g.id);
  const mode = effectiveMode(run, g);
  if (mode === "integration") {
    return {
      groupId: g.id,
      deferred: true,
      mode,
      reason: `Verify mode is '${run.config.verify.mode}'${g.tool === "axe-windows" ? ` with ${run.groups.filter((x) => x.tool === "axe-windows").length} Windows groups (> windowsIsolatedMaxGroups ${run.config.verify.windowsIsolatedMaxGroups})` : ""}: this group is checked on the combined branch. Commit it, then run stack_commits and verify_fix {scope:'integration'}.`,
    };
  }
  const parentSha = commit?.parentSha ?? st?.parentSha;
  if (!parentSha) throw new Error(`No worktree or commit for ${g.id}. Call prepare_fix_worktree first.`);
  const findings = run.findings.filter((f) => g.findingIds.includes(f.id));
  const allIds = new Set(run.findings.map((f) => f.id));
  const n = run.scans.length + Object.keys(run.groupState).length;

  let rescan: Rescan;
  let patch = "";
  if (g.tool === "axe-windows") {
    const wt = st?.worktree;
    if (!wt) throw new Error(`${g.id}'s worktree was removed; prepare it again to verify.`);
    rescan = await rescanWindows(run, wt, [...new Set(findings.map((f) => f.location.state))], g.ruleIds, `verify-${g.id}-${n}`);
  } else {
    if (commit) patch = await commitDiff(run.root, commit.parentSha, commit.standaloneSha);
    else {
      if (!st?.worktree) throw new Error(`${g.id}'s worktree was removed; prepare it again to verify.`);
      await stageAll(st.worktree, run.worktrees[g.id]?.links ?? []);
      patch = await stagedDiff(st.worktree);
    }
    if (!patch.trim()) throw new Error(`${g.id} has no changes to verify.`);
    const vwt = await ensureWorktree(run, "verify", run.baseSha);
    await resetWorktree(run.root, vwt);
    await checkoutDetached(run.root, vwt, parentSha);
    const url = await ensureWebServer(run, "verify", vwt);
    try {
      await applyPatch(vwt, patch);
      await new Promise((r) => setTimeout(r, run.config.verify.reloadWaitMs));
      rescan = await rescanWeb(run, url, webTargetsFor(run, findings), g.ruleIds, `verify-${g.id}-${n}`);
    } finally {
      await resetWorktree(run.root, vwt);
    }
  }

  const { remaining, introduced } = compare(g, allIds, rescan.findings, whereKeys(findings));
  const verification: Verification = {
    scope: "isolated",
    at: new Date().toISOString(),
    clean: remaining.length === 0 && introduced.length === 0 && rescan.failed.length === 0,
    remaining,
    introduced,
    scanRef: rescan.scanRef,
    note: rescan.failed.length ? `Some targets could not be re-scanned: ${rescan.failed.join("; ")}` : undefined,
  };
  await updateRun(run.root, run.id, (r) => {
    const s = (r.groupState[g.id] ??= { notes: [] });
    s.verification = verification;
    s.verifiedDiffHash = patch ? sha1(patch) : undefined;
    const c = r.commits.find((x) => x.groupId === g.id);
    if (c) c.verifiedIn = verification.clean ? "isolated" : undefined;
    logDecision(r, "verify", { groupId: g.id, scope: "isolated", clean: verification.clean });
  });
  return {
    groupId: g.id,
    mode: "isolated",
    clean: verification.clean,
    remaining: remaining.length,
    introduced: rescan.findings.filter((f) => introduced.includes(f.id)).map((f) => ({ id: f.id, rule: f.ruleId, selector: scannedSelector(f) })),
    stillFailing: rescan.findings
      .filter((f) => remaining.includes(f.id))
      .map((f) => ({ id: f.id, rule: f.ruleId, selector: scannedSelector(f), failureSummary: untrusted(redactSnippet(f.failureSummary, 600)) })),
    note: scannedNote(verification.note),
    next: verification.clean ? (commit ? "done" : "run_project_checks, then git_commit_fix") : "Send the remaining findings back to the fixer, or record a status with the reason.",
  };
}

async function verifyIntegration(run: RunState) {
  if (!run.integration?.worktree) throw new Error("No integration worktree: run stack_commits first.");
  const wt = run.integration.worktree;
  const todo = run.groups.filter((g) => run.commits.some((c) => c.groupId === g.id && c.integrationSha) && !(run.groupState[g.id]?.verification?.scope === "isolated" && run.groupState[g.id]?.verification?.clean));
  if (!todo.length) return { scope: "integration", verified: 0, note: "Every committed group was already verified on its own." };
  const allIds = new Set(run.findings.map((f) => f.id));
  const results: Record<string, Verification> = {};

  for (const platform of ["web", "windows"] as const) {
    const groups = todo.filter((g) => (g.tool === "axe-windows") === (platform === "windows"));
    if (!groups.length) continue;
    const findings = run.findings.filter((f) => groups.some((g) => g.findingIds.includes(f.id)));
    const rules = [...new Set(groups.flatMap((g) => g.ruleIds))];
    const rescan =
      platform === "web"
        ? await rescanWeb(run, await ensureWebServer(run, "integration", wt), webTargetsFor(run, findings), rules, `verify-integration-web`)
        : await rescanWindows(run, wt, [...new Set(findings.map((f) => f.location.state))], rules, `verify-integration-windows`);
    for (const g of groups) {
      const gf = findings.filter((f) => g.findingIds.includes(f.id));
      const { remaining, introduced } = compare(g, allIds, rescan.findings, whereKeys(gf));
      results[g.id] = {
        scope: "integration",
        at: new Date().toISOString(),
        clean: !remaining.length && !introduced.length && !rescan.failed.length,
        remaining,
        introduced,
        scanRef: rescan.scanRef,
        note: rescan.failed.length ? `Some targets could not be re-scanned: ${rescan.failed.join("; ")}` : undefined,
      };
    }
  }
  await updateRun(run.root, run.id, (r) => {
    for (const [id, v] of Object.entries(results)) {
      (r.groupState[id] ??= { notes: [] }).verification = v;
      const c = r.commits.find((x) => x.groupId === id);
      if (c) c.verifiedIn = v.clean ? "integration" : undefined;
    }
    logDecision(r, "verify", { scope: "integration", groups: Object.keys(results) });
  });
  return {
    scope: "integration",
    verified: Object.keys(results).length,
    results: Object.entries(results).map(([groupId, v]) => ({ groupId, clean: v.clean, remaining: v.remaining.length, introduced: v.introduced.length, note: scannedNote(v.note) })),
  };
}

async function verifyFinal(run: RunState) {
  if (!run.integration?.worktree) throw new Error("No integration worktree: run stack_commits first.");
  if (!run.config.verify.finalFullScan) return { scope: "final", skipped: true, reason: "verify.finalFullScan is false" };
  const wt = run.integration.worktree;
  const found: Finding[] = [];
  const refs: string[] = [];
  const failed: string[] = [];
  if (run.targets.web && run.plan.routes.length) {
    const targets = [
      ...run.plan.routes.map((route) => ({ route })),
      ...run.plan.webStates.map((s) => ({ route: s.route, state: s.name, steps: s.steps as WebStep[] })),
    ];
    const r = await rescanWeb(run, await ensureWebServer(run, "integration", wt), targets, undefined, "final-web");
    found.push(...r.findings);
    refs.push(r.scanRef);
    failed.push(...r.failed);
  }
  if (run.targets.windows?.exe && run.plan.windows.length) {
    const r = await rescanWindows(run, wt, [undefined, ...run.plan.windowsStates.map((s) => s.name)], undefined, "final-windows");
    found.push(...r.findings);
    refs.push(r.scanRef);
    failed.push(...r.failed);
  }
  const original = new Set(run.findings.map((f) => f.id));
  const now = new Set(found.map((f) => f.id));
  const remaining = run.findings.filter((f) => f.tool !== "eslint" && now.has(f.id)).map((f) => f.id);
  const regressions = found.filter((f) => !original.has(f.id));
  await updateRun(run.root, run.id, (r) => {
    r.final = { at: new Date().toISOString(), scanRef: refs.join(", "), remaining, regressions, note: failed.length ? `Not re-scanned: ${failed.join("; ")}` : undefined };
    logDecision(r, "verify", { scope: "final", remaining: remaining.length, regressions: regressions.length });
  });
  return {
    scope: "final",
    remaining: remaining.length,
    regressions: regressions.map((f) => ({ id: f.id, rule: f.ruleId, where: f.location.route ?? f.location.window, selector: scannedSelector(f) })),
    note: scannedNote(failed.length ? `Not re-scanned: ${failed.join("; ")}` : undefined),
  };
}

// --- run_project_checks -------------------------------------------------------------

export interface ChecksInput extends RunRef {
  runId: string;
  groupId?: string;
  /** Default: every detected check. */
  checks?: string[];
}

export async function runProjectChecksTool(input: ChecksInput) {
  const run = await requireRun(input);
  const app = run.project?.apps.find((a) => a.dir === (run.targets.web?.appDir ?? run.appDir)) ?? run.project?.apps[0];
  const commands: Record<string, string> = { ...(app?.checks ?? {}), ...run.config.checks.commands };
  for (const [k, v] of Object.entries(commands)) if (!v) delete commands[k];
  const names = (input.checks ?? Object.keys(commands)).filter((n) => commands[n]);
  if (!names.length) return { runId: run.id, groupId: input.groupId, results: [], note: "No project checks detected or configured (checks.commands in a11y-fixup.config.json)." };

  let worktree: string;
  if (input.groupId) {
    const wt = run.groupState[input.groupId]?.worktree;
    if (!wt) throw new Error(`No worktree for ${input.groupId}.`);
    worktree = wt;
  } else {
    if (!run.integration?.worktree) throw new Error("Pass groupId, or stack_commits first to check the integration branch.");
    worktree = run.integration.worktree;
  }
  const cwd = path.join(worktree, app?.dir ?? "");
  // Checks must not leave anything behind that a commit could pick up (build output, formatter edits).
  const before = await changedPaths(worktree);
  const results: CheckResult[] = [];
  const baselineNeeded: string[] = [];
  for (const name of names) {
    const command = commands[name]!;
    const started = Date.now();
    const res = await runProc(command, [], { cwd, shell: true, timeoutMs: run.config.checks.timeoutMs, env: { ...process.env, CI: "1", FORCE_COLOR: "0" } });
    const logRef = await writeArtifact(run.root, run.id, `checks-${input.groupId ?? "integration"}-${name}.log`, `$ ${command}\n(exit ${res.code}${res.timedOut ? ", timed out" : ""})\n\n${res.stdout}\n${res.stderr}`);
    const passed = res.code === 0;
    results.push({ name, command, passed, durationMs: Date.now() - started, logRef });
    if (!passed && run.checkBaseline[name] === undefined) baselineNeeded.push(name);
  }
  const cleaned = await restoreChangesSince(run.root, worktree, before);

  // A check that also fails on the base commit is pre-existing and does not block the fix.
  const baseline: Record<string, boolean> = {};
  if (baselineNeeded.length) {
    await withLock(`baseline:${run.id}`, async () => {
      const bwt = await ensureWorktree(run, "baseline", run.baseSha);
      for (const name of baselineNeeded) {
        const res = await runProc(commands[name]!, [], { cwd: path.join(bwt, app?.dir ?? ""), shell: true, timeoutMs: run.config.checks.timeoutMs, env: { ...process.env, CI: "1", FORCE_COLOR: "0" } });
        baseline[name] = res.code === 0;
      }
    });
  }
  const known = { ...run.checkBaseline, ...baseline };
  for (const r of results) if (!r.passed && known[r.name] === false) r.preExisting = true;

  await updateRun(run.root, run.id, (r) => {
    Object.assign(r.checkBaseline, baseline);
    if (input.groupId) (r.groupState[input.groupId] ??= { notes: [] }).checks = results;
  });
  return {
    runId: run.id,
    groupId: input.groupId,
    passed: results.every((r) => r.passed || r.preExisting),
    cleanedUp: cleaned.length ? cleaned.slice(0, 20) : undefined,
    results: results.map((r) => ({ name: r.name, command: r.command, passed: r.passed, preExisting: r.preExisting, durationMs: r.durationMs, log: r.logRef })),
  };
}
