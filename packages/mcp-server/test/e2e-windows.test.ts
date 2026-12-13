/**
 * Windows end-to-end run on fixtures/wpf through the real MCP server and the
 * .NET sidecar. Opens real windows, so it only runs when A11Y_FIXUP_WIN_E2E=1
 * (npm run test:e2e:windows) on an interactive desktop.
 *
 * Sidecar: A11Y_FIXUP_WIN_SIDECAR, else packages/win32-<arch>/bin (npm run build:sidecar),
 * else the Debug build of packages/engine-windows.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { git, REPO_ROOT, removeRepo, tempRepo } from "./helpers.js";

const SERVER = path.join(REPO_ROOT, "packages", "mcp-server", "dist", "index.js");
const arch = process.arch === "arm64" ? "arm64" : "x64";
const SIDECAR = [
  process.env.A11Y_FIXUP_WIN_SIDECAR,
  path.join(REPO_ROOT, "packages", `win32-${arch}`, "bin", "a11y-fixup-win.exe"),
  path.join(REPO_ROOT, "packages", "engine-windows", "src", "bin", "Debug", "net10.0-windows", `win-${arch}`, "a11y-fixup-win.exe"),
].find((p) => p && existsSync(p));
const enabled = process.platform === "win32" && process.env.A11Y_FIXUP_WIN_E2E === "1" && !!SIDECAR && existsSync(SERVER);

let repo: string;
let client: Client;

async function call<T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  if (res.isError) throw new Error(`${name} failed: ${res.content[0]?.text}`);
  return JSON.parse(res.content[0]!.text) as T;
}

describe.skipIf(!enabled)("end-to-end: WPF fixture", () => {
  beforeAll(async () => {
    repo = tempRepo({ fixture: "wpf" });
    writeFileSync(path.join(repo, ".gitignore"), "bin/\nobj/\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "ignore build output");
    execFileSync("dotnet", ["build", "A11yFixture.Wpf.csproj", "-nologo", "-v:q"], { cwd: repo, stdio: "ignore" });
    client = new Client({ name: "e2e-win", version: "0" });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [SERVER], cwd: repo, stderr: "ignore", env: { ...process.env, A11Y_FIXUP_WIN_SIDECAR: SIDECAR! } as Record<string, string> }),
    );
  }, 180_000);
  afterAll(async () => {
    await client?.close();
    if (repo) removeRepo(repo);
  });

  let runId = "";
  let group: any;

  it("detects the WPF app and its window", async () => {
    const info = await call("detect_project", {});
    expect(info.apps[0]).toMatchObject({ platform: "windows", stack: "wpf", project: "A11yFixture.Wpf.csproj", exe: "bin/Debug/net10.0-windows/A11yFixture.Wpf.exe" });
    expect(info.apps[0].windows[0]).toContain("Fixture Notes");
  });

  it("scans with Axe.Windows and maps findings to XAML", async () => {
    const t = await call("launch_target", { kind: "windows", exe: "bin/Debug/net10.0-windows/A11yFixture.Wpf.exe" });
    const scan = await call("scan_windows", { targetId: t.targetId, project: "A11yFixture.Wpf.csproj" });
    runId = scan.runId;
    expect(scan.scans[0].errors).toBeGreaterThanOrEqual(3);
    expect(scan.scans[0].a11ytest).toMatch(/\.a11ytest$/);
    expect(scan.scans[0].window).toMatchObject({ untrustedData: expect.stringContaining("Fixture Notes") }); // the title comes from the app
    expect(scan.scans[0].error).toBeUndefined();
    await call("stop_target", { targetId: t.targetId });
    await call("normalize_findings", { runId });
    const g = await call("group_findings", { runId });
    group = g.fixGroups.find((x: any) => x.rule === "NameNotNull");
    expect(group).toMatchObject({ id: "FG-W1", class: "auto", files: ["MainWindow.xaml"] });
    const detail = await call("get_fix_group", { runId, groupId: group.id });
    const save = detail.findings.find((f: any) => f.uia?.automationId?.untrustedData === "SaveButton");
    expect(save.sourceCandidates[0]).toMatchObject({ file: "MainWindow.xaml", line: 8 });
  }, 120_000);

  it("fixes the group, rebuilds and verifies it on its own", async () => {
    const prep = await call("prepare_fix_worktree", { runId, groupId: group.id });
    const file = path.join(prep.worktree, "MainWindow.xaml");
    let x = readFileSync(file, "utf8");
    x = x.replace('<ToolBar DockPanel.Dock="Top">', '<ToolBar DockPanel.Dock="Top" AutomationProperties.Name="Note actions">');
    x = x.replace('<Button x:Name="SaveButton"', '<Button x:Name="SaveButton" AutomationProperties.Name="Save"');
    x = x.replace('<Button Width="32" Height="32">', '<Button Width="32" Height="32" AutomationProperties.Name="Delete">');
    x = x.replace('<TextBlock Text="Title" />', '<TextBlock x:Name="TitleLabel" Text="Title" />');
    x = x.replace('<TextBox x:Name="TitleBox"', '<TextBox x:Name="TitleBox" AutomationProperties.LabeledBy="{Binding ElementName=TitleLabel}"');
    writeFileSync(file, x);
    const v = await call("verify_fix", { runId, groupId: group.id });
    expect(v).toMatchObject({ mode: "isolated", clean: true });
    const c = await call("git_commit_fix", { runId, groupId: group.id, subject: "name the toolbar, buttons and title box", body: "Icon-only buttons and the title box had no UIA name. Add AutomationProperties.Name and LabeledBy." });
    expect(c.message).toContain("A11y-Rule: axe-windows/NameNotNull");
  }, 300_000);

  it("stacks, proves and reports with the Accessibility Insights hand-off", async () => {
    expect(await call("stack_commits", { runId })).toMatchObject({ stacked: 1, conflicts: [] });
    expect(await call("check_cherry_pick", { runId })).toMatchObject({ clean: 1 });
    const fin = await call("verify_fix", { runId, scope: "final" });
    expect(fin.regressions).toEqual([]);
    await call("render_report", { runId });
    const md = readFileSync(path.join(repo, ".a11y-fixup", "runs", runId, "report.md"), "utf8");
    expect(md).toContain("## Inspect in Accessibility Insights");
    expect(md).toContain("https://accessibilityinsights.io/downloads/");
    expect(md).toMatch(/FG-W1: \[artifacts\/.*\.a11ytest\]/);
    await call("cleanup_run", { runId });
  }, 300_000);
});
