/**
 * normalize_findings: turns raw scanner output (axe-core, Axe.Windows, ESLint)
 * into the unified Finding model, deduplicated by fingerprint.
 */
import path from "node:path";
import type { WebScanResult } from "@a11y-fixup/engine-web";
import type { Finding, Impact } from "./model.js";
import { AXE_RULE_WCAG, STATIC_RULE_PREFIXES, STATIC_TO_AXE, wcagFromAxeTags, wcagFromAxeWindows } from "./rules.js";
import type { RunState } from "./runStore.js";
import type { WinScanResult } from "./sidecar.js";
import { fingerprint, redactSnippet, toPosix } from "./util/text.js";

export interface EslintFileResult {
  filePath: string;
  messages: { ruleId: string | null; message: string; line?: number; column?: number; severity: number }[];
  source?: string;
}

export interface StaticScanRaw {
  tool: "eslint";
  version: string;
  results: EslintFileResult[];
}

function asImpact(v: unknown): Impact | undefined {
  return v === "minor" || v === "moderate" || v === "serious" || v === "critical" ? v : undefined;
}

export function webFindings(raw: WebScanResult, scanRef: string, run: Pick<RunState, "coverage">): Finding[] {
  const findings: Finding[] = [];
  for (const page of raw.pages) {
    const where = { route: page.route, state: page.state };
    if (page.error) {
      run.coverage.failed.push({ ...where, error: page.error });
      continue;
    }
    if (!run.coverage.scanned.some((s) => s.route === page.route && s.state === page.state)) run.coverage.scanned.push(where);
    const tested = new Set(run.coverage.testedRules);
    for (const r of [...page.violations, ...page.incomplete]) tested.add(r.id);
    for (const id of page.passedRules) tested.add(id);
    run.coverage.testedRules = [...tested].sort();
    for (const inc of page.incomplete) {
      const entry = (run.coverage.incomplete[inc.id] ??= { help: inc.help, helpUrl: inc.helpUrl, routes: [] });
      const label = page.state ? `${page.route} (${page.state})` : page.route;
      if (!entry.routes.includes(label)) entry.routes.push(label);
    }
    const whereKey = page.state ? `${page.route}#${page.state}` : page.route;
    for (const rule of page.violations) {
      for (const node of rule.nodes) {
        const selector = node.target.join(" ");
        findings.push({
          id: fingerprint("axe-core", rule.id, selector, whereKey),
          tool: "axe-core",
          toolVersion: raw.engine.version,
          ruleId: rule.id,
          wcag: wcagFromAxeTags(rule.tags),
          impact: asImpact(node.impact ?? rule.impact),
          help: rule.help,
          helpUrl: rule.helpUrl,
          failureSummary: redactSnippet(node.failureSummary, 600),
          location: {
            route: page.route,
            state: page.state,
            selector,
            snippet: redactSnippet(node.html),
            screenshotRef: page.screenshotPath ? toPosix(page.screenshotPath) : undefined,
          },
          hints: node.hints ? { ...node.hints, text: redactSnippet(node.hints.text, 80), openingTag: redactSnippet(node.hints.openingTag, 200) } : undefined,
          sourceCandidates: [],
          located: false,
          scanRef,
        });
      }
    }
  }
  return findings;
}

export function windowsFindings(raw: WinScanResult, scanRef: string, run: Pick<RunState, "coverage">): Finding[] {
  const window = raw.window.title || `window ${raw.window.handle}`;
  const where = { window, state: raw.state };
  if (raw.error) {
    run.coverage.failed.push({ ...where, error: raw.error });
    return [];
  }
  if (!run.coverage.scanned.some((s) => s.window === window && s.state === raw.state)) run.coverage.scanned.push(where);
  const whereKey = raw.state ? `${window}#${raw.state}` : window;
  return raw.errors.map((e) => {
    const target = e.element.path || [e.element.controlType, e.element.automationId, e.element.name].filter(Boolean).join("|");
    const desc = [
      e.element.controlType && `ControlType=${e.element.controlType}`,
      e.element.automationId && `AutomationId=${e.element.automationId}`,
      e.element.name !== undefined && `Name="${e.element.name}"`,
      e.element.className && `ClassName=${e.element.className}`,
      e.element.frameworkId && `Framework=${e.element.frameworkId}`,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      id: fingerprint("axe-windows", e.ruleId, target, whereKey),
      tool: "axe-windows",
      toolVersion: raw.engine.version,
      ruleId: e.ruleId,
      wcag: wcagFromAxeWindows(e.standard, e.ruleId),
      help: e.description,
      helpUrl: "https://accessibilityinsights.io/info-examples/windows/",
      failureSummary: redactSnippet(e.howToFix, 600),
      location: {
        window,
        state: raw.state,
        uiaPath: e.element.path,
        automationId: e.element.automationId || undefined,
        name: redactSnippet(e.element.name, 200),
        controlType: e.element.controlType,
        snippet: redactSnippet(desc),
      },
      hints: { ...e.element, name: redactSnippet(e.element.name, 200), windowTitle: raw.window.title },
      sourceCandidates: [],
      located: false,
      scanRef,
    } satisfies Finding;
  });
}

export function staticFindings(raw: StaticScanRaw, root: string, scanRef: string): Finding[] {
  const out: Finding[] = [];
  for (const file of raw.results) {
    const rel = toPosix(path.relative(root, file.filePath));
    const lines = file.source?.split(/\r?\n/);
    for (const m of file.messages) {
      if (!m.ruleId || !STATIC_RULE_PREFIXES.some((p) => m.ruleId!.startsWith(p))) continue;
      const axeEq = STATIC_TO_AXE[m.ruleId];
      out.push({
        id: fingerprint("eslint", m.ruleId, `${rel}:${m.line ?? 0}:${m.column ?? 0}`, rel),
        tool: "eslint",
        toolVersion: raw.version,
        ruleId: m.ruleId,
        wcag: axeEq ? (AXE_RULE_WCAG[axeEq] ?? []) : [],
        impact: m.severity >= 2 ? "serious" : "moderate",
        help: m.message,
        location: { snippet: redactSnippet(m.line && lines ? lines[m.line - 1]?.trim() : undefined) },
        sourceCandidates: [{ file: rel, line: m.line, confidence: 1, evidence: `ESLint ${m.ruleId} at ${rel}:${m.line}`, strategy: "static:eslint" }],
        located: true,
        scanRef,
      });
    }
  }
  return out;
}

/** Adds new findings to the run, keeping the first copy of each fingerprint. */
export function mergeFindings(existing: Finding[], incoming: Finding[]): { added: number; duplicates: number } {
  const seen = new Set(existing.map((f) => f.id));
  let added = 0;
  let duplicates = 0;
  for (const f of incoming) {
    if (seen.has(f.id)) {
      duplicates++;
      continue;
    }
    seen.add(f.id);
    existing.push(f);
    added++;
  }
  return { added, duplicates };
}

/**
 * Folds static findings into runtime findings that point at the same source
 * (equivalent rule, same file, within 3 lines) so nothing is double-counted.
 * Returns the ids of the static findings that were folded in.
 */
export function foldStaticIntoRuntime(findings: Finding[]): string[] {
  const folded: string[] = [];
  const runtime = findings.filter((f) => f.tool !== "eslint");
  for (const s of findings.filter((f) => f.tool === "eslint")) {
    const eq = STATIC_TO_AXE[s.ruleId];
    const sc = s.sourceCandidates[0];
    if (!eq || !sc) continue;
    const match = runtime.find(
      (r) =>
        r.ruleId === eq &&
        r.sourceCandidates.some((c) => c.file === sc.file && (c.line === undefined || sc.line === undefined || Math.abs(c.line - sc.line) <= 3)),
    );
    if (!match) continue;
    match.mergedFrom = [...(match.mergedFrom ?? []), s.id];
    // The static location is exact: make it the top candidate.
    match.sourceCandidates = [{ ...sc, evidence: `${sc.evidence} (merged with runtime finding)` }, ...match.sourceCandidates.filter((c) => !(c.file === sc.file && c.line === sc.line))];
    folded.push(s.id);
  }
  return folded;
}
