/**
 * The web engine on real Chromium: axe-core on the plain HTML fixture, declarative
 * steps, rule-restricted re-scans, and the in-page source hints. Skips itself when
 * Playwright's Chromium is not installed (`npx playwright install chromium`).
 */
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectHintsInPage, isBrowserInstalled, scanWeb, tagsFor } from "../src/index.js";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "fixtures", "web-plain");
const expected = JSON.parse(readFileSync(path.join(FIXTURE, "expected.json"), "utf8")) as { violations: { route: string; ruleId: string }[] };
const axeVersion = (createRequire(import.meta.url)("axe-core/package.json") as { version: string }).version;
const hasBrowser = await isBrowserInstalled("chromium");

/** A page whose image without alt text appears only after a secret is typed and a button clicked. */
const STEPS_PAGE = `<!doctype html><html lang="en"><head><title>Steps</title></head><body><main>
<label>Password <input id="pw" type="password"></label>
<button type="button" onclick="if (document.getElementById('pw').value === 'open-sesame') document.getElementById('out').innerHTML = '<img src=x.png>'">Reveal</button>
<div id="out"></div></main></body></html>`;

describe("tagsFor", () => {
  it("maps WCAG levels to axe tags", () => {
    expect(tagsFor("A", false)).toEqual(["wcag2a", "wcag21a"]);
    expect(tagsFor("AA", true)).toEqual(["wcag2a", "wcag21a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"]);
    expect(tagsFor("AAA", false)).toContain("wcag2aaa");
  });
});

describe.skipIf(!hasBrowser)("scanWeb on Chromium", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x").pathname;
      if (url === "/steps.html") {
        res.writeHead(200, { "content-type": "text/html" }).end(STEPS_PAGE);
        return;
      }
      try {
        const file = path.join(FIXTURE, url === "/" ? "index.html" : decodeURIComponent(url));
        const body = readFileSync(file);
        const type = file.endsWith(".css") ? "text/css" : file.endsWith(".svg") ? "image/svg+xml" : "text/html";
        res.writeHead(200, { "content-type": type }).end(body);
      } catch {
        res.writeHead(404).end("not found");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("finds every known violation of the fixture, with the pinned axe-core", async () => {
    const result = await scanWeb({ baseUrl, targets: [{ route: "/" }, { route: "/checkout.html" }], tags: tagsFor("AA", true) });
    expect(result.engine).toMatchObject({ name: "axe-core", version: axeVersion, browser: "chromium" });
    expect(result.pages.map((p) => p.error)).toEqual([undefined, undefined]);
    for (const v of expected.violations) {
      const page = result.pages.find((p) => p.route === v.route)!;
      expect(page.violations.map((r) => r.id), `${v.route} ${v.ruleId}`).toContain(v.ruleId);
    }
    const labels = result.pages[1]!.violations.find((r) => r.id === "label")!;
    expect(labels.nodes).toHaveLength(2);
    expect(result.pages[0]!.passedRules.length).toBeGreaterThan(0);
  });

  it("attaches source hints to each failing node", async () => {
    const result = await scanWeb({ baseUrl, targets: [{ route: "/" }], rules: ["button-name"] });
    const node = result.pages[0]!.violations.find((r) => r.id === "button-name")!.nodes[0]!;
    expect(node.hints).toMatchObject({ tag: "button", id: "cart-toggle" });
    expect(node.hints!.openingTag).toContain('id="cart-toggle"');
  });

  it("re-scans only the requested rules", async () => {
    const result = await scanWeb({ baseUrl, targets: [{ route: "/checkout.html" }], rules: ["label"] });
    const page = result.pages[0]!;
    expect(page.violations.map((r) => r.id)).toEqual(["label"]);
    expect([...page.passedRules, ...page.inapplicableRules].every((id) => id === "label")).toBe(true);
  });

  it("runs declarative steps and takes credentials only from the environment", async () => {
    process.env.A11YFX_TEST_SECRET = "open-sesame";
    try {
      const steps = [
        { action: "fill" as const, selector: "#pw", valueFromEnv: "A11YFX_TEST_SECRET" },
        { action: "click" as const, role: "button", name: "Reveal" },
      ];
      const result = await scanWeb({ baseUrl, targets: [{ route: "/steps.html", state: "revealed", steps }], rules: ["image-alt"] });
      expect(result.pages[0]!.state).toBe("revealed");
      expect(result.pages[0]!.violations.map((r) => r.id)).toEqual(["image-alt"]);
      expect(JSON.stringify(result)).not.toContain("open-sesame");
    } finally {
      delete process.env.A11YFX_TEST_SECRET;
    }
  });

  it("reports a missing environment variable and an unreachable page per target instead of throwing", async () => {
    const steps = [{ action: "fill" as const, selector: "#pw", valueFromEnv: "A11YFX_TEST_UNSET" }];
    const a = await scanWeb({ baseUrl, targets: [{ route: "/steps.html", steps }] });
    expect(a.pages[0]!.error).toContain("A11YFX_TEST_UNSET is not set");
    const b = await scanWeb({ baseUrl: "http://127.0.0.1:1", targets: [{ route: "/" }], navigationTimeoutMs: 5000 });
    expect(b.pages[0]!.error).toBeTruthy();
  });
});

describe.skipIf(!hasBrowser)("collectHintsInPage", () => {
  it("reads React, Vue and Svelte dev metadata plus generic attributes", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(
        `<div><button id="rb" class="btn-primary css-1x2y3z" data-testid="buy" aria-label="Buy">Buy now</button></div>` +
          `<div id="v"><span id="vs">Card</span></div><p id="s">Nav</p><button id="r19">x</button>`,
      );
      await page.evaluate(() => {
        // Shapes of the dev-mode metadata each framework leaves on DOM nodes.
        const rb = document.getElementById("rb") as unknown as Record<string, unknown>;
        rb["__reactFiber$abc"] = { type: "button", return: { type: { name: "BuyButton" }, _debugSource: { fileName: "/src/BuyButton.jsx", lineNumber: 7, columnNumber: 5 } } };
        (document.getElementById("v") as unknown as Record<string, unknown>).__vueParentComponent = { type: { __file: "/src/Card.vue", __name: "Card" } };
        (document.getElementById("s") as unknown as Record<string, unknown>).__svelte_meta = { loc: { file: "src/Nav.svelte", line: 3, column: 2 } };
        const stack =
          "Error\n    at jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:10:20)\n" +
          "    at IconButton (http://localhost:5173/src/components/IconButton.jsx?t=123:3:10)";
        (document.getElementById("r19") as unknown as Record<string, unknown>)["__reactFiber$x"] = { type: "button", _debugStack: { stack }, return: { type: { name: "IconButton" } } };
      });
      const [react18, vue, svelte, react19, missing, invalid] = await page.evaluate(collectHintsInPage, ["#rb", "#vs", "#s", "#r19", "#nope", "!!bad"]);

      expect(react18).toMatchObject({
        framework: "react", file: "/src/BuyButton.jsx", line: 7, column: 5, via: "react:_debugSource", componentName: "BuyButton",
        tag: "button", id: "rb", testId: "buy", ariaLabel: "Buy", classes: ["btn-primary"], text: "Buy now",
      });
      expect(react18!.openingTag).toMatch(/^<button id="rb"/);
      expect(vue).toMatchObject({ framework: "vue", file: "/src/Card.vue", componentName: "Card", via: "vue:__file" });
      expect(svelte).toMatchObject({ framework: "svelte", file: "src/Nav.svelte", line: 3, via: "svelte:__svelte_meta" });
      expect(react19).toMatchObject({ framework: "react", file: "/src/components/IconButton.jsx", line: 3, column: 10, via: "react:_debugStack", componentName: "IconButton" });
      expect(missing).toBeNull();
      expect(invalid).toBeNull();
    } finally {
      await browser.close();
    }
  });
});
