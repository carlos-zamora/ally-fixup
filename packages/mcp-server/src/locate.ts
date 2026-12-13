/**
 * locate_source (§4.6): maps a runtime element (DOM node or UIA element) to
 * ranked source candidates, each with the evidence behind it. Strategies are
 * combined; the model confirms anything below the confidence threshold.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { listFiles } from "./git.js";
import type { Finding, SourceCandidate } from "./model.js";
import { PAGE_LEVEL_RULES } from "./rules.js";
import { escapeRegExp, redactSnippet, toPosix } from "./util/text.js";

/** A scanned value (text, id, label, class, name, title) quoted in evidence: length-limited and redacted. */
function q(value: string | undefined, max = 80): string {
  return redactSnippet(value, max) ?? "";
}

const WEB_EXT = /\.(html?|jsx|tsx|js|ts|mjs|vue|svelte|astro|cshtml|razor|hbs|handlebars|ejs|njk|liquid|php|erb|jinja2?|j2|twig|mustache|pug)$/i;
const WIN_EXT = /\.(xaml|cs|vb|rc|resx)$/i;
const MAX_FILE = 1024 * 1024;

export class FileIndex {
  private contents = new Map<string, string | null>();
  private tokenCache = new Map<string, string[]>();

  private constructor(
    readonly root: string,
    readonly files: string[],
  ) {}

  static async build(root: string): Promise<FileIndex> {
    let files: string[] = [];
    try {
      files = await listFiles(root);
    } catch {
      files = [];
    }
    files = files.filter((f) => (WEB_EXT.test(f) || WIN_EXT.test(f)) && !/(^|\/)(node_modules|dist|build|bin|obj|\.a11y-fixup)\//.test(f) && !/\.(min|test|spec|stories)\.[jt]sx?$/.test(f) && !/\.d\.ts$/.test(f));
    return new FileIndex(root, files);
  }

  async read(file: string): Promise<string | null> {
    if (this.contents.has(file)) return this.contents.get(file)!;
    let text: string | null = null;
    try {
      const buf = await readFile(path.join(this.root, file));
      text = buf.length > MAX_FILE ? null : buf.toString("utf8");
    } catch {
      text = null;
    }
    this.contents.set(file, text);
    return text;
  }

  /** Files whose content contains `literal` (memoised). */
  async filesContaining(literal: string, filter: RegExp): Promise<string[]> {
    const key = `${filter.source}\u0000${literal}`;
    const cached = this.tokenCache.get(key);
    if (cached) return cached;
    const out: string[] = [];
    for (const f of this.files) {
      if (!filter.test(f)) continue;
      const text = await this.read(f);
      if (text && text.includes(literal)) out.push(f);
    }
    this.tokenCache.set(key, out);
    return out;
  }
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

type Acc = Map<string, { conf: number; line?: number; lineConf: number; evidence: string[]; strategies: string[] }>;

function add(acc: Acc, file: string, conf: number, evidence: string, strategy: string, line?: number): void {
  const cur = acc.get(file) ?? { conf: 0, lineConf: 0, evidence: [], strategies: [] };
  cur.conf = Math.min(0.97, 1 - (1 - cur.conf) * (1 - conf));
  if (line !== undefined && conf >= cur.lineConf) {
    cur.line = line;
    cur.lineConf = conf;
  }
  if (!cur.evidence.includes(evidence)) cur.evidence.push(evidence);
  if (!cur.strategies.includes(strategy)) cur.strategies.push(strategy);
  acc.set(file, cur);
}

/** Resolves a path reported by framework dev metadata to a repo file. */
function resolveHintFile(index: FileIndex, hintFile: string): string | undefined {
  let f = toPosix(hintFile).replace(/^file:\/\//, "").replace(/\?.*$/, "");
  const rootPosix = toPosix(index.root).toLowerCase();
  if (f.toLowerCase().startsWith(rootPosix + "/")) f = f.slice(rootPosix.length + 1);
  else if (/^\/[A-Za-z]:\//.test(f) && f.slice(1).toLowerCase().startsWith(rootPosix + "/")) f = f.slice(rootPosix.length + 2);
  f = f.replace(/^\.?\//, "");
  if (index.files.includes(f)) return f;
  // Suffix match: dev servers report paths relative to their own root, worktrees have other roots.
  const parts = f.split("/");
  for (let take = Math.min(parts.length, 6); take >= 1; take--) {
    const suffix = "/" + parts.slice(-take).join("/");
    const matches = index.files.filter((x) => ("/" + x).endsWith(suffix));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return undefined; // shorter suffixes only match more files
  }
  return undefined;
}

/** Literal searches for attribute values in markup; returns [needle, regexForLine]. */
function attrPatterns(attr: string, value: string): RegExp {
  return new RegExp(`${attr}\\s*[=:]\\s*\\{?\\s*["'\`]${escapeRegExp(value)}["'\`]`);
}

async function grepToken(
  index: FileIndex,
  acc: Acc,
  literal: string,
  re: RegExp,
  baseConf: number,
  label: string,
  strategy: string,
  filter: RegExp,
  within?: string[],
): Promise<void> {
  if (!literal || literal.length < 2) return;
  const files = within ? within : await index.filesContaining(literal, filter);
  const hits: { file: string; line: number }[] = [];
  for (const f of files) {
    const text = await index.read(f);
    if (!text) continue;
    const m = re.exec(text);
    if (m) hits.push({ file: f, line: lineOf(text, m.index) });
  }
  if (!hits.length || hits.length > 8) return;
  const conf = baseConf / hits.length;
  for (const h of hits) add(acc, h.file, conf, `${label} found at ${h.file}:${h.line}${hits.length > 1 ? ` (1 of ${hits.length} files)` : ""}`, strategy, h.line);
}

const UTILITY_CLASS = /^(m|p|w|h|min|max|text|bg|flex|grid|gap|items|justify|rounded|border|font|leading|tracking|shadow|space|col|row|order|z|top|left|right|bottom|inset|overflow|opacity|cursor|sr|d|ms|me|mx|my|px|py|pt|pb|pl|pr|mt|mb|ml|mr)(-|$)|:|\[|^(container|row|col|active|show|hidden|block|inline|relative|absolute|fixed|sticky|btn|button|icon|card|wrapper|content|title|header|footer|item|link|nav|main|small|large|primary|secondary|disabled)$/;

function routeFiles(index: FileIndex, route: string | undefined, appDir: string): string[] {
  if (route === undefined) return [];
  const clean = route.split(/[?#]/)[0]!.replace(/^\//, "");
  const prefix = appDir ? appDir.replace(/\/$/, "") + "/" : "";
  const cands = clean === "" || clean.endsWith("/")
    ? [`${clean}index.html`, `${clean}index.htm`]
    : [clean, `${clean}.html`, `${clean}/index.html`];
  return cands.map((c) => prefix + c).filter((c) => index.files.includes(c));
}

const LAYOUT_FILES = ["index.html", "public/index.html", "src/index.html", "src/app.html", "app/layout.tsx", "app/layout.jsx", "src/app/layout.tsx", "pages/_document.tsx", "pages/_document.jsx", "src/pages/_document.tsx", "app.vue", "src/App.vue", "Pages/Shared/_Layout.cshtml", "Views/Shared/_Layout.cshtml", "Components/App.razor", "wwwroot/index.html"];

async function locateWeb(f: Finding, index: FileIndex, appDir: string, acc: Acc): Promise<void> {
  const h = (f.hints ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof h[k] === "string" && (h[k] as string).trim() ? (h[k] as string).trim() : undefined);
  const prefix = appDir ? appDir.replace(/\/$/, "") + "/" : "";

  // 1. Framework dev metadata.
  const hintFile = str("file");
  let frameworkFile: string | undefined;
  if (hintFile) {
    frameworkFile = resolveHintFile(index, hintFile);
    if (frameworkFile) {
      // `via` names the strategy and is returned as one; the page could spoof it, so keep only our own format.
      const via = /^[a-z0-9]+:[\w$]+$/i.test(str("via") ?? "") ? str("via")! : "framework";
      const line = typeof h.line === "number" ? h.line : undefined;
      const conf = via === "react:_debugSource" || via === "svelte:__svelte_meta" ? 0.9 : via === "react:_debugStack" ? 0.75 : 0.7;
      add(acc, frameworkFile, conf, `${via} → ${frameworkFile}${line ? ":" + line : ""}${str("componentName") ? ` (component ${q(str("componentName"))})` : ""}`, via, line);
    }
  }
  // 2. Angular: component class → template.
  const comp = str("componentName");
  if (!frameworkFile && h.framework === "angular" && comp) {
    const files = await index.filesContaining(`class ${comp}`, /\.ts$/);
    for (const tsFile of files.slice(0, 3)) {
      const text = (await index.read(tsFile)) ?? "";
      const tpl = text.match(/templateUrl\s*:\s*["'`]([^"'`]+)["'`]/)?.[1];
      if (tpl) {
        const tplFile = toPosix(path.posix.normalize(path.posix.join(path.posix.dirname(tsFile), tpl)));
        if (index.files.includes(tplFile)) {
          add(acc, tplFile, 0.7, `Angular component ${q(comp)} → templateUrl ${tplFile}`, "angular:getOwningComponent");
          frameworkFile = tplFile;
          continue;
        }
      }
      add(acc, tsFile, 0.6, `Angular component ${q(comp)} defined in ${tsFile} (inline template)`, "angular:getOwningComponent");
      frameworkFile = tsFile;
    }
  }

  // 3. Page-level rules live in the page or layout file.
  if (PAGE_LEVEL_RULES.has(f.ruleId)) {
    const pageFiles = routeFiles(index, f.location.route, appDir);
    const layouts = LAYOUT_FILES.map((l) => prefix + l).filter((l) => index.files.includes(l));
    const files = pageFiles.length ? pageFiles : layouts;
    for (const file of files.slice(0, 2)) {
      const text = (await index.read(file)) ?? "";
      // Only pin a line where the edit really happens; structural rules (landmarks,
      // headings) touch the page body in ways we cannot predict.
      const tag = f.ruleId.startsWith("html-") ? /<html\b/i : f.ruleId === "document-title" ? /<title\b|<head\b/i : f.ruleId.startsWith("meta-") ? /<meta\b[^>]*viewport|<head\b/i : undefined;
      const m = tag?.exec(text);
      add(acc, file, pageFiles.length ? 0.8 : 0.6, `Page-level rule ${f.ruleId}: ${pageFiles.length ? "route file" : "app layout"} ${file}`, "page-level", m ? lineOf(text, m.index) : undefined);
    }
    return;
  }

  const within = frameworkFile ? [frameworkFile] : undefined;
  const scale = frameworkFile ? 0.5 : 1; // inside a known file, tokens only pin the line

  // 4. Exact opening tag (plain HTML / server templates often match verbatim).
  const opening = str("openingTag");
  if (opening && opening.length >= 12 && !/\bclass="[^"]*\b(css|sc|jsx)-/.test(opening)) {
    const files = within ?? (await index.filesContaining(opening, WEB_EXT));
    if (files.length && files.length <= 5) {
      for (const file of files) {
        const text = (await index.read(file)) ?? "";
        const i = text.indexOf(opening);
        if (i >= 0) add(acc, file, (0.85 * scale) / files.length, `Opening tag found verbatim at ${file}:${lineOf(text, i)}`, "grep:opening-tag", lineOf(text, i));
      }
    }
  }

  // 5. Unique attributes, then text, then distinctive classes.
  const id = str("id");
  if (id) await grepToken(index, acc, id, attrPatterns("\\bid", id), 0.7 * scale, `id="${q(id)}"`, "grep:id", WEB_EXT, within);
  const testId = str("testId");
  if (testId) await grepToken(index, acc, testId, attrPatterns("data-test(?:id|-id)?", testId), 0.75 * scale, `data-testid="${q(testId)}"`, "grep:data-testid", WEB_EXT, within);
  const nameAttr = str("nameAttr");
  if (nameAttr) await grepToken(index, acc, nameAttr, attrPatterns("\\bname", nameAttr), 0.6 * scale, `name="${q(nameAttr)}"`, "grep:name", WEB_EXT, within);
  const aria = str("ariaLabel");
  if (aria) await grepToken(index, acc, aria, attrPatterns("aria-label", aria), 0.6 * scale, `aria-label="${q(aria)}"`, "grep:aria-label", WEB_EXT, within);
  const text = str("text");
  if (text && text.length >= 3 && !/^[\d\s.,:%$€£-]+$/.test(text)) {
    const needle = text.slice(0, 40);
    await grepToken(index, acc, needle, new RegExp(escapeRegExp(needle)), 0.5 * scale, `Text "${q(needle)}"`, "grep:text", WEB_EXT, within);
  }
  const classes = Array.isArray(h.classes) ? (h.classes as string[]).filter((c) => c.length >= 4 && !UTILITY_CLASS.test(c)) : [];
  for (const c of classes.slice(0, 3)) {
    await grepToken(index, acc, c, new RegExp(`(class(Name)?\\s*=\\s*\\{?\\s*["'\`][^"'\`]*\\b${escapeRegExp(c)}\\b|\\.${escapeRegExp(c)}\\b)`), 0.35 * scale, `class "${q(c)}"`, "grep:class", WEB_EXT, within);
  }

  // 6. For plain HTML routes, the route's own file is a strong prior.
  for (const file of routeFiles(index, f.location.route, appDir)) {
    if (acc.has(file)) add(acc, file, 0.3, `Route ${f.location.route} is served from ${file}`, "route-file");
  }
}

const UIA_TO_XAML: Record<string, string[]> = {
  Button: ["Button", "RepeatButton", "ToggleButton", "AppBarButton", "HyperlinkButton"],
  Edit: ["TextBox", "PasswordBox", "RichTextBox", "NumberBox", "AutoSuggestBox", "RichEditBox"],
  Image: ["Image", "PersonPicture", "FontIcon", "SymbolIcon", "BitmapIcon"],
  CheckBox: ["CheckBox", "ToggleSwitch"],
  ComboBox: ["ComboBox"],
  List: ["ListBox", "ListView", "GridView"],
  Hyperlink: ["Hyperlink", "HyperlinkButton"],
  Slider: ["Slider"],
  Tab: ["TabControl", "TabView", "NavigationView"],
  TabItem: ["TabItem", "TabViewItem"],
  Tree: ["TreeView"],
  ProgressBar: ["ProgressBar", "ProgressRing"],
  RadioButton: ["RadioButton"],
  Menu: ["Menu", "MenuBar"],
  MenuItem: ["MenuItem", "MenuFlyoutItem", "MenuBarItem"],
  DataGrid: ["DataGrid"],
  Text: ["TextBlock", "Label"],
};

const UIA_TO_WINFORMS: Record<string, string[]> = {
  Button: ["Button"],
  Edit: ["TextBox", "RichTextBox", "MaskedTextBox", "NumericUpDown"],
  Image: ["PictureBox"],
  CheckBox: ["CheckBox"],
  ComboBox: ["ComboBox"],
  List: ["ListBox", "ListView", "CheckedListBox"],
  Hyperlink: ["LinkLabel"],
  Slider: ["TrackBar"],
  Tab: ["TabControl"],
  TabItem: ["TabPage"],
  Tree: ["TreeView"],
  ProgressBar: ["ProgressBar"],
  RadioButton: ["RadioButton"],
  DataGrid: ["DataGridView"],
  Text: ["Label"],
};

async function locateWindows(f: Finding, index: FileIndex, acc: Acc): Promise<void> {
  const h = (f.hints ?? {}) as Record<string, unknown>;
  const autoId = (f.location.automationId ?? "").trim();
  const name = (typeof h.name === "string" ? h.name : f.location.name ?? "").trim();
  const controlType = f.location.controlType ?? "";
  const XAML = /\.xaml$/i;
  const DESIGNER = /\.Designer\.(cs|vb)$/i;
  const CS = /\.(cs|vb)$/i;

  if (autoId && !/^\d+$/.test(autoId)) {
    const e = escapeRegExp(autoId);
    await grepToken(index, acc, autoId, new RegExp(`(x:Name|\\bName|AutomationProperties\\.AutomationId)\\s*=\\s*"${e}"`), 0.85, `AutomationId "${q(autoId)}" ↔ x:Name / AutomationProperties.AutomationId`, "xaml:x:Name", XAML);
    await grepToken(index, acc, autoId, new RegExp(`(this\\.${e}\\s*=\\s*new\\b|\\.Name\\s*=\\s*"${e}")`), 0.85, `AutomationId "${q(autoId)}" ↔ WinForms control Name`, "winforms:Designer", DESIGNER);
    if (!acc.size) await grepToken(index, acc, autoId, new RegExp(`AutomationId\\s*[=,(]\\s*"${e}"|"${e}"`), 0.5, `AutomationId "${q(autoId)}" in code`, "grep:automationId", CS);
  } else if (/^\d+$/.test(autoId)) {
    // Win32: AutomationId is the control ID; look it up in resource scripts.
    await grepToken(index, acc, autoId, new RegExp(`\\b${autoId}\\b`), 0.3, `Control ID ${autoId} in resource script`, "win32:rc", /\.(rc|h)$/i);
  }

  if (name) {
    const e = escapeRegExp(name);
    await grepToken(index, acc, name, new RegExp(`(Content|Text|Header|Title|AutomationProperties\\.Name|ToolTip(Service\\.ToolTip)?|PlaceholderText|Label)\\s*=\\s*"${e}"`), 0.55, `Name "${q(name)}" ↔ Content/Text/Header`, "xaml:content", XAML);
    await grepToken(index, acc, name, new RegExp(`\\.(Text|AccessibleName)\\s*=\\s*"${e}"`), 0.55, `Name "${q(name)}" ↔ WinForms Text`, "winforms:text", DESIGNER);
    await grepToken(index, acc, name, new RegExp(`"${e}"`), 0.3, `Name "${q(name)}" in resource script`, "win32:rc", /\.rc$/i);
  }

  // No usable identity: find the window's view and unnamed elements of the same control type.
  if (!acc.size && controlType) {
    const title = typeof h.windowTitle === "string" ? h.windowTitle : f.location.window;
    let views: string[] = [];
    if (title) views = await index.filesContaining(`Title="${title}"`, XAML);
    if (!views.length) views = index.files.filter((x) => XAML.test(x) && /Window|Page|View|Dialog/i.test(path.posix.basename(x)));
    const tags = UIA_TO_XAML[controlType] ?? [controlType];
    for (const view of views.slice(0, 5)) {
      const text = (await index.read(view)) ?? "";
      const re = new RegExp(`<(?:\\w+:)?(${tags.join("|")})\\b([^>]*)>`, "g");
      const unnamed: number[] = [];
      for (const m of text.matchAll(re)) {
        const attrs = m[2] ?? "";
        if (!/(AutomationProperties\.Name|Content|Text|Header|x:Name|AutomationProperties\.LabeledBy)\s*=/.test(attrs)) unnamed.push(lineOf(text, m.index ?? 0));
      }
      if (unnamed.length === 1) add(acc, view, 0.6, `Only unnamed <${tags[0]}> in ${view}:${unnamed[0]} (window "${title ? q(title, 120) : "?"}")`, "xaml:control-type", unnamed[0]);
      else if (unnamed.length > 1) add(acc, view, 0.35, `${unnamed.length} unnamed <${tags[0]}> elements in ${view} (lines ${unnamed.slice(0, 6).join(", ")})`, "xaml:control-type", unnamed[0]);
    }
    if (!acc.size) {
      const wfTypes = UIA_TO_WINFORMS[controlType] ?? [];
      for (const d of index.files.filter((x) => DESIGNER.test(x)).slice(0, 20)) {
        const text = (await index.read(d)) ?? "";
        const hits = [...text.matchAll(new RegExp(`new\\s+(?:System\\.Windows\\.Forms\\.)?(${wfTypes.join("|") || "_none_"})\\(\\)`, "g"))];
        if (hits.length) add(acc, d, 0.3 / Math.max(1, hits.length), `${hits.length} ${controlType} control(s) created in ${d}`, "winforms:control-type", lineOf(text, hits[0]!.index ?? 0));
      }
    }
  }
}

export async function locateFinding(f: Finding, index: FileIndex, appDir = ""): Promise<SourceCandidate[]> {
  if (f.tool === "eslint") return f.sourceCandidates;
  const acc: Acc = new Map();
  if (f.tool === "axe-windows") await locateWindows(f, index, acc);
  else await locateWeb(f, index, appDir, acc);
  const out: SourceCandidate[] = [...acc.entries()].map(([file, v]) => ({
    file,
    line: v.line,
    confidence: Math.round(v.conf * 100) / 100,
    evidence: v.evidence.join("; "),
    strategy: v.strategies.join("+"),
  }));
  // Keep confirmed / static candidates from earlier passes.
  for (const c of f.sourceCandidates) {
    if (c.strategy === "confirmed" || c.strategy === "static:eslint") {
      const i = out.findIndex((o) => o.file === c.file);
      if (i >= 0) out.splice(i, 1);
      out.push(c);
    }
  }
  out.sort((a, b) => b.confidence - a.confidence || a.file.localeCompare(b.file));
  return out.slice(0, 5);
}

/** Source unit used for grouping: component.html + component.ts → one key; Foo.xaml + Foo.xaml.cs → one key. */
export function componentOf(file: string): string {
  return file
    .replace(/\.xaml\.(cs|vb)$/i, ".xaml")
    .replace(/\.Designer\.(cs|vb)$/i, ".$1")
    .replace(/\.component\.(html|ts|css|scss|less)$/i, ".component")
    .replace(/\.module\.(css|scss|less)$/i, "")
    .replace(/\.(styles?|css)\.(t|j)sx?$/i, "")
    .replace(/\.(tsx|jsx|ts|js|css|scss|less)$/i, "");
}

export function exists(root: string, file: string): boolean {
  return existsSync(path.join(root, file));
}
