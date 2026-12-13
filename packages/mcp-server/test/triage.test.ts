import { describe, expect, it } from "vitest";
import type { WebScanResult } from "@a11y-fixup/engine-web";
import { ConfigSchema } from "../src/config.js";
import { groupFindings } from "../src/group.js";
import type { Finding } from "../src/model.js";
import { foldStaticIntoRuntime, mergeFindings, staticFindings, webFindings, windowsFindings } from "../src/normalize.js";
import { emptyRun } from "../src/runStore.js";
import type { WinScanResult } from "../src/sidecar.js";

const config = ConfigSchema.parse({});

function runShell() {
  return emptyRun({ id: "t", root: "/r", appDir: "", baseSha: "0".repeat(40), dirtyAtStart: false, config, overrides: {} });
}

const webRaw: WebScanResult = {
  engine: { name: "axe-core", version: "4.14.1", browser: "chromium", browserVersion: "1" },
  startedAt: "",
  finishedAt: "",
  pages: [
    {
      route: "/",
      url: "http://x/",
      violations: [
        {
          id: "button-name",
          impact: "critical",
          tags: ["wcag2a", "wcag412"],
          description: "",
          help: "Buttons must have discernible text",
          helpUrl: "https://dequeuniversity.com/rules/axe/4.14/button-name",
          nodes: [
            { target: [".icon-button:nth-child(2)"], html: '<button class="icon-button">', impact: "critical" },
            { target: [".icon-button:nth-child(3)"], html: '<button class="icon-button">', impact: "critical" },
          ],
        },
      ],
      incomplete: [{ id: "color-contrast", tags: [], description: "", help: "Contrast", helpUrl: "", nodes: [] }],
      passedRules: ["html-has-lang"],
      inapplicableRules: [],
    },
    { route: "/broken", url: "http://x/broken", violations: [], incomplete: [], passedRules: [], inapplicableRules: [], error: "net::ERR" },
  ],
};

describe("normalize", () => {
  it("turns axe output into findings and records coverage", () => {
    const run = runShell();
    const fs = webFindings(webRaw, "artifacts/a.json", run);
    expect(fs).toHaveLength(2);
    expect(fs[0]).toMatchObject({ tool: "axe-core", ruleId: "button-name", wcag: ["4.1.2"], impact: "critical", location: { route: "/" } });
    expect(run.coverage.scanned).toEqual([{ route: "/", state: undefined }]);
    expect(run.coverage.failed[0]).toMatchObject({ route: "/broken", error: "net::ERR" });
    expect(run.coverage.incomplete["color-contrast"]!.routes).toEqual(["/"]);
    expect(run.coverage.testedRules).toContain("html-has-lang");
  });

  it("deduplicates by fingerprint", () => {
    const run = runShell();
    const a = webFindings(webRaw, "a", run);
    const b = webFindings(webRaw, "b", run);
    const all: Finding[] = [];
    expect(mergeFindings(all, a)).toEqual({ added: 2, duplicates: 0 });
    expect(mergeFindings(all, b)).toEqual({ added: 0, duplicates: 2 });
  });

  it("normalizes Axe.Windows output from the sidecar", () => {
    const run = runShell();
    const raw: WinScanResult = {
      engine: { name: "axe-windows", version: "2.4.2" },
      window: { title: "Fixture Notes", handle: 1, processId: 2 },
      errors: [
        {
          ruleId: "NameNotNull",
          description: "Name must not be null",
          standard: "ObjectInformation",
          element: { automationId: "SaveButton", controlType: "Button", path: "Window[Fixture Notes]/ToolBar/Button[SaveButton]" },
        },
      ],
    };
    const [f] = windowsFindings(raw, "w", run);
    expect(f).toMatchObject({ tool: "axe-windows", ruleId: "NameNotNull", wcag: ["4.1.2"], location: { window: "Fixture Notes", automationId: "SaveButton", controlType: "Button" } });
  });

  it("folds a static finding into the runtime finding at the same place", () => {
    const run = runShell();
    const runtime = webFindings(webRaw, "a", run)[0]!;
    runtime.sourceCandidates = [{ file: "src/IconButton.jsx", line: 5, confidence: 0.75, evidence: "react" }];
    const stat = staticFindings(
      { tool: "eslint", version: "9", results: [{ filePath: "/r/src/IconButton.jsx", messages: [{ ruleId: "jsx-a11y/control-has-associated-label", message: "x", line: 6, severity: 2 }] }] },
      "/r",
      "s",
    );
    expect(stat).toHaveLength(1);
    const all = [runtime, ...stat];
    const folded = foldStaticIntoRuntime(all);
    expect(folded).toEqual([stat[0]!.id]);
    expect(runtime.sourceCandidates[0]).toMatchObject({ file: "src/IconButton.jsx", line: 6, confidence: 1 });
    expect(runtime.mergedFrom).toEqual([stat[0]!.id]);
  });
});

function finding(id: string, ruleId: string, file: string | undefined, line?: number, confidence = 0.9, extra: Partial<Finding> = {}): Finding {
  return {
    id,
    tool: "axe-core",
    ruleId,
    wcag: ["4.1.2"],
    impact: "serious",
    location: { route: "/" },
    sourceCandidates: file ? [{ file, line, confidence, evidence: "test" }] : [],
    located: true,
    ...extra,
  };
}

describe("group_findings", () => {
  it("groups by rule × component: one shared component is one group", () => {
    const fs = Array.from({ length: 24 }, (_, i) => finding(`f${i}`, "button-name", "src/IconButton.tsx", 5));
    fs.push(finding("l1", "label", "src/Checkout.tsx", 10), finding("l2", "label", "src/Checkout.tsx", 11));
    const groups = groupFindings(fs, config);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ id: "FG-01", ruleId: "button-name", files: ["src/IconButton.tsx"], class: "auto" });
    expect(groups[0]!.findingIds).toHaveLength(24);
    expect(groups[1]).toMatchObject({ id: "FG-02", ruleId: "label" });
  });

  it("is deterministic regardless of input order", () => {
    const fs = [finding("a", "label", "x.tsx", 1), finding("b", "image-alt", "y.tsx", 1), finding("c", "button-name", "z.tsx", 1)];
    const one = groupFindings(fs, config);
    const two = groupFindings([...fs].reverse(), config);
    expect(one).toEqual(two);
  });

  it("splits a group that would touch more than maxFilesPerGroup files", () => {
    // One component spread over markup + stylesheet: one group by default…
    const fs = [finding("a", "color-contrast", "src/Card.tsx", 4), finding("b", "color-contrast", "src/Card.module.css", 9)];
    expect(groupFindings(fs, config)).toHaveLength(1);
    // …split when the limit is lower than the number of files.
    const groups = groupFindings(fs, ConfigSchema.parse({ grouping: { maxFilesPerGroup: 1 } }));
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.files.length === 1)).toBe(true);
  });

  it("merges groups whose edits touch the same line", () => {
    const fs = [finding("a", "aria-allowed-attr", "src/Nav.tsx", 12), finding("b", "aria-roles", "src/Nav.tsx", 12)];
    const groups = groupFindings(fs, config);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.ruleIds).toEqual(["aria-allowed-attr", "aria-roles"]);
  });

  it("classes design-system and token fixes as manual", () => {
    const groups = groupFindings([finding("a", "color-contrast", "src/tokens/colors.ts", 3)], config);
    expect(groups[0]).toMatchObject({ class: "manual" });
    expect(groups[0]!.classReason).toMatch(/design system/);
  });

  it("keeps unmapped findings visible and flags low confidence", () => {
    const groups = groupFindings([finding("a", "label", undefined), finding("b", "link-name", "a.html", 3, 0.4)], config);
    expect(groups.find((g) => g.ruleId === "label")!.component).toBe("unmapped:/");
    expect(groups.find((g) => g.ruleId === "link-name")!.mappingConfidence).toBe(0.4);
  });

  it("numbers Windows groups FG-W1…", () => {
    const groups = groupFindings([finding("w", "NameNotNull", "MainWindow.xaml", 8, 0.85, { tool: "axe-windows" })], config);
    expect(groups[0]!.id).toBe("FG-W1");
  });
});
