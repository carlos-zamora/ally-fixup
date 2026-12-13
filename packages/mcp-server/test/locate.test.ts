import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FileIndex, locateFinding } from "../src/locate.js";
import type { Finding } from "../src/model.js";
import { removeRepo, tempRepo } from "./helpers.js";

let repo: string;
let index: FileIndex;

beforeAll(async () => {
  repo = tempRepo({
    "site/index.html": '<!DOCTYPE html>\n<html>\n<body>\n  <button class="cart-toggle" id="cart-toggle" type="button"><svg></svg></button>\n  <a href="/x" class="checkout-link"><span></span></a>\n</body>\n</html>\n',
    "site/about.html": "<html><body><p>About</p></body></html>\n",
    "src/components/IconButton.tsx": "export function IconButton() {\n  return (\n    <button className=\"icon-button\">\n      {icon}\n    </button>\n  );\n}\n",
    "app/Views/MainWindow.xaml": '<Window Title="Fixture Notes">\n  <StackPanel>\n    <Button x:Name="SaveButton" Width="32"/>\n    <Button Width="32"><Ellipse/></Button>\n  </StackPanel>\n</Window>\n',
    "forms/MainForm.Designer.cs": 'partial class MainForm {\n  void InitializeComponent() {\n    this.refreshButton = new System.Windows.Forms.Button();\n    this.refreshButton.Name = "refreshButton";\n  }\n}\n',
  });
  index = await FileIndex.build(repo);
});
afterAll(() => removeRepo(repo));

const web = (ruleId: string, route: string, hints: Record<string, unknown>): Finding => ({
  id: "x",
  tool: "axe-core",
  ruleId,
  wcag: [],
  location: { route },
  hints,
  sourceCandidates: [],
});

describe("locate_source (web)", () => {
  it("maps a plain HTML element by id and exact opening tag", async () => {
    const c = await locateFinding(
      web("button-name", "/index.html", { tag: "button", id: "cart-toggle", classes: ["cart-toggle"], openingTag: '<button class="cart-toggle" id="cart-toggle" type="button">' }),
      index,
      "site",
    );
    expect(c[0]).toMatchObject({ file: "site/index.html", line: 4 });
    expect(c[0]!.confidence).toBeGreaterThanOrEqual(0.85);
  });

  it("maps page-level rules to the route's file", async () => {
    const c = await locateFinding(web("html-has-lang", "/", { tag: "html" }), index, "site");
    expect(c[0]).toMatchObject({ file: "site/index.html", line: 2 });
  });

  it("uses React dev metadata (_debugStack URL paths) via suffix matching", async () => {
    const c = await locateFinding(web("button-name", "/", { framework: "react", file: "/src/components/IconButton.tsx", line: 3, via: "react:_debugStack", componentName: "IconButton" }), index);
    expect(c[0]).toMatchObject({ file: "src/components/IconButton.tsx", line: 3 });
    expect(c[0]!.confidence).toBeGreaterThanOrEqual(0.75);
  });

  it("returns nothing rather than guessing", async () => {
    const c = await locateFinding(web("label", "/nowhere", { tag: "input" }), index);
    expect(c).toEqual([]);
  });
});

describe("locate_source (Windows)", () => {
  const win = (automationId: string | undefined, controlType: string): Finding => ({
    id: "w",
    tool: "axe-windows",
    ruleId: "NameNotNull",
    wcag: [],
    location: { window: "Fixture Notes", automationId, controlType },
    hints: { windowTitle: "Fixture Notes", automationId, controlType },
    sourceCandidates: [],
  });

  it("maps AutomationId to x:Name in XAML", async () => {
    const c = await locateFinding(win("SaveButton", "Button"), index);
    expect(c[0]).toMatchObject({ file: "app/Views/MainWindow.xaml", line: 3 });
    expect(c[0]!.confidence).toBeGreaterThanOrEqual(0.85);
  });

  it("maps AutomationId to a WinForms control in *.Designer.cs", async () => {
    const c = await locateFinding(win("refreshButton", "Button"), index);
    expect(c[0]).toMatchObject({ file: "forms/MainForm.Designer.cs", line: 3 });
  });

  it("finds the only unnamed element of the control type in the window's view", async () => {
    const c = await locateFinding(win(undefined, "Button"), index);
    expect(c[0]).toMatchObject({ file: "app/Views/MainWindow.xaml", line: 4 });
  });
});
