/** report.md: for people and PR descriptions (§3.4, §4.9). */
import type { Status } from "../model.js";
import type { ReportData, ReportGroup } from "./build.js";

const STATUS_LABEL: Record<Status, string> = {
  "fixed-verified": "fixed-verified",
  "fixed-unverified": "fixed-unverified",
  "needs-review": "needs-review",
  "needs-manual": "needs-manual",
  "false-positive": "false-positive",
  deferred: "deferred",
};

/** Escapes text for a Markdown table cell. Scanned content is data: keep it inert. */
function cell(s: string | undefined): string {
  return (s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;").trim() || "—";
}

function where(rg: ReportGroup): string {
  const top = rg.findings[0]?.sourceCandidates[0];
  if (!top) return rg.group.component.startsWith("unmapped:") ? `(unmapped) ${rg.group.component.slice(9)}` : rg.group.component;
  const extra = rg.group.files.length > 1 ? ` (+${rg.group.files.length - 1} file${rg.group.files.length > 2 ? "s" : ""})` : "";
  const auto = rg.findings[0]?.location.automationId ? ` (\`${rg.findings[0].location.automationId}\`)` : "";
  return `${top.file}${top.line && rg.group.files.length === 1 ? ":" + top.line : ""}${auto}${extra}`;
}

function ruleCell(rg: ReportGroup): string {
  const count = rg.group.findingIds.length;
  return `${rg.group.ruleIds.join(" + ")}${count > 1 ? ` ×${count}` : ""}${rg.group.wcag.length ? ` (${rg.group.wcag.join(", ")})` : ""}`;
}

function statusCell(rg: ReportGroup): string {
  const parts = [STATUS_LABEL[rg.status.status]];
  if (rg.status.status === "fixed-verified") parts.push(rg.status.verifiedIn === "isolated" ? "verified (on its own)" : "verified (combined branch only)");
  if (rg.status.status === "fixed-unverified") parts.push(rg.status.reason);
  if (rg.status.review.includes("content")) parts.push("needs content review");
  if (rg.status.review.includes("visual")) parts.push("visual change");
  if (rg.commit && rg.commit.cherryPickClean === false) parts.push("⚠ does not cherry-pick cleanly");
  return parts.join(" · ");
}

export function renderMarkdown(r: ReportData): string {
  const out: string[] = [];
  const s = r.summary;
  out.push(`# Accessibility report — run ${r.run.id}`);
  out.push("");
  out.push(
    `Base \`${r.run.base.slice(0, 7)}\`${r.run.baseBranch ? ` (${r.run.baseBranch})` : ""}` +
      (r.run.integrationBranch ? ` · fixes on branch \`${r.run.integrationBranch}\`` : "") +
      ` · engines: ${r.run.engines.map((e) => `${e.name} ${e.version}`).join(", ") || "—"}`,
  );
  if (r.run.dirtyAtStart) out.push("", "> The working tree had uncommitted changes when the run started; they are not part of these fixes.");
  out.push("");
  out.push("## Summary");
  out.push("");
  out.push(`${s.findings} findings in ${s.groups} fix groups. ${s.commits} commits; ${s.cherryPickClean} of ${s.commits} proven to cherry-pick cleanly onto the base on their own.`);
  out.push("");
  out.push("| Status | Groups | Findings |");
  out.push("|---|---|---|");
  for (const [status, v] of Object.entries(s.byStatus)) if (v.groups) out.push(`| ${status} | ${v.groups} | ${v.findings} |`);
  if (s.regressions) out.push("", `**${s.regressions} new violation(s) appeared on the combined branch.** See *Regressions* below.`);
  out.push("");
  out.push(
    "> **Coverage.** Automated rules find only part of all accessibility problems (about 57% of issues by volume for axe-core, fewer by WCAG criteria). " +
      "Zero findings does not mean the app is accessible. The **Test by hand** list below is part of the result.",
  );

  const fixed = r.groups.filter((g) => g.commit);
  if (fixed.length) {
    out.push("", "## Fixed", "");
    out.push("| Finding group | Rule (WCAG) | Impact | Where | Commit | Status |");
    out.push("|---|---|---|---|---|---|");
    for (const g of fixed) {
      const sha = g.commit!.integrationSha ?? g.commit!.standaloneSha;
      out.push(`| ${g.group.id} | ${cell(ruleCell(g))} | ${g.group.impact ?? "—"} | ${cell(where(g))} | \`${sha.slice(0, 7)}\` | ${cell(statusCell(g))} |`);
    }
    out.push("");
    out.push("<details><summary>Commit SHAs (integration branch and standalone refs)</summary>", "");
    out.push("| Group | Integration | Standalone (`refs/a11y-fixup/" + r.run.id + "/<group>`) | Parent | Cherry-pick onto base |");
    out.push("|---|---|---|---|---|");
    for (const g of fixed) {
      const c = g.commit!;
      out.push(
        `| ${g.group.id} | ${c.integrationSha ? `\`${c.integrationSha.slice(0, 10)}\`` : "not stacked"} | \`${c.standaloneSha.slice(0, 10)}\` | \`${c.parentSha.slice(0, 7)}\`${g.group.dependsOn?.length ? ` (after ${g.group.dependsOn.join(", ")})` : ""} | ${c.cherryPickClean === undefined ? "not checked" : c.cherryPickClean ? "clean" : `conflicts: ${cell(c.cherryPickConflicts?.join(", "))}`} |`,
      );
    }
    out.push("", "</details>");
  }

  const review = r.groups.filter((g) => g.status.review.length && g.commit);
  const pending = r.groups.filter((g) => g.status.status === "needs-review");
  if (review.length || pending.length) {
    out.push("", "## Needs review", "");
    for (const g of pending) out.push(`- **${g.group.id}** ${g.group.ruleIds.join(" + ")} in ${cell(g.group.component)}: ${cell(g.status.reason)}`);
    for (const g of review) {
      const kinds = g.status.review.map((k) => (k === "content" ? "LLM-written content (names / alt text)" : "visual change")).join(" and ");
      out.push(`- **${g.group.id}** \`${g.commit!.standaloneSha.slice(0, 7)}\`: ${kinds}. Check the wording or look in ${cell(where(g))}.`);
    }
  }

  const outstanding = r.groups.filter((g) => !g.commit && g.status.status !== "needs-review");
  if (outstanding.length) {
    out.push("", "## Outstanding", "");
    out.push("| Finding group | Rule | Status | Why not fixed | Suggested next step |");
    out.push("|---|---|---|---|---|");
    for (const g of outstanding) {
      const cands = g.findings[0]?.sourceCandidates.slice(0, 3).map((c) => `${c.file}${c.line ? ":" + c.line : ""} (${Math.round(c.confidence * 100)}%)`).join(", ");
      const next = g.notes.at(-1) ?? (g.status.status === "needs-manual" && cands ? `Candidates: ${cands}` : g.findings[0]?.helpUrl ? `See ${g.findings[0].helpUrl}` : "—");
      out.push(`| ${g.group.id} | ${cell(ruleCell(g))} | ${g.status.status} | ${cell(g.status.reason)} | ${cell(next)} |`);
    }
  }

  if (r.final?.regressions.length) {
    out.push("", "## Regressions", "", "New violations found by the final full scan of the combined branch:", "");
    for (const f of r.final.regressions.slice(0, 50)) out.push(`- ${f.ruleId} on ${cell(f.location.route ?? f.location.window)}: \`${cell(f.location.selector ?? f.location.uiaPath)}\``);
  }

  out.push("", "## Test by hand", "");
  for (const m of r.manualTests) out.push(`- [ ] ${m.text}${m.groups.length ? ` (${m.groups.join(", ")})` : ""}`);

  if (r.coverage.a11ytestFiles.length) {
    out.push("", "## Inspect in Accessibility Insights", "");
    out.push("Windows scan results can be opened in Accessibility Insights for Windows (File → Open).");
    out.push("Don't have it? Download: https://accessibilityinsights.io/downloads/ (docs: https://accessibilityinsights.io/docs/windows/overview/)");
    const winGroups = r.groups.filter((g) => g.group.tool === "axe-windows");
    for (const a of r.coverage.a11ytestFiles) {
      const gs = winGroups.filter((g) => g.findings.some((f) => f.location.window === a.window && f.location.state === a.state)).map((g) => g.group.id);
      out.push(`- ${gs.length ? gs.join(", ") + ": " : ""}[${a.ref}](${a.ref.replace(/ /g, "%20")})${a.state ? ` (state: ${a.state})` : ""}`);
    }
  }
  if (r.run.engines.some((e) => e.name === "axe-core")) {
    out.push("", "For the web checklist above, Accessibility Insights for Web → Assessment walks you through each check (https://accessibilityinsights.io/downloads/).");
  }

  out.push("", "## What was scanned", "");
  for (const sc of r.coverage.scanned) out.push(`- ${sc.route ?? sc.window}${sc.state ? ` — state: ${sc.state}` : ""}`);
  for (const f of r.coverage.failed) out.push(`- ⚠ not scanned: ${f.route ?? f.window}${f.state ? ` (${f.state})` : ""}: ${cell(f.error)}`);
  for (const sk of r.coverage.skipped) out.push(`- skipped: ${sk.item} (${cell(sk.reason)})`);
  if (r.coverage.untestedCriteria.length) out.push("", `Criteria no automated rule tests: ${r.coverage.untestedCriteria.join("; ")}.`);

  out.push("", "## How to reproduce", "");
  out.push("- Settings used:");
  out.push("```json", JSON.stringify(r.run.effectiveConfig, null, 2), "```");
  if (Object.keys(r.run.overrides ?? {}).length) out.push(`- Overrides for this run: \`${JSON.stringify(r.run.overrides)}\``);
  out.push(`- Raw scanner output, logs and screenshots: \`.a11y-fixup/runs/${r.run.id}/artifacts/\``);
  if (r.run.integrationBranch) out.push(`- All fixes: \`git log ${r.run.base.slice(0, 7)}..${r.run.integrationBranch}\`; one fix: \`git cherry-pick refs/a11y-fixup/${r.run.id}/<group>\``);
  out.push("");
  return out.join("\n");
}
