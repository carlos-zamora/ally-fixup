/** render_report: writes report.md / report.json / report.sarif into the run directory. */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { requireRun, type RunRef } from "../pipeline/context.js";
import { runDir } from "../runStore.js";
import { toPosix } from "../util/text.js";
import { buildReport } from "./build.js";
import { renderMarkdown } from "./markdown.js";
import { renderSarif } from "./sarif.js";

export type ReportFormat = "md" | "json" | "sarif";

export async function renderReportTool(input: RunRef & { runId: string; formats?: ReportFormat[] }) {
  const run = await requireRun(input);
  const formats = input.formats?.length ? input.formats : (["md", "json", "sarif"] as ReportFormat[]);
  const data = buildReport(run);
  const dir = runDir(run.root, run.id);
  const paths: Record<string, string> = {};
  if (formats.includes("md")) {
    await writeFile(path.join(dir, "report.md"), renderMarkdown(data), "utf8");
    paths.md = path.join(dir, "report.md");
  }
  if (formats.includes("json")) {
    await writeFile(path.join(dir, "report.json"), JSON.stringify(data, null, 2), "utf8");
    paths.json = path.join(dir, "report.json");
  }
  if (formats.includes("sarif")) {
    await writeFile(path.join(dir, "report.sarif"), JSON.stringify(renderSarif(data, run.findings), null, 2), "utf8");
    paths.sarif = path.join(dir, "report.sarif");
  }
  return {
    runId: run.id,
    paths: Object.fromEntries(Object.entries(paths).map(([k, v]) => [k, toPosix(path.relative(run.root, v))])),
    summary: data.summary,
    integrationBranch: data.run.integrationBranch,
    manualTests: data.manualTests.length,
    reminder: "Show the summary and paths. Ask before pushing the branch or opening a PR: never assume.",
  };
}
