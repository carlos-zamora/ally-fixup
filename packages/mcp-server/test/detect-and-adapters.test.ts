import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectProject } from "../src/detect.js";
import { FIXTURES, REPO_ROOT } from "./helpers.js";

describe("detect_project", () => {
  it("plain HTML", async () => {
    const info = await detectProject(path.join(FIXTURES, "web-plain"));
    expect(info.apps).toHaveLength(1);
    expect(info.apps[0]).toMatchObject({ platform: "web", stack: "static-html", staticDir: "" });
    expect(info.apps[0]!.routes).toEqual(["/", "/checkout.html"]);
  });

  it("Vite + React with a11y linter and checks", async () => {
    const info = await detectProject(path.join(FIXTURES, "web-react"));
    expect(info.apps[0]).toMatchObject({ platform: "web", stack: "vite-react", startCommand: "npm run dev", defaultUrl: "http://localhost:5173" });
    expect(info.apps[0]!.linters).toContain("eslint-plugin-jsx-a11y");
    expect(info.apps[0]!.checks).toMatchObject({ build: "npm run build", lint: "npm run lint" });
  });

  it("WPF and WinForms", async () => {
    const wpf = await detectProject(path.join(FIXTURES, "wpf"));
    expect(wpf.apps[0]).toMatchObject({ platform: "windows", stack: "wpf", exe: "bin/Debug/net10.0-windows/A11yFixture.Wpf.exe" });
    expect(wpf.apps[0]!.windows).toEqual(["Fixture Notes (MainWindow.xaml)"]);
    const wf = await detectProject(path.join(FIXTURES, "winforms"));
    expect(wf.apps[0]).toMatchObject({ platform: "windows", stack: "winforms" });
    expect(wf.apps[0]!.windows).toEqual(["MainForm"]);
  });

  it("flags several apps as ambiguous", async () => {
    const info = await detectProject(FIXTURES);
    expect(info.ambiguous).toBe(true);
  });
});

describe("host adapters", () => {
  it("generated files are up to date with agents-src/", () => {
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, "agents-src", "build.mjs"), "--check"], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  const guard = (input: object) =>
    spawnSync(process.execPath, [path.join(REPO_ROOT, "agents-src", "hooks", "guard.mjs")], { input: JSON.stringify(input), encoding: "utf8" });
  const decision = (input: object) => {
    const out = guard(input).stdout;
    return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : "pass";
  };

  it("hook asks before pushing a fix branch", () => {
    expect(decision({ tool_name: "Bash", tool_input: { command: "git push origin a11y-fixup/2026-12-11-01" }, cwd: "/repo" })).toBe("ask");
  });
  it("hook denies raw git commit inside a fix worktree", () => {
    expect(decision({ tool_name: "Bash", tool_input: { command: "git commit -am x" }, cwd: "C:\\Temp\\a11yfx\\abcd\\run\\FG-01" })).toBe("deny");
  });
  it("hook denies hand-written fix(a11y) commits without trailers", () => {
    expect(decision({ tool_name: "Bash", tool_input: { command: 'git commit -m "fix(a11y): label"' }, cwd: "/repo" })).toBe("deny");
  });
  it("hook lets unrelated commands through", () => {
    expect(decision({ tool_name: "Bash", tool_input: { command: "git push origin main" }, cwd: "/repo" })).toBe("pass");
    expect(decision({ tool_name: "Bash", tool_input: { command: "npm test" }, cwd: "/repo" })).toBe("pass");
    expect(decision({ tool_name: "Read", tool_input: {} })).toBe("pass");
  });
});
