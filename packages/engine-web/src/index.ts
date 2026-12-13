import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from "playwright";
import { AxeBuilder } from "@axe-core/playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { collectHintsInPage } from "./hints.js";
import type {
  AxeNodeResult,
  AxeRuleResult,
  SourceHints,
  WebScanOptions,
  WebScanPageResult,
  WebScanResult,
  WebStep,
} from "./types.js";

export * from "./types.js";
export { collectHintsInPage } from "./hints.js";

export const DEFAULT_TAGS_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** axe tags for a WCAG level, optionally with Deque best practices. */
export function tagsFor(level: "A" | "AA" | "AAA", includeBestPractices: boolean): string[] {
  const tags = ["wcag2a", "wcag21a"];
  if (level !== "A") tags.push("wcag2aa", "wcag21aa", "wcag22aa");
  if (level === "AAA") tags.push("wcag2aaa");
  if (includeBestPractices) tags.push("best-practice");
  return tags;
}

/** True when the Playwright browser binary for `name` is installed. */
export async function isBrowserInstalled(name: "chromium" | "firefox" | "webkit" = "chromium"): Promise<boolean> {
  const { existsSync } = await import("node:fs");
  const type = { chromium, firefox, webkit }[name];
  try {
    return existsSync(type.executablePath());
  } catch {
    return false;
  }
}

export class BrowserNotInstalledError extends Error {
  constructor(browser: string) {
    super(`Playwright ${browser} is not installed. Run: npx playwright install ${browser}`);
    this.name = "BrowserNotInstalledError";
  }
}

function resolveUrl(baseUrl: string, route: string): string {
  if (/^https?:\/\//i.test(route) || route.startsWith("file:")) return route;
  return new URL(route.replace(/^\/?/, "/"), baseUrl.endsWith("/") ? baseUrl : baseUrl + "/").toString();
}

async function runStep(page: Page, baseUrl: string, step: WebStep, defaultTimeout: number): Promise<void> {
  const timeout = step.ms ?? defaultTimeout;
  const locator = () => {
    if (step.role) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return page.getByRole(step.role as any, step.name ? { name: step.name } : undefined).first();
    }
    if (step.selector) return page.locator(step.selector).first();
    if (step.name) return page.getByText(step.name, { exact: false }).first();
    throw new Error(`Step "${step.action}" needs a selector, role or name`);
  };
  const value = (): string => {
    if (step.valueFromEnv) {
      const v = process.env[step.valueFromEnv];
      if (v === undefined) throw new Error(`Environment variable ${step.valueFromEnv} is not set`);
      return v;
    }
    return step.value ?? "";
  };

  switch (step.action) {
    case "goto":
      await page.goto(resolveUrl(baseUrl, step.url ?? "/"), { timeout, waitUntil: "load" });
      break;
    case "click":
      await locator().click({ timeout });
      break;
    case "fill":
      await locator().fill(value(), { timeout });
      break;
    case "press":
      if (step.selector || step.role) await locator().press(step.key ?? "Enter", { timeout });
      else await page.keyboard.press(step.key ?? "Enter");
      break;
    case "hover":
      await locator().hover({ timeout });
      break;
    case "check":
      await locator().check({ timeout });
      break;
    case "select":
      await locator().selectOption(value(), { timeout });
      break;
    case "waitFor":
      await locator().waitFor({ state: "visible", timeout });
      break;
    case "wait":
      await page.waitForTimeout(step.ms ?? 500);
      break;
    default:
      throw new Error(`Unknown step action: ${(step as WebStep).action}`);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toRuleResult(r: any): AxeRuleResult {
  return {
    id: r.id,
    impact: r.impact ?? null,
    tags: r.tags ?? [],
    description: r.description ?? "",
    help: r.help ?? "",
    helpUrl: r.helpUrl ?? "",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    nodes: (r.nodes ?? []).map((n: any): AxeNodeResult => ({
      // Nested arrays mean iframe / shadow DOM paths; flatten to strings for storage.
      target: (n.target ?? []).map((t: unknown) => (Array.isArray(t) ? t.join(" >>> ") : String(t))),
      html: typeof n.html === "string" ? n.html.slice(0, 2000) : "",
      failureSummary: n.failureSummary,
      impact: n.impact ?? null,
    })),
  };
}

async function attachHints(page: Page, rules: AxeRuleResult[]): Promise<void> {
  const selectors: string[] = [];
  const nodes: AxeNodeResult[] = [];
  for (const rule of rules) {
    for (const node of rule.nodes) {
      // Only simple top-document selectors can be resolved with querySelector.
      if (node.target.length === 1 && node.target[0] && !node.target[0].includes(">>>")) {
        selectors.push(node.target[0]);
        nodes.push(node);
      }
    }
  }
  if (!selectors.length) return;
  let hints: (SourceHints | null)[] = [];
  try {
    hints = await page.evaluate(collectHintsInPage, selectors);
  } catch {
    return; // hints are best-effort
  }
  nodes.forEach((node, i) => {
    const h = hints[i];
    if (h) node.hints = h;
  });
}

function slug(s: string): string {
  return s.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "root";
}

/**
 * Scans each target (route + optional UI state) with axe-core in a fresh page.
 * One browser and one context are shared by all targets so a login done with
 * `loginSteps` carries over.
 */
export async function scanWeb(opts: WebScanOptions): Promise<WebScanResult> {
  const browserName = opts.browser ?? "chromium";
  if (!(await isBrowserInstalled(browserName))) throw new BrowserNotInstalledError(browserName);
  const type = { chromium, firefox, webkit }[browserName];
  const navTimeout = opts.navigationTimeoutMs ?? 30_000;
  const startedAt = new Date().toISOString();

  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  const pages: WebScanPageResult[] = [];
  let axeVersion = "unknown";
  try {
    browser = await type.launch({ headless: true });
    context = await browser.newContext(opts.storageStatePath ? { storageState: opts.storageStatePath } : {});

    if (opts.loginSteps?.length) {
      const loginPage = await context.newPage();
      await loginPage.goto(resolveUrl(opts.baseUrl, opts.loginUrl ?? "/"), { timeout: navTimeout });
      for (const step of opts.loginSteps) await runStep(loginPage, opts.baseUrl, step, navTimeout);
      await loginPage.waitForLoadState("networkidle", { timeout: navTimeout }).catch(() => undefined);
      await loginPage.close();
    }

    if (opts.screenshotDir) await mkdir(opts.screenshotDir, { recursive: true });

    for (const target of opts.targets) {
      const url = resolveUrl(opts.baseUrl, target.route);
      const page = await context.newPage();
      const result: WebScanPageResult = {
        route: target.route,
        state: target.state,
        url,
        violations: [],
        incomplete: [],
        passedRules: [],
        inapplicableRules: [],
      };
      try {
        await page.goto(url, { timeout: navTimeout, waitUntil: "load" });
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
        for (const step of target.steps ?? []) await runStep(page, opts.baseUrl, step, navTimeout);

        let builder = new AxeBuilder({ page });
        if (opts.rules?.length) builder = builder.withRules(opts.rules);
        else if (opts.tags?.length) builder = builder.withTags(opts.tags);
        const axe = await builder.analyze();
        axeVersion = axe.testEngine?.version ?? axeVersion;

        result.violations = axe.violations.map(toRuleResult);
        result.incomplete = axe.incomplete.map(toRuleResult);
        result.passedRules = axe.passes.map((r) => r.id);
        result.inapplicableRules = axe.inapplicable.map((r) => r.id);
        if (opts.collectSourceHints !== false) await attachHints(page, result.violations);
        if (opts.screenshotDir) {
          const file = path.join(opts.screenshotDir, `${slug(target.route)}${target.state ? "--" + slug(target.state) : ""}.png`);
          await page.screenshot({ path: file, fullPage: true });
          result.screenshotPath = file;
        }
      } catch (err) {
        result.error = err instanceof Error ? err.message : String(err);
      } finally {
        await page.close().catch(() => undefined);
      }
      pages.push(result);
    }

    return {
      engine: { name: "axe-core", version: axeVersion, browser: browserName, browserVersion: browser.version() },
      startedAt,
      finishedAt: new Date().toISOString(),
      pages,
    };
  } finally {
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}
