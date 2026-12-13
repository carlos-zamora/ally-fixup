/** report.sarif: SARIF 2.1.0 for CI, GitHub code scanning and IDEs. One result per finding. */
import type { Finding, Impact } from "../model.js";
import type { ReportData } from "./build.js";

const LEVEL: Record<Impact, "error" | "warning" | "note"> = { critical: "error", serious: "error", moderate: "warning", minor: "note" };

const TOOL_INFO: Record<string, { name: string; informationUri: string }> = {
  "axe-core": { name: "axe-core", informationUri: "https://github.com/dequelabs/axe-core" },
  "axe-windows": { name: "Axe.Windows", informationUri: "https://github.com/microsoft/axe-windows" },
  eslint: { name: "ESLint", informationUri: "https://eslint.org" },
};

export function renderSarif(r: ReportData, findings: Finding[]): object {
  const byTool = new Map<string, Finding[]>();
  for (const f of findings) byTool.set(f.tool, [...(byTool.get(f.tool) ?? []), f]);
  const groupById = new Map(r.groups.map((g) => [g.group.id, g]));

  const runs = [...byTool.entries()].map(([tool, fs]) => {
    const ruleIds = [...new Set(fs.map((f) => f.ruleId))].sort();
    const info = TOOL_INFO[tool] ?? { name: tool, informationUri: "https://github.com/" };
    return {
      tool: {
        driver: {
          name: info.name,
          informationUri: info.informationUri,
          version: fs.find((f) => f.toolVersion)?.toolVersion,
          rules: ruleIds.map((id) => {
            const f = fs.find((x) => x.ruleId === id)!;
            return {
              id,
              shortDescription: { text: f.help ?? id },
              helpUri: f.helpUrl,
              properties: { tags: ["accessibility", ...f.wcag.map((w) => `WCAG ${w}`)] },
            };
          }),
        },
      },
      automationDetails: { id: `a11y-fixup/${r.run.id}/${tool}` },
      originalUriBaseIds: { "%SRCROOT%": { description: { text: "Repository root" } } },
      properties: { a11yFixupRun: r.run.id, baseSha: r.run.base, baseBranch: r.run.baseBranch, integrationBranch: r.run.integrationBranch },
      results: fs.map((f) => {
        const st = r.findingStatus[f.id];
        const rg = st ? groupById.get(st.groupId) : undefined;
        const top = f.sourceCandidates[0];
        const physical =
          top && top.confidence >= r.run.effectiveConfig.locate.minConfidence
            ? [{ physicalLocation: { artifactLocation: { uri: top.file, uriBaseId: "%SRCROOT%" }, ...(top.line ? { region: { startLine: top.line } } : {}) } }]
            : [];
        const logical = [
          {
            fullyQualifiedName: [f.location.route ?? f.location.window, f.location.state, f.location.selector ?? f.location.uiaPath].filter(Boolean).join(" › "),
            kind: f.location.selector ? "element" : "uiElement",
          },
        ];
        const suppressed = st?.status === "false-positive";
        return {
          ruleId: f.ruleId,
          ruleIndex: ruleIds.indexOf(f.ruleId),
          level: f.impact ? LEVEL[f.impact] : "warning",
          kind: st?.status === "fixed-verified" ? "pass" : "fail",
          message: { text: `${f.help ?? f.ruleId}${f.failureSummary ? `\n${f.failureSummary}` : ""}` },
          locations: physical.length ? physical.map((p) => ({ ...p, logicalLocations: logical })) : [{ logicalLocations: logical }],
          partialFingerprints: { "a11yFixup/v1": f.id },
          ...(suppressed ? { suppressions: [{ kind: "external", justification: rg?.status.reason ?? "" }] } : {}),
          properties: {
            groupId: st?.groupId,
            status: st?.status,
            wcag: f.wcag,
            impact: f.impact,
            fixes: rg?.commit
              ? {
                  standaloneSha: rg.commit.standaloneSha,
                  integrationSha: rg.commit.integrationSha,
                  ref: `refs/a11y-fixup/${r.run.id}/${rg.group.id}`,
                  branch: r.run.integrationBranch,
                  verifiedIn: rg.status.verifiedIn,
                  cherryPickClean: rg.commit.cherryPickClean,
                }
              : undefined,
            sourceCandidates: f.sourceCandidates.slice(0, 3),
          },
        };
      }),
    };
  });

  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs,
  };
}
