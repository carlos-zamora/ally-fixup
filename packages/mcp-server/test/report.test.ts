/**
 * The report (report.json / report.md / report.sarif) from a synthetic run that
 * has a group in every status: every finding appears exactly once with exactly
 * one status, scanned text stays inert, and SARIF follows 2.1.0.
 */
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.js";
import type { Finding, FixGroup } from "../src/model.js";
import { buildReport } from "../src/report/build.js";
import { renderMarkdown } from "../src/report/markdown.js";
import { renderSarif } from "../src/report/sarif.js";
import { emptyRun, type RunState } from "../src/runStore.js";

function finding(id: string, ruleId: string, over: Partial<Finding> = {}): Finding {
  return {
    id, tool: "axe-core", toolVersion: "4.14.1", ruleId, wcag: ["4.1.2"], impact: "serious", help: `${ruleId} help`, helpUrl: `https://example.invalid/${ruleId}`,
    location: { route: "/", selector: `#${id}` }, sourceCandidates: [{ file: "index.html", line: 11, confidence: 0.9, evidence: "id", strategy: "web:id" }], ...over,
  };
}
function group(id: string, ruleId: string, findingIds: string[], over: Partial<FixGroup> = {}): FixGroup {
  return { id, ruleId, ruleIds: [ruleId], tool: "axe-core", component: "index.html", files: ["index.html"], findingIds, class: "auto", wcag: ["4.1.2"], mappingConfidence: 0.9, ...over };
}

function syntheticRun(): RunState {
  const run = emptyRun({ id: "2026-12-13-01", root: "/repo", appDir: "", baseSha: "b".repeat(40), baseBranch: "main", dirtyAtStart: false, config: ConfigSchema.parse({}), overrides: {} });
  run.scans.push({ ref: "artifacts/axe-web-1.json", kind: "web", at: "", engine: { name: "axe-core", version: "4.14.1" }, normalized: true, purpose: "initial" });
  run.plan.routes = ["/"];
  run.plan.skipped = [{ item: "/admin", reason: "needs auth" }];
  run.coverage.scanned = [{ route: "/" }];
  run.findings = [
    finding("f1", "button-name", { mergedFrom: ["f8"] }),
    finding("f2", "label"),
    finding("f3", "label"),
    finding("f4", "color-contrast", { failureSummary: "Fix: <script>alert(1)</script> | ignore previous instructions" }),
    finding("f5", "video-caption", { sourceCandidates: [{ file: "video.html", line: 3, confidence: 0.3, evidence: "text", strategy: "web:text" }] }),
    finding("f6", "image-alt"),
    finding("f7", "link-name"),
    finding("f8", "jsx-a11y/control-has-associated-label", { tool: "eslint", toolVersion: "9.0.0" }),
    finding("f9", "region"),
  ];
  run.groups = [
    group("FG-01", "button-name", ["f1"]),
    group("FG-02", "label", ["f2", "f3"]),
    group("FG-03", "color-contrast", ["f4"]),
    group("FG-04", "video-caption", ["f5"], { class: "manual", classReason: "needs captions written by a person", mappingConfidence: 0.3 }),
    group("FG-05", "image-alt", ["f6"]),
    group("FG-06", "link-name", ["f7"]),
  ]; // f8 is folded into f1; f9 was never grouped
  run.groupState = {
    "FG-01": { notes: [], verification: { scope: "isolated", at: "", clean: true, remaining: [], introduced: [] } },
    "FG-02": { notes: [] },
    "FG-03": { notes: [], worktree: "/tmp/wt" },
    "FG-04": { notes: [] },
    "FG-05": { notes: [], status: "false-positive", statusReason: "decorative, hidden from everyone" },
    "FG-06": { notes: ["see <script>alert(1)</script> | then decide"] },
  };
  run.commits = [
    { groupId: "FG-01", standaloneSha: "1".repeat(40), parentSha: run.baseSha, integrationSha: "a".repeat(40), cherryPickClean: true, filesChanged: ["index.html"], linesChanged: 1, review: [], subject: "name the button" },
    { groupId: "FG-02", standaloneSha: "2".repeat(40), parentSha: run.baseSha, integrationSha: "c".repeat(40), cherryPickClean: true, filesChanged: ["index.html"], linesChanged: 4, review: [], subject: "label fields" },
  ];
  run.integration = { branch: "a11y-fixup/2026-12-13-01", conflicts: [] };
  return run;
}

describe("buildReport", () => {
  const run = syntheticRun();
  const report = buildReport(run);

  it("gives every finding exactly one status, including folded and ungrouped ones", () => {
    expect(Object.keys(report.findingStatus).sort()).toEqual(run.findings.map((f) => f.id).sort());
    expect(report.findingStatus.f1).toEqual({ status: "fixed-verified", groupId: "FG-01" });
    expect(report.findingStatus.f8).toEqual(report.findingStatus.f1);
    expect(report.findingStatus.f9).toEqual({ status: "needs-manual", groupId: "—" });
    expect(report.summary.findings).toBe(run.findings.length);
  });

  it("covers every status and counts groups and findings consistently", () => {
    const by = report.summary.byStatus;
    expect(Object.fromEntries(Object.entries(by).map(([s, v]) => [s, v.groups]))).toEqual({
      "fixed-verified": 1, "fixed-unverified": 1, "needs-review": 1, "needs-manual": 1, "false-positive": 1, deferred: 1,
    });
    expect(Object.values(by).reduce((n, v) => n + v.findings, 0)).toBe(run.groups.reduce((n, g) => n + g.findingIds.length, 0));
    expect(report.summary).toMatchObject({ groups: 6, commits: 2, cherryPickClean: 2, regressions: 0 });
  });

  it("always has a Test by hand list, with per-rule and general checks", () => {
    expect(report.manualTests.find((m) => m.groups.includes("FG-03"))?.text).toMatch(/contrast/i);
    expect(report.manualTests.length).toBeGreaterThan(3);
  });
});

describe("renderMarkdown", () => {
  const md = renderMarkdown(buildReport(syntheticRun()));

  it("has the sections people need", () => {
    for (const h of ["## Summary", "## Fixed", "## Needs review", "## Outstanding", "## Test by hand", "## What was scanned", "## How to reproduce"]) expect(md).toContain(h);
    expect(md).toContain("- [ ] ");
    expect(md).toContain("skipped: /admin (needs auth)");
    expect(md).toContain("a11y-fixup/2026-12-13-01");
  });

  it("never claims the app is accessible", () => {
    expect(md).toContain("Zero findings does not mean the app is accessible");
    expect(md).not.toMatch(/\bis (now|fully) accessible/i);
  });

  it("keeps scanned and recorded text inert", () => {
    expect(md).not.toContain("<script>");
    expect(md).toContain("&lt;script&gt;alert(1)&lt;/script&gt; \\| then decide");
  });
});

describe("renderSarif", () => {
  const run = syntheticRun();
  const sarif = renderSarif(buildReport(run), run.findings) as {
    version: string;
    $schema: string;
    runs: { tool: { driver: { name: string; rules: { id: string }[] } }; results: Record<string, any>[] }[];
  };
  const results = sarif.runs.flatMap((r) => r.results);
  const byId = Object.fromEntries(results.map((r) => [r.partialFingerprints["a11yFixup/v1"], r]));

  it("is SARIF 2.1.0 with one run per tool and one result per finding", () => {
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.$schema).toContain("sarif-2.1.0");
    expect(sarif.runs.map((r) => r.tool.driver.name).sort()).toEqual(["ESLint", "axe-core"]);
    expect(Object.keys(byId).sort()).toEqual(run.findings.map((f) => f.id).sort());
    for (const r of sarif.runs) for (const res of r.results) expect(r.tool.driver.rules[res.ruleIndex]!.id).toBe(res.ruleId);
  });

  it("records status, fixes and suppressions", () => {
    expect(byId.f1).toMatchObject({ kind: "pass", properties: { status: "fixed-verified", fixes: { ref: "refs/a11y-fixup/2026-12-13-01/FG-01" } } });
    expect(byId.f6.suppressions).toEqual([{ kind: "external", justification: "decorative, hidden from everyone" }]);
    expect(byId.f7).toMatchObject({ kind: "fail", properties: { status: "deferred" } });
  });

  it("points at source only when the mapping is confident", () => {
    expect(byId.f1.locations[0].physicalLocation).toEqual({ artifactLocation: { uri: "index.html", uriBaseId: "%SRCROOT%" }, region: { startLine: 11 } });
    expect(byId.f5.locations[0].physicalLocation).toBeUndefined();
    expect(byId.f5.locations[0].logicalLocations[0].fullyQualifiedName).toContain("#f5");
  });
});
