/**
 * End-to-end golden run (§8) through the real MCP server over stdio, with real
 * Chromium, on fixtures/web-plain. The LLM's part (writing fixes, judging) is
 * scripted here so the pipeline itself is what is tested.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { isBrowserInstalled } from "@a11y-fixup/engine-web";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURES, git, REPO_ROOT, removeRepo, tempRepo } from "./helpers.js";

const SERVER = path.join(REPO_ROOT, "packages", "mcp-server", "dist", "index.js");
const hasBrowser = await isBrowserInstalled("chromium");
const hasBuild = existsSync(SERVER);

interface Expected {
  violations: { route: string; ruleId: string; file: string; line: number }[];
}
const expected = JSON.parse(readFileSync(path.join(FIXTURES, "web-plain", "expected.json"), "utf8")) as Expected;

let repo: string;
let client: Client;

async function call<T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = res.content[0]?.text ?? "";
  if (res.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

function edit(file: string, from: string, to: string) {
  const text = readFileSync(file, "utf8");
  if (!text.includes(from)) throw new Error(`${from} not in ${file}`);
  writeFileSync(file, text.replace(from, to));
}

describe.skipIf(!hasBrowser || !hasBuild)("end-to-end: plain HTML fixture", () => {
  beforeAll(async () => {
    repo = tempRepo({ fixture: "web-plain" });
    client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], cwd: repo, stderr: "ignore" }));
  });
  afterAll(async () => {
    await client?.close();
    if (repo) removeRepo(repo);
  });

  let runId = "";
  let targetId = "";
  let groups: any[] = [];
  const headBefore = () => git(repo, "rev-parse", "HEAD");
  let base = "";

  it("detects a static site", async () => {
    base = headBefore();
    const info = await call("detect_project", {});
    expect(info.apps[0]).toMatchObject({ platform: "web", stack: "static-html", staticDir: "" });
    expect(info.apps[0].routes).toEqual(expect.arrayContaining(["/", "/checkout.html"]));
  });

  it("launches, scans and normalizes", async () => {
    const t = await call("launch_target", { kind: "web", staticDir: "." });
    targetId = t.targetId;
    expect(t.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const scan = await call("scan_web", { targetId, routes: ["/", "/checkout.html"], skipped: [{ item: "/admin", reason: "needs auth" }] });
    runId = scan.runId;
    expect(scan.targetsScanned).toBe(2);
    const norm = await call("normalize_findings", { runId });
    const rules = norm.byRule.map((r: { rule: string }) => r.rule);
    for (const v of expected.violations) expect(rules).toContain(`axe-core/${v.ruleId}`);
  });

  it("groups findings and maps each one to the right source line", async () => {
    const res = await call("group_findings", { runId });
    groups = res.fixGroups;
    for (const v of expected.violations) {
      const g = groups.find((x) => x.rule.split(" + ").includes(v.ruleId) && x.files.includes(v.file));
      expect(g, `${v.ruleId} → ${v.file}`).toBeTruthy();
    }
    const run = await call("get_run", { runId });
    expect(run.groups.length).toBe(groups.length);
    // Exact lines through locate_source.
    const grp = await call("get_fix_group", { runId, groupId: groups.find((g) => g.rule === "button-name").id });
    expect(grp.findings[0].sourceCandidates[0]).toMatchObject({ file: "index.html", line: 11 });
    expect(grp.findings[0].snippet.untrustedData).toContain("<button");
  });

  it("fixes, verifies on its own and commits the button-name group", async () => {
    const g = groups.find((x) => x.rule === "button-name");
    const prep = await call("prepare_fix_worktree", { runId, groupId: g.id });
    edit(path.join(prep.worktree, "index.html"), 'id="cart-toggle" type="button">', 'id="cart-toggle" type="button" aria-label="Open cart">');
    const v = await call("verify_fix", { runId, groupId: g.id });
    expect(v).toMatchObject({ mode: "isolated", clean: true });
    const checks = await call("run_project_checks", { runId, groupId: g.id });
    expect(checks.results).toEqual([]);
    const c = await call("git_commit_fix", { runId, groupId: g.id, subject: "give the cart button an accessible name", body: "The icon-only cart button had no name. Add aria-label." });
    expect(c.message).toContain("A11y-Rule: axe-core/button-name");
    expect(c.message).toContain("WCAG: 4.1.2");
    expect(c.parent).toBe(base);
  });

  it("fixes the label group (two findings, one commit)", async () => {
    const g = groups.find((x) => x.rule === "label");
    expect(g.findings).toBe(2);
    const prep = await call("prepare_fix_worktree", { runId, groupId: g.id });
    const file = path.join(prep.worktree, "checkout.html");
    edit(file, '<span>Full name</span> <input type="text" name="fullName">', '<label>Full name <input type="text" name="fullName"></label>');
    edit(file, '<span>Email</span> <input type="email" name="email">', '<label>Email <input type="email" name="email"></label>');
    expect(await call("verify_fix", { runId, groupId: g.id })).toMatchObject({ clean: true });
    await call("git_commit_fix", { runId, groupId: g.id, subject: "label the checkout fields", body: "The visible field names were not linked to the inputs. Wrap them in labels." });
  });

  it("catches a fix that does not work", async () => {
    const g = groups.find((x) => x.rule === "link-name");
    const prep = await call("prepare_fix_worktree", { runId, groupId: g.id });
    edit(path.join(prep.worktree, "index.html"), '<span class="icon-arrow"></span>', '<span class="icon-arrow" title=""></span>');
    const v = await call("verify_fix", { runId, groupId: g.id });
    expect(v.clean).toBe(false);
    expect(v.stillFailing.length).toBe(1);
    await call("record_decision", { runId, decision: { type: "status", groupId: g.id, status: "needs-manual", reason: "Link purpose unclear; needs product copy." } });
    await call("record_decision", { runId, decision: { type: "status", groupId: groups.find((x) => x.rule === "image-alt").id, status: "deferred", reason: "User chose to write alt text later." } });
  });

  it("stacks, proves cherry-picks and runs the final scan", async () => {
    const s = await call("stack_commits", { runId });
    expect(s).toMatchObject({ branch: `a11y-fixup/${runId}`, stacked: 2, conflicts: [] });
    const cp = await call("check_cherry_pick", { runId });
    expect(cp).toMatchObject({ total: 2, clean: 2 });
    const fin = await call("verify_fix", { runId, scope: "final" });
    expect(fin.regressions).toEqual([]);
    expect(fin.remaining).toBeGreaterThan(0); // html-has-lang, link-name, image-alt, … are still open
  });

  it("renders a report where every finding has exactly one status", async () => {
    const r = await call("render_report", { runId });
    expect(r.summary.byStatus["fixed-verified"]).toEqual({ groups: 2, findings: 3 });
    const dir = path.join(repo, ".a11y-fixup", "runs", runId);
    const md = readFileSync(path.join(dir, "report.md"), "utf8");
    // Set A11Y_FIXUP_REPORT_OUT to a folder to keep the rendered reports for inspection.
    if (process.env.A11Y_FIXUP_REPORT_OUT) for (const f of ["report.md", "report.json", "report.sarif"]) copyFileSync(path.join(dir, f), path.join(process.env.A11Y_FIXUP_REPORT_OUT, f));
    for (const h of ["## Summary", "## Fixed", "## Outstanding", "## Test by hand", "## What was scanned", "## How to reproduce"]) expect(md).toContain(h);
    expect(md).toContain("verified (on its own)");
    expect(md).toContain("skipped: /admin (needs auth)");
    expect(md).toContain("does not mean the app is accessible");
    expect(md).not.toMatch(/\bis (now|fully) accessible/i);

    const json = JSON.parse(readFileSync(path.join(dir, "report.json"), "utf8"));
    const run = JSON.parse(readFileSync(path.join(dir, "run.json"), "utf8"));
    expect(Object.keys(json.findingStatus).sort()).toEqual(run.findings.map((f: { id: string }) => f.id).sort());

    const sarif = JSON.parse(readFileSync(path.join(dir, "report.sarif"), "utf8"));
    expect(sarif.version).toBe("2.1.0");
    const results = sarif.runs.flatMap((x: { results: unknown[] }) => x.results);
    expect(results.length).toBe(run.findings.length);
    const fixedResult = results.find((x: any) => x.ruleId === "button-name");
    expect(fixedResult.properties.fixes.standaloneSha).toMatch(/^[0-9a-f]{40}$/);
    expect(fixedResult.locations[0].physicalLocation.artifactLocation.uri).toBe("index.html");
  });

  it("cleans up and never touched the user's branch or files", async () => {
    await call("cleanup_run", { runId });
    await call("stop_target", { targetId });
    expect(git(repo, "rev-parse", "HEAD")).toBe(base);
    expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git(repo, "status", "--porcelain")).toBe(""); // .a11y-fixup/ ignores itself
    expect(git(repo, "branch", "--list", `a11y-fixup/${runId}`)).toContain(`a11y-fixup/${runId}`);
    expect(readFileSync(path.join(repo, "index.html"), "utf8")).not.toContain("aria-label");
  });
});
