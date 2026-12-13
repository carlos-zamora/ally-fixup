/**
 * Public types for the web scanning engine (Playwright + axe-core).
 *
 * Steps are declarative on purpose: a scan plan can describe how to reach a UI
 * state (open a dialog, submit an empty form) without running arbitrary code.
 */

export type WebStepAction =
  | "goto"
  | "click"
  | "fill"
  | "press"
  | "hover"
  | "check"
  | "select"
  | "waitFor"
  | "wait";

export interface WebStep {
  action: WebStepAction;
  /** CSS or Playwright selector. Use either `selector` or `role` (+ `name`). */
  selector?: string;
  /** ARIA role for `getByRole`, e.g. "button". */
  role?: string;
  /** Accessible name used with `role`, or link/button text. */
  name?: string;
  /** Literal value for `fill` / `select`. */
  value?: string;
  /** Name of an environment variable that holds the value (credentials). Never logged. */
  valueFromEnv?: string;
  /** Key for `press`, e.g. "Escape". */
  key?: string;
  /** Path or absolute URL for `goto`. */
  url?: string;
  /** Milliseconds for `wait`, or timeout override for other actions. */
  ms?: number;
}

export interface WebScanTarget {
  /** Route path relative to the base URL, e.g. "/checkout". */
  route: string;
  /** Name of the UI state; omitted for the default state of the route. */
  state?: string;
  /** Steps that bring the page into `state` after navigation. */
  steps?: WebStep[];
}

export interface WebScanOptions {
  baseUrl: string;
  targets: WebScanTarget[];
  /** axe tags to run, e.g. ["wcag2a","wcag2aa","wcag21aa","wcag22aa","best-practice"]. */
  tags?: string[];
  /** Restrict the run to these axe rule ids (used by verification re-scans). */
  rules?: string[];
  browser?: "chromium" | "firefox" | "webkit";
  /** Playwright storageState file produced by the user (cookies / local storage). */
  storageStatePath?: string;
  /** Steps run once before the targets, e.g. a login form filled from env vars. */
  loginSteps?: WebStep[];
  loginUrl?: string;
  navigationTimeoutMs?: number;
  /** Collect framework/source hints for each violating node (default true). */
  collectSourceHints?: boolean;
  /** Directory to write one full-page screenshot per target (opt-in). */
  screenshotDir?: string;
}

/** Hints gathered in the page about which source produced a DOM node. */
export interface SourceHints {
  framework?: "react" | "vue" | "angular" | "svelte";
  /** File reported by the framework's dev metadata (absolute, project-relative or URL path). */
  file?: string;
  line?: number;
  column?: number;
  /** How the file/line was obtained, e.g. "react:_debugSource". */
  via?: string;
  componentName?: string;
  tag?: string;
  id?: string;
  testId?: string;
  nameAttr?: string;
  ariaLabel?: string;
  classes?: string[];
  text?: string;
  /** Opening tag of the element, truncated. */
  openingTag?: string;
}

export interface AxeNodeResult {
  target: string[];
  html: string;
  failureSummary?: string;
  impact?: string | null;
  hints?: SourceHints;
}

export interface AxeRuleResult {
  id: string;
  impact?: string | null;
  tags: string[];
  description: string;
  help: string;
  helpUrl: string;
  nodes: AxeNodeResult[];
}

export interface WebScanPageResult {
  route: string;
  state?: string;
  url: string;
  violations: AxeRuleResult[];
  incomplete: AxeRuleResult[];
  /** Rule ids that ran and passed on this page. */
  passedRules: string[];
  /** Rule ids that did not apply to this page's content. */
  inapplicableRules: string[];
  screenshotPath?: string;
  error?: string;
}

export interface WebScanResult {
  engine: { name: "axe-core"; version: string; browser: string; browserVersion: string };
  startedAt: string;
  finishedAt: string;
  pages: WebScanPageResult[];
}
