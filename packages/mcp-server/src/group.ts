/**
 * group_findings (§4.7 step 1, decision D1): rule × component, file as
 * fallback; split above maxFilesPerGroup; merge groups whose edits touch the
 * same lines. Deterministic: the same findings always give the same groups.
 */
import type { Config } from "./config.js";
import type { Finding, FixClass, FixGroup, Impact } from "./model.js";
import { componentOf } from "./locate.js";
import { classifyRule, STATIC_TO_AXE } from "./rules.js";

const IMPACT_RANK: Record<Impact, number> = { critical: 4, serious: 3, moderate: 2, minor: 1 };
const CLASS_RANK: Record<FixClass, number> = { auto: 0, assisted: 1, manual: 2 };

/** Paths that indicate a shared design system or tokens: fix upstream, not locally (R6). */
const DESIGN_SYSTEM = /(^|\/)(tokens?|design-tokens|design-system|theme|themes)(\/|\.|$)|(^|\/)packages\/(ui|design|components)\/|node_modules\//i;

function maxImpact(fs: Finding[]): Impact | undefined {
  let best: Impact | undefined;
  for (const f of fs) if (f.impact && (!best || IMPACT_RANK[f.impact] > IMPACT_RANK[best])) best = f.impact;
  return best;
}

function ruleKey(f: Finding): string {
  // Static findings group with their runtime equivalent.
  return f.tool === "eslint" ? (STATIC_TO_AXE[f.ruleId] ?? f.ruleId) : f.ruleId;
}

interface Draft {
  tool: string;
  ruleIds: string[];
  component: string;
  findings: Finding[];
}

export function groupFindings(findings: Finding[], config: Config): FixGroup[] {
  const minConf = config.locate.minConfidence;
  const byKey = new Map<string, Draft>();
  for (const f of findings) {
    const top = f.sourceCandidates[0];
    const mapped = top && top.confidence >= minConf / 2;
    const unit = mapped
      ? config.grouping.strategy === "rule-file"
        ? top.file
        : componentOf(top.file)
      : `unmapped:${f.location.route ?? f.location.window ?? "?"}`;
    const tool = f.tool === "eslint" ? "axe-core" : f.tool; // same family for grouping
    const key = `${tool}\u0000${ruleKey(f)}\u0000${unit}`;
    const d = byKey.get(key) ?? { tool, ruleIds: [ruleKey(f)], component: unit, findings: [] };
    d.findings.push(f);
    byKey.set(key, d);
  }

  let drafts = [...byKey.values()];

  // Split groups that would touch too many files.
  const max = config.grouping.maxFilesPerGroup;
  drafts = drafts.flatMap((d) => {
    const files = filesOf(d.findings, minConf);
    if (files.length <= max) return [d];
    const chunks: Draft[] = [];
    for (let i = 0; i < files.length; i += max) {
      const set = new Set(files.slice(i, i + max));
      chunks.push({ ...d, findings: d.findings.filter((f) => f.sourceCandidates[0] && set.has(f.sourceCandidates[0].file)) });
    }
    return chunks;
  });

  // Merge groups whose findings point at the same file:line (their edits would conflict).
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < drafts.length; i++) {
      for (let j = i + 1; j < drafts.length; j++) {
        const a = drafts[i]!;
        const b = drafts[j]!;
        if (a.tool !== b.tool) continue;
        if (sharesLine(a.findings, b.findings, minConf)) {
          drafts[i] = {
            tool: a.tool,
            ruleIds: [...new Set([...a.ruleIds, ...b.ruleIds])].sort(),
            component: a.component === b.component ? a.component : [a.component, b.component].sort().join(" + "),
            findings: [...a.findings, ...b.findings],
          };
          drafts.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  const groups = drafts.map((d): Omit<FixGroup, "id"> => {
    const files = filesOf(d.findings, minConf);
    const classes = d.ruleIds.map((r) => classifyRule(d.tool, r));
    let cls = classes.reduce((a, b) => (CLASS_RANK[b] > CLASS_RANK[a] ? b : a), "auto" as FixClass);
    let classReason: string | undefined;
    if (files.some((f) => DESIGN_SYSTEM.test(f))) {
      cls = "manual";
      classReason = "The fix belongs in a shared design system or token file; suggest an upstream change instead of patching locally.";
    } else if (d.ruleIds.includes("color-contrast") && d.findings.some((f) => /var\(--|\btheme\.|tokens?\./.test(f.location.snippet ?? ""))) {
      cls = "manual";
      classReason = "Colours come from design tokens; changing them changes the design system.";
    }
    const confidences = d.findings.map((f) => f.sourceCandidates[0]?.confidence ?? 0);
    return {
      ruleId: d.ruleIds[0]!,
      ruleIds: d.ruleIds,
      tool: d.tool,
      component: d.component,
      files,
      findingIds: d.findings.map((f) => f.id).sort(),
      class: cls,
      classReason,
      wcag: [...new Set(d.findings.flatMap((f) => f.wcag))].sort(),
      impact: maxImpact(d.findings),
      mappingConfidence: Math.min(...confidences),
    };
  });

  groups.sort(
    (a, b) =>
      CLASS_RANK[a.class] - CLASS_RANK[b.class] ||
      (b.impact ? IMPACT_RANK[b.impact] : 0) - (a.impact ? IMPACT_RANK[a.impact] : 0) ||
      b.findingIds.length - a.findingIds.length ||
      `${a.ruleId}${a.component}`.localeCompare(`${b.ruleId}${b.component}`),
  );

  let web = 0;
  let win = 0;
  return groups.map((g) => ({
    ...g,
    id: g.tool === "axe-windows" ? `FG-W${++win}` : `FG-${String(++web).padStart(2, "0")}`,
  }));
}

function filesOf(findings: Finding[], minConf: number): string[] {
  const set = new Set<string>();
  for (const f of findings) {
    const top = f.sourceCandidates[0];
    if (top && top.confidence >= minConf / 2) set.add(top.file);
  }
  return [...set].sort();
}

function sharesLine(a: Finding[], b: Finding[], minConf: number): boolean {
  const lines = new Set<string>();
  for (const f of a) {
    const c = f.sourceCandidates[0];
    if (c?.line && c.confidence >= minConf / 2) lines.add(`${c.file}:${c.line}`);
  }
  for (const f of b) {
    const c = f.sourceCandidates[0];
    if (c?.line && c.confidence >= minConf / 2 && lines.has(`${c.file}:${c.line}`)) return true;
  }
  return false;
}
