import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectProject } from "../src/detect.js";
import { FIXTURES } from "./helpers.js";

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
