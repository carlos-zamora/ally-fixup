/** Assembles the report data (report.json) from the run: findings → groups → commits → status. */
import type { Finding, FixCommit, FixGroup, Status } from "../model.js";
import { GENERAL_WEB_CHECKS, GENERAL_WINDOWS_CHECKS, MANUAL_CHECKS_BY_RULE, UNTESTED_CRITERIA_WEB } from "../rules.js";
import type { RunState } from "../runStore.js";
import { computeStatus, type GroupStatus } from "./status.js";

export interface ReportGroup {
  group: FixGroup;
  status: GroupStatus;
  commit?: FixCommit;
  notes: string[];
  findings: Finding[];
  checksFailed: string[];
}

export interface ReportData {
  schemaVersion: 1;
  generatedAt: string;
  run: {
    id: string;
    base: string;
    baseBranch?: string;
    dirtyAtStart: boolean;
    integrationBranch?: string;
    engines: { name: string; version: string }[];
    effectiveConfig: RunState["config"];
    overrides: RunState["overrides"];
  };
  summary: {
    findings: number;
    groups: number;
    byStatus: Record<Status, { groups: number; findings: number }>;
    commits: number;
    cherryPickClean: number;
    regressions: number;
  };
  groups: ReportGroup[];
  /** Finding id → status. Every finding appears exactly once. */
  findingStatus: Record<string, { status: Status; groupId: string }>;
  coverage: RunState["coverage"] & { skipped: RunState["plan"]["skipped"]; untestedCriteria: string[] };
  manualTests: { text: string; groups: string[] }[];
  final?: RunState["final"];
  decisions: RunState["decisions"];
}

const STATUSES: Status[] = ["fixed-verified", "fixed-unverified", "needs-review", "needs-manual", "false-positive", "deferred"];

export function buildReport(run: RunState): ReportData {
  const groups: ReportGroup[] = run.groups.map((g) => ({
    group: g,
    status: computeStatus(run, g),
    commit: run.commits.find((c) => c.groupId === g.id),
    notes: run.groupState[g.id]?.notes ?? [],
    findings: run.findings.filter((f) => g.findingIds.includes(f.id)),
    checksFailed: (run.groupState[g.id]?.checks ?? []).filter((c) => !c.passed && !c.preExisting).map((c) => c.name),
  }));

  const findingStatus: ReportData["findingStatus"] = {};
  for (const rg of groups) for (const id of rg.group.findingIds) findingStatus[id] = { status: rg.status.status, groupId: rg.group.id };
  // Static findings folded into runtime ones share the runtime finding's status.
  for (const f of run.findings) {
    for (const s of f.mergedFrom ?? []) if (findingStatus[f.id] && !findingStatus[s]) findingStatus[s] = findingStatus[f.id]!;
  }
  // Anything not grouped (should not happen) is surfaced, never dropped.
  for (const f of run.findings) if (!findingStatus[f.id]) findingStatus[f.id] = { status: "needs-manual", groupId: "—" };

  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, { groups: 0, findings: 0 }])) as ReportData["summary"]["byStatus"];
  for (const rg of groups) {
    byStatus[rg.status.status].groups++;
    byStatus[rg.status.status].findings += rg.group.findingIds.length;
  }

  const engines = new Map<string, string>();
  for (const s of run.scans) engines.set(s.engine.name, s.engine.version);

  // Test by hand: per-fix checks, axe "incomplete" results, then general checks.
  const manual = new Map<string, Set<string>>();
  const addManual = (text: string, group?: string) => {
    const set = manual.get(text) ?? new Set<string>();
    if (group) set.add(group);
    manual.set(text, set);
  };
  for (const rg of groups) {
    if (["false-positive", "deferred"].includes(rg.status.status)) continue;
    for (const r of rg.group.ruleIds) if (MANUAL_CHECKS_BY_RULE[r]) addManual(MANUAL_CHECKS_BY_RULE[r]!, rg.group.id);
  }
  for (const [rule, inc] of Object.entries(run.coverage.incomplete)) {
    addManual(`axe could not decide "${rule}" (${inc.help}) on ${inc.routes.slice(0, 4).join(", ")}${inc.routes.length > 4 ? "…" : ""}: check by hand`);
  }
  const hasWeb = run.plan.routes.length > 0 || run.findings.some((f) => f.tool === "axe-core");
  const hasWin = run.plan.windows.length > 0 || run.findings.some((f) => f.tool === "axe-windows");
  if (hasWeb) for (const c of GENERAL_WEB_CHECKS) addManual(c);
  if (hasWin) for (const c of GENERAL_WINDOWS_CHECKS) addManual(c);

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    run: {
      id: run.id,
      base: run.baseSha,
      baseBranch: run.baseBranch,
      dirtyAtStart: run.dirtyAtStart,
      integrationBranch: run.integration?.branch,
      engines: [...engines.entries()].map(([name, version]) => ({ name, version })),
      effectiveConfig: run.config,
      overrides: run.overrides,
    },
    summary: {
      findings: Object.keys(findingStatus).length,
      groups: groups.length,
      byStatus,
      commits: run.commits.length,
      cherryPickClean: run.commits.filter((c) => c.cherryPickClean).length,
      regressions: run.final?.regressions.length ?? 0,
    },
    groups,
    findingStatus,
    coverage: { ...run.coverage, skipped: run.plan.skipped, untestedCriteria: hasWeb ? UNTESTED_CRITERIA_WEB : [] },
    manualTests: [...manual.entries()].map(([text, gs]) => ({ text, groups: [...gs].sort() })),
    final: run.final,
    decisions: run.decisions,
  };
}
