/** normalize_findings, group_findings, locate_source, get_fix_group, record_decision, get_run. */
import type { WebScanResult } from "@a11y-fixup/engine-web";
import { groupFindings } from "../group.js";
import { FileIndex, locateFinding } from "../locate.js";
import type { Finding, FixGroup, SourceCandidate, Status } from "../model.js";
import { foldStaticIntoRuntime, mergeFindings, staticFindings, webFindings, windowsFindings, type StaticScanRaw } from "../normalize.js";
import { CONTENT_RULES, MANUAL_CHECKS_BY_RULE, VISUAL_RULES } from "../rules.js";
import { listRuns, loadRun, loadStoreState, logDecision, readArtifact, saveStoreState, updateRun, type RunState } from "../runStore.js";
import type { WinScanResult } from "../sidecar.js";
import { redactSnippet, untrusted } from "../util/text.js";
import { computeStatus } from "../report/status.js";
import { requireRun, resolveRoot, type RunRef } from "./context.js";

export async function normalizeTool(input: RunRef & { runId: string; refs?: string[] }) {
  const snapshot = await requireRun(input);
  const pending = snapshot.scans.filter((s) => s.purpose === "initial" && (input.refs ? input.refs.includes(s.ref) : !s.normalized));
  const raws = await Promise.all(pending.map(async (s) => ({ s, text: await readArtifact(snapshot.root, snapshot.id, s.ref) })));
  return updateRun(snapshot.root, snapshot.id, (run) => {
    let added = 0;
    let duplicates = 0;
    for (const { s, text } of raws) {
      const raw = JSON.parse(text);
      const incoming =
        s.kind === "web"
          ? webFindings(raw as WebScanResult, s.ref, run)
          : s.kind === "windows"
            ? windowsFindings(raw as WinScanResult, s.ref, run)
            : staticFindings(raw as StaticScanRaw, run.root, s.ref);
      const r = mergeFindings(run.findings, incoming);
      added += r.added;
      duplicates += r.duplicates;
      const rec = run.scans.find((x) => x.ref === s.ref);
      if (rec) rec.normalized = true;
    }
    const byRule = new Map<string, number>();
    for (const f of run.findings) byRule.set(`${f.tool}/${f.ruleId}`, (byRule.get(`${f.tool}/${f.ruleId}`) ?? 0) + 1);
    return {
      runId: run.id,
      scansNormalized: raws.length,
      added,
      duplicatesDropped: duplicates,
      totalFindings: run.findings.length,
      byRule: [...byRule.entries()].sort((a, b) => b[1] - a[1]).map(([rule, count]) => ({ rule, count })),
      failedTargets: failedView(run.coverage.failed),
      next: "group_findings",
    };
  });
}

/** Scanned-app text for the model: length-limited, secrets redacted, marked as data. */
function scanned(text: string | undefined, max?: number) {
  return untrusted(redactSnippet(text, max));
}

/** Failed targets: the error text comes from the browser / sidecar and can quote the page. */
function failedView(failed: RunState["coverage"]["failed"]) {
  return failed.map((f) => ({ ...f, error: scanned(f.error) }));
}

function groupSummary(run: RunState, g: FixGroup) {
  const st = computeStatus(run, g);
  return {
    id: g.id,
    rule: g.ruleIds.join(" + "),
    tool: g.tool,
    component: g.component,
    class: g.class,
    classReason: g.classReason,
    impact: g.impact,
    wcag: g.wcag,
    findings: g.findingIds.length,
    files: g.files,
    mappingConfidence: g.mappingConfidence,
    needsSourceConfirmation: g.mappingConfidence < run.config.locate.minConfidence,
    review: reviewKinds(g),
    status: st.status,
    statusReason: st.reason,
  };
}

export function reviewKinds(g: FixGroup): ("content" | "visual")[] {
  const out: ("content" | "visual")[] = [];
  if (g.ruleIds.some((r) => CONTENT_RULES.has(r))) out.push("content");
  if (g.ruleIds.some((r) => VISUAL_RULES.has(r))) out.push("visual");
  return out;
}

export async function groupTool(input: RunRef & { runId: string; strategy?: "rule-component" | "rule-file"; force?: boolean }) {
  const snapshot = await requireRun(input);
  if (snapshot.commits.length && !input.force) {
    throw new Error(`Run ${snapshot.id} already has fix commits; regrouping would orphan them. Pass force: true only if you mean to start fixing over.`);
  }
  if (!snapshot.findings.length) throw new Error("No findings yet. Run a scan and normalize_findings first.");
  const index = await FileIndex.build(snapshot.root);
  const located = new Map<string, SourceCandidate[]>();
  for (const f of snapshot.findings) {
    if (f.located && f.sourceCandidates.length) continue;
    located.set(f.id, await locateFinding(f, index, snapshot.targets.web?.appDir ?? snapshot.appDir));
  }
  return updateRun(snapshot.root, snapshot.id, (run) => {
    for (const f of run.findings) {
      const c = located.get(f.id);
      if (c) {
        f.sourceCandidates = c;
        f.located = true;
      }
    }
    const folded = new Set(foldStaticIntoRuntime(run.findings));
    const config = input.strategy ? { ...run.config, grouping: { ...run.config.grouping, strategy: input.strategy } } : run.config;
    const toGroup = run.findings.filter((f) => !folded.has(f.id));
    run.groups = groupFindings(toGroup, config);
    run.groupState = Object.fromEntries(run.groups.map((g) => [g.id, run.groupState[g.id] ?? { notes: [] }]));
    if (input.force) {
      run.commits = [];
      run.integration = undefined;
    }
    logDecision(run, "grouped", { strategy: config.grouping.strategy, groups: run.groups.length, foldedStatic: folded.size });
    const counts = { auto: 0, assisted: 0, manual: 0 };
    const findingCounts = { auto: 0, assisted: 0, manual: 0 };
    for (const g of run.groups) {
      counts[g.class]++;
      findingCounts[g.class] += g.findingIds.length;
    }
    return {
      runId: run.id,
      findings: toGroup.length,
      staticFindingsMerged: folded.size,
      groups: run.groups.length,
      byClass: { auto: { groups: counts.auto, findings: findingCounts.auto }, assisted: { groups: counts.assisted, findings: findingCounts.assisted }, manual: { groups: counts.manual, findings: findingCounts.manual } },
      fixGroups: run.groups.map((g) => groupSummary(run, g)),
      confidenceThreshold: run.config.locate.minConfidence,
    };
  });
}

function findingView(f: Finding) {
  return {
    id: f.id,
    tool: f.tool,
    ruleId: f.ruleId,
    wcag: f.wcag,
    impact: f.impact,
    help: f.help,
    helpUrl: f.helpUrl,
    failureSummary: untrusted(f.failureSummary),
    where: { route: f.location.route, window: f.location.window, state: f.location.state },
    selector: scanned(f.location.selector, 300),
    uia: f.location.uiaPath || f.location.automationId ? { path: scanned(f.location.uiaPath), automationId: scanned(f.location.automationId, 200), controlType: f.location.controlType, name: untrusted(f.location.name) } : undefined,
    snippet: untrusted(f.location.snippet),
    // File, line, confidence and strategy are ours; evidence quotes ids, labels and text from the app.
    sourceCandidates: f.sourceCandidates.map((c) => ({ ...c, evidence: scanned(c.evidence, 600) })),
  };
}

export async function locateTool(input: RunRef & { runId: string; findingId: string; refresh?: boolean }) {
  const snapshot = await requireRun(input);
  const f = snapshot.findings.find((x) => x.id === input.findingId);
  if (!f) throw new Error(`Finding ${input.findingId} not in run ${snapshot.id}`);
  let candidates = f.sourceCandidates;
  if (input.refresh || !f.located) {
    const index = await FileIndex.build(snapshot.root);
    candidates = await locateFinding(f, index, snapshot.targets.web?.appDir ?? snapshot.appDir);
    await updateRun(snapshot.root, snapshot.id, (run) => {
      const ff = run.findings.find((x) => x.id === f.id);
      if (ff) {
        ff.sourceCandidates = candidates;
        ff.located = true;
      }
    });
  }
  const top = candidates[0];
  return {
    finding: findingView({ ...f, sourceCandidates: candidates }),
    confident: !!top && top.confidence >= snapshot.config.locate.minConfidence,
    threshold: snapshot.config.locate.minConfidence,
    instruction:
      !top || top.confidence < snapshot.config.locate.minConfidence
        ? "Low confidence: read the candidate files and confirm with record_decision {type:'confirmSource'}; if still unclear, record status needs-manual with the candidates."
        : undefined,
  };
}

export async function getFixGroupTool(input: RunRef & { runId: string; groupId: string }) {
  const run = await requireRun(input);
  const g = run.groups.find((x) => x.id === input.groupId);
  if (!g) throw new Error(`Fix group ${input.groupId} not in run ${run.id}`);
  const state = run.groupState[g.id] ?? { notes: [] };
  const findings = run.findings.filter((f) => g.findingIds.includes(f.id));
  const commit = run.commits.find((c) => c.groupId === g.id);
  return {
    group: groupSummary(run, g),
    dependsOn: g.dependsOn,
    worktree: state.worktree,
    commit,
    verification: state.verification && { ...state.verification, note: scanned(state.verification.note, 600) },
    checks: state.checks,
    notes: state.notes,
    manualChecks: g.ruleIds.map((r) => MANUAL_CHECKS_BY_RULE[r]).filter(Boolean),
    findings: findings.slice(0, 40).map(findingView),
    findingsOmitted: Math.max(0, findings.length - 40),
    fixerBrief: [
      // An unmapped component is named after the route or window title; keep scanned text out of instructions.
      `Fix ${g.ruleIds.join(" + ")} in ${g.component.startsWith("unmapped:") ? "the source that renders these findings (not mapped yet)" : g.component} with the smallest correct change.`,
      `Edit only inside the worktree${state.worktree ? ` ${state.worktree}` : " (call prepare_fix_worktree first)"}, and only the group's files (${g.files.join(", ") || "confirm the files first"}) unless the fix truly needs another file.`,
      "Reuse existing props, labels, translations and design tokens; do not change visible text, layout or behaviour beyond the fix.",
      reviewKinds(g).includes("content") ? "You are writing content (names / alt text): keep it short and factual; it will be committed with A11y-Review: content." : "",
      reviewKinds(g).includes("visual") ? "This is a visual change: describe the before/after values so the user can preview it." : "",
      "Explain the change in 1-3 sentences. Do not commit: the orchestrator verifies and commits through MCP tools.",
    ].filter(Boolean),
  };
}

export type Decision =
  | { type: "status"; groupId: string; status: Exclude<Status, "fixed-verified" | "fixed-unverified">; reason: string }
  | { type: "clearStatus"; groupId: string }
  | { type: "note"; groupId: string; text: string }
  | { type: "confirmSource"; findingIds: string[]; file: string; line?: number; evidence: string }
  | { type: "dependsOn"; groupId: string; dependsOn: string[]; reason: string }
  | { type: "merge"; groupIds: string[]; reason: string }
  | { type: "previewApproved"; groupIds: string[] }
  | { type: "tipShown"; tip: string };

export async function recordDecisionTool(input: RunRef & { runId: string; decision: Decision }) {
  const d = input.decision;
  if (d.type === "tipShown") {
    const { repo } = await resolveRoot(input.root);
    const st = await loadStoreState(repo);
    st.tipsShown[d.tip] = new Date().toISOString();
    await saveStoreState(repo, st);
  }
  const snapshot = await requireRun(input);
  return updateRun(snapshot.root, snapshot.id, (run) => {
    const group = (id: string) => {
      const g = run.groups.find((x) => x.id === id);
      if (!g) throw new Error(`Fix group ${id} not in run ${run.id}`);
      run.groupState[id] ??= { notes: [] };
      return g;
    };
    switch (d.type) {
      case "status": {
        group(d.groupId);
        if (!d.reason?.trim()) throw new Error("A status decision needs a reason (it goes in the report).");
        run.groupState[d.groupId]!.status = d.status;
        run.groupState[d.groupId]!.statusReason = d.reason;
        break;
      }
      case "clearStatus":
        group(d.groupId);
        delete run.groupState[d.groupId]!.status;
        delete run.groupState[d.groupId]!.statusReason;
        break;
      case "note":
        group(d.groupId);
        run.groupState[d.groupId]!.notes.push(d.text);
        break;
      case "confirmSource": {
        for (const id of d.findingIds) {
          const f = run.findings.find((x) => x.id === id);
          if (!f) throw new Error(`Finding ${id} not in run`);
          f.sourceCandidates = [{ file: d.file.replace(/\\/g, "/"), line: d.line, confidence: 0.95, evidence: `Confirmed by reading the code: ${d.evidence}`, strategy: "confirmed" }, ...f.sourceCandidates.filter((c) => c.file !== d.file)];
          f.located = true;
        }
        for (const g of run.groups) {
          if (!g.findingIds.some((id) => d.findingIds.includes(id))) continue;
          const files = new Set<string>();
          let minConf = 1;
          for (const id of g.findingIds) {
            const top = run.findings.find((x) => x.id === id)?.sourceCandidates[0];
            if (top) files.add(top.file);
            minConf = Math.min(minConf, top?.confidence ?? 0);
          }
          g.files = [...files].sort();
          g.mappingConfidence = minConf;
          if (g.component.startsWith("unmapped:") && g.files.length) g.component = g.files[0]!;
        }
        break;
      }
      case "dependsOn": {
        const g = group(d.groupId);
        for (const dep of d.dependsOn) group(dep);
        if (d.dependsOn.includes(d.groupId)) throw new Error("A group cannot depend on itself.");
        g.dependsOn = [...new Set([...(g.dependsOn ?? []), ...d.dependsOn])];
        // Its existing commit was parented on the base; it must be redone on top of the dependency.
        run.commits = run.commits.filter((c) => c.groupId !== d.groupId);
        break;
      }
      case "merge": {
        const [keepId, ...rest] = d.groupIds;
        if (!keepId || !rest.length) throw new Error("merge needs at least two group ids");
        const keep = group(keepId);
        for (const id of rest) {
          const other = group(id);
          if (run.commits.some((c) => c.groupId === id || c.groupId === keepId)) throw new Error(`Cannot merge ${id}: it already has a commit. Use dependsOn instead.`);
          keep.ruleIds = [...new Set([...keep.ruleIds, ...other.ruleIds])].sort();
          keep.findingIds = [...new Set([...keep.findingIds, ...other.findingIds])].sort();
          keep.files = [...new Set([...keep.files, ...other.files])].sort();
          keep.wcag = [...new Set([...keep.wcag, ...other.wcag])].sort();
          keep.mappingConfidence = Math.min(keep.mappingConfidence, other.mappingConfidence);
          const rank = { auto: 0, assisted: 1, manual: 2 } as const;
          if (rank[other.class] > rank[keep.class]) keep.class = other.class;
          run.groups = run.groups.filter((x) => x.id !== id);
          delete run.groupState[id];
          for (const g of run.groups) if (g.dependsOn?.includes(id)) g.dependsOn = [...new Set(g.dependsOn.map((x) => (x === id ? keepId : x)))];
        }
        break;
      }
      case "previewApproved":
        for (const id of d.groupIds) {
          group(id);
          run.groupState[id]!.previewApproved = true;
        }
        break;
      case "tipShown":
        break;
    }
    logDecision(run, d.type, { ...d });
    return { ok: true, runId: run.id, decision: d.type };
  });
}

export async function getRunTool(input: RunRef & { runId?: string }) {
  const { repo } = await resolveRoot(input.root);
  const tips = (await loadStoreState(repo)).tipsShown;
  if (!input.runId) return { runs: await listRuns(repo), tipsShown: tips };
  const run = await loadRun(repo, input.runId);
  return {
    runId: run.id,
    root: run.root,
    base: { sha: run.baseSha, branch: run.baseBranch, dirtyAtStart: run.dirtyAtStart },
    effectiveConfig: run.config,
    overrides: run.overrides,
    project: run.project,
    targets: run.targets,
    plan: run.plan,
    coverage: { scanned: run.coverage.scanned.length, failed: failedView(run.coverage.failed) },
    findings: run.findings.length,
    groups: run.groups.map((g) => groupSummary(run, g)),
    commits: run.commits,
    integration: run.integration,
    final: run.final ? { at: run.final.at, remaining: run.final.remaining.length, regressions: run.final.regressions.length } : undefined,
    tipsShown: tips,
  };
}
