/**
 * detect_project: works out the stack, how to start it, likely routes or
 * windows, existing a11y linters and the project's own checks, so the
 * orchestrator only has to ask for what it cannot infer.
 */
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export type Stack =
  | "vite-react"
  | "vite-vue"
  | "vite-svelte"
  | "sveltekit"
  | "next"
  | "nuxt"
  | "cra"
  | "angular"
  | "vue-cli"
  | "astro"
  | "react"
  | "vue"
  | "static-html"
  | "node-web"
  | "blazor"
  | "razor"
  | "wpf"
  | "winforms"
  | "winui"
  | "win32"
  | "unknown";

export interface ProjectApp {
  /** Directory relative to the repository root ("" for the root). */
  dir: string;
  platform: "web" | "windows";
  stack: Stack;
  /** Web: command to start a dev server. */
  startCommand?: string;
  /** Web: URL the dev server usually listens on. */
  defaultUrl?: string;
  /** Web without a dev server: directory to serve with the built-in static server. */
  staticDir?: string;
  routes: string[];
  /** Windows: project file and expected build output. */
  project?: string;
  exe?: string;
  windows: string[];
  linters: string[];
  checks: Record<string, string>;
  notes: string[];
}

export interface ProjectInfo {
  root: string;
  apps: ProjectApp[];
  /** True when several apps were found: the orchestrator must ask which one to scan. */
  ambiguous: boolean;
}

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", "bin", "obj", "out", ".next", ".nuxt", ".svelte-kit", "coverage", ".a11y-fixup", ".vs", "packages_cache"]);

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function walk(dir: string, maxDepth: number, filter: (rel: string) => boolean, base = dir, depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > maxDepth || out.length > 5000) return out;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    const rel = path.relative(base, abs).split(path.sep).join("/");
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith(".")) await walk(abs, maxDepth, filter, base, depth + 1, out);
    } else if (filter(rel)) out.push(rel);
  }
  return out;
}

const A11Y_LINTERS = ["eslint-plugin-jsx-a11y", "eslint-plugin-vuejs-accessibility", "@angular-eslint/eslint-plugin-template", "eslint-plugin-svelte", "eslint-plugin-lit-a11y"];

function pickStartScript(scripts: Record<string, string>): string | undefined {
  for (const name of ["dev", "start", "serve", "develop"]) {
    if (scripts[name]) return `npm run ${name}`;
  }
  return undefined;
}

function webStack(deps: Record<string, string>, scripts: Record<string, string>): { stack: Stack; url?: string } {
  const has = (d: string) => d in deps;
  const dev = scripts.dev ?? scripts.start ?? "";
  if (has("next")) return { stack: "next", url: "http://localhost:3000" };
  if (has("nuxt")) return { stack: "nuxt", url: "http://localhost:3000" };
  if (has("@sveltejs/kit")) return { stack: "sveltekit", url: "http://localhost:5173" };
  if (has("@angular/core")) return { stack: "angular", url: "http://localhost:4200" };
  if (has("astro")) return { stack: "astro", url: "http://localhost:4321" };
  if (has("react-scripts")) return { stack: "cra", url: "http://localhost:3000" };
  if (has("@vue/cli-service")) return { stack: "vue-cli", url: "http://localhost:8080" };
  if (has("vite") || /vite/.test(dev)) {
    if (has("react") || has("react-dom")) return { stack: "vite-react", url: "http://localhost:5173" };
    if (has("vue")) return { stack: "vite-vue", url: "http://localhost:5173" };
    if (has("svelte")) return { stack: "vite-svelte", url: "http://localhost:5173" };
    return { stack: "node-web", url: "http://localhost:5173" };
  }
  if (has("react")) return { stack: "react", url: "http://localhost:3000" };
  if (has("vue")) return { stack: "vue", url: "http://localhost:8080" };
  return { stack: "node-web", url: "http://localhost:3000" };
}

function npmChecks(scripts: Record<string, string>): Record<string, string> {
  const checks: Record<string, string> = {};
  if (scripts.build) checks.build = "npm run build";
  if (scripts.lint) checks.lint = "npm run lint";
  if (scripts.typecheck) checks.typecheck = "npm run typecheck";
  else if (scripts["type-check"]) checks.typecheck = "npm run type-check";
  if (scripts.test && !/no test specified/.test(scripts.test)) {
    // Avoid watch mode in CI-like runs.
    checks.test = /vitest(?!\s+run)/.test(scripts.test) ? "npx vitest run" : /jest/.test(scripts.test) ? "npm test -- --watchAll=false" : "npm test";
  }
  return checks;
}

/** Extracts route paths from router configs and file-based routing folders. */
async function findRoutes(appDir: string, stack: Stack): Promise<string[]> {
  const routes = new Set<string>(["/"]);
  const add = (r: string) => {
    if (!r || r.includes("*")) return;
    routes.add(r.startsWith("/") ? r : "/" + r);
  };

  const fileRouted = async (dir: string, pattern: RegExp, toRoute: (rel: string) => string | undefined) => {
    const abs = path.join(appDir, dir);
    if (!existsSync(abs)) return;
    for (const rel of await walk(abs, 6, (r) => pattern.test(r))) {
      const r = toRoute(rel);
      if (r !== undefined) add(r);
    }
  };

  if (stack === "next") {
    await fileRouted("app", /(^|\/)page\.(t|j)sx?$/, (rel) => "/" + rel.replace(/(^|\/)page\.(t|j)sx?$/, "").replace(/\([^)]*\)\/?/g, "").replace(/\/$/, ""));
    await fileRouted("src/app", /(^|\/)page\.(t|j)sx?$/, (rel) => "/" + rel.replace(/(^|\/)page\.(t|j)sx?$/, "").replace(/\([^)]*\)\/?/g, "").replace(/\/$/, ""));
    for (const dir of ["pages", "src/pages"]) {
      await fileRouted(dir, /\.(t|j)sx?$/, (rel) => (rel.startsWith("api/") || rel.startsWith("_") ? undefined : "/" + rel.replace(/\.(t|j)sx?$/, "").replace(/(^|\/)index$/, "")));
    }
  } else if (stack === "sveltekit") {
    await fileRouted("src/routes", /(^|\/)\+page\.svelte$/, (rel) => "/" + rel.replace(/(^|\/)\+page\.svelte$/, "").replace(/\([^)]*\)\/?/g, ""));
  } else if (stack === "nuxt" || stack === "astro") {
    await fileRouted(stack === "nuxt" ? "pages" : "src/pages", /\.(vue|astro|md)$/, (rel) => "/" + rel.replace(/\.(vue|astro|md)$/, "").replace(/(^|\/)index$/, ""));
  } else if (stack === "static-html") {
    for (const rel of await walk(appDir, 4, (r) => /\.html?$/.test(r))) add("/" + rel.replace(/(^|\/)index\.html?$/, "$1"));
  }

  // Router configs: React Router (<Route path="..."> / { path: "..." }), Vue Router, Angular.
  const sources = await walk(path.join(appDir, existsSync(path.join(appDir, "src")) ? "src" : ""), 6, (r) => /\.(t|j)sx?$|\.vue$/.test(r) && !/\.(test|spec)\./.test(r));
  for (const rel of sources.slice(0, 1500)) {
    let text: string;
    try {
      text = await readFile(path.join(appDir, existsSync(path.join(appDir, "src")) ? "src" : "", rel), "utf8");
    } catch {
      continue;
    }
    if (!/Route|router|Routes|path\s*:/.test(text)) continue;
    for (const m of text.matchAll(/<Route\b[^>]*\bpath\s*=\s*["'{`]+([^"'`}]+)["'`}]+/g)) add(m[1]!);
    if (/createBrowserRouter|createRouter|RouterModule|Routes\s*=|routes\s*[:=]/.test(text)) {
      for (const m of text.matchAll(/\bpath\s*:\s*["'`]([^"'`]*)["'`]/g)) add(m[1]!);
    }
  }
  return [...routes].map((r) => r.replace(/\/+/g, "/")).sort();
}

async function detectNodeApp(root: string, dir: string, pkg: Record<string, unknown>): Promise<ProjectApp> {
  const appDir = path.join(root, dir);
  const deps = { ...(pkg.dependencies as Record<string, string>), ...(pkg.devDependencies as Record<string, string>) };
  const scripts = (pkg.scripts as Record<string, string>) ?? {};
  const { stack, url } = webStack(deps, scripts);
  const app: ProjectApp = {
    dir,
    platform: "web",
    stack,
    startCommand: pickStartScript(scripts),
    defaultUrl: url,
    routes: [],
    windows: [],
    linters: A11Y_LINTERS.filter((l) => l in deps),
    checks: npmChecks(scripts),
    notes: [],
  };
  if (!app.startCommand) app.notes.push("No dev/start script found; provide a URL or a start command.");
  if (stack === "next" || stack === "nuxt") app.notes.push("Source hints work best in dev mode (`next dev`), not a production build.");
  app.routes = await findRoutes(appDir, stack);
  return app;
}

async function detectDotnetApp(root: string, rel: string): Promise<ProjectApp | undefined> {
  const text = await readFile(path.join(root, rel), "utf8");
  const dir = path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel);
  const appDir = path.join(root, dir);
  const prop = (name: string) => text.match(new RegExp(`<${name}>([^<]+)</${name}>`))?.[1]?.trim();
  const isWpf = /<UseWPF>\s*true/i.test(text);
  const isWinForms = /<UseWindowsForms>\s*true/i.test(text);
  const isWinUI = /Microsoft\.WindowsAppSDK/i.test(text) || /<UseWinUI>\s*true/i.test(text);
  const isWeb = /Sdk="Microsoft\.NET\.Sdk\.(Web|BlazorWebAssembly|Razor)"/i.test(text);
  const outputType = prop("OutputType");
  const tfm = prop("TargetFramework") ?? prop("TargetFrameworks")?.split(";")[0];
  const name = prop("AssemblyName") ?? path.posix.basename(rel).replace(/\.csproj$|\.vbproj$/, "");
  const checks = { build: `dotnet build "${path.posix.basename(rel)}"` } as Record<string, string>;

  if (isWeb) {
    const razor = await walk(appDir, 5, (r) => /\.razor$/.test(r));
    return {
      dir,
      platform: "web",
      stack: razor.length ? "blazor" : "razor",
      startCommand: `dotnet run --project "${path.posix.basename(rel)}"`,
      defaultUrl: "http://localhost:5000",
      routes: ["/"],
      windows: [],
      linters: [],
      checks,
      notes: ["Check launchSettings.json for the actual URL."],
    };
  }
  if (!isWpf && !isWinForms && !isWinUI && !/WinExe/i.test(outputType ?? "")) return undefined;

  const stack: Stack = isWinUI ? "winui" : isWpf ? "wpf" : isWinForms ? "winforms" : "win32";
  const windows: string[] = [];
  for (const x of await walk(appDir, 5, (r) => /\.xaml$/.test(r))) {
    const xaml = await readFile(path.join(appDir, x), "utf8").catch(() => "");
    if (/^\s*<(Window|controls:Window|ui:FluentWindow)\b/m.test(xaml.replace(/<\?xml[^>]*>/, ""))) {
      const title = xaml.match(/\bTitle\s*=\s*"([^"]+)"/)?.[1];
      windows.push(title ? `${title} (${x})` : x);
    }
  }
  if (isWinForms) {
    for (const f of await walk(appDir, 5, (r) => /\.Designer\.cs$/.test(r) && !/Resources|Settings/.test(r))) windows.push(f.replace(/\.Designer\.cs$/, ""));
  }
  const tests = await walk(root, 4, (r) => /Tests?\.csproj$/.test(r));
  if (tests.length) checks.test = `dotnet test "${tests[0]}"`;
  return {
    dir,
    platform: "windows",
    stack,
    routes: [],
    project: rel,
    exe: tfm ? path.posix.join(dir, "bin", "Debug", tfm, `${name}.exe`) : undefined,
    windows,
    linters: [],
    checks,
    notes: isWinUI
      ? ["Packaged WinUI apps launch by AUMID; the winappcli companion skill can help (see §5.7)."]
      : [],
  };
}

export async function detectProject(root: string): Promise<ProjectInfo> {
  const apps: ProjectApp[] = [];

  // Node / web apps: package.json files (root first), skipping workspace roots without an app.
  const pkgFiles = await walk(root, 3, (r) => /(^|\/)package\.json$/.test(r));
  pkgFiles.sort((a, b) => a.split("/").length - b.split("/").length);
  for (const rel of pkgFiles) {
    const pkg = await readJson(path.join(root, rel));
    if (!pkg) continue;
    const deps = { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) };
    const scripts = (pkg.scripts as Record<string, string>) ?? {};
    const looksLikeApp = Object.keys(deps).some((d) => /^(react|vue|svelte|@angular\/core|next|nuxt|vite|astro|@sveltejs\/kit|react-scripts|express|lit)$/.test(d));
    if (!looksLikeApp || (!scripts.dev && !scripts.start && !scripts.serve)) continue;
    const dir = path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel);
    apps.push(await detectNodeApp(root, dir, pkg));
  }

  // .NET apps.
  for (const rel of await walk(root, 4, (r) => /\.(cs|vb)proj$/.test(r))) {
    if (/Tests?\.(cs|vb)proj$/.test(rel)) continue;
    const app = await detectDotnetApp(root, rel).catch(() => undefined);
    if (app) apps.push(app);
  }

  // Win32 resource scripts without a .NET project.
  if (!apps.some((a) => a.platform === "windows")) {
    const rc = await walk(root, 4, (r) => /\.rc$/.test(r));
    const vcx = await walk(root, 4, (r) => /\.vcxproj$/.test(r));
    if (vcx.length) {
      apps.push({
        dir: path.posix.dirname(vcx[0]!) === "." ? "" : path.posix.dirname(vcx[0]!),
        platform: "windows",
        stack: "win32",
        routes: [],
        project: vcx[0],
        windows: rc,
        linters: [],
        checks: {},
        notes: ["Win32 source mapping relies on .rc resource files and is low confidence."],
      });
    }
  }

  // Plain static site: HTML files and no app found.
  if (!apps.length) {
    const html = await walk(root, 4, (r) => /\.html?$/.test(r));
    if (html.length) {
      const indexDir = html.find((h) => /(^|\/)index\.html?$/.test(h));
      const staticDir = indexDir ? path.posix.dirname(indexDir).replace(/^\.$/, "") : "";
      apps.push({
        dir: staticDir,
        platform: "web",
        stack: "static-html",
        staticDir,
        routes: await findRoutes(path.join(root, staticDir), "static-html"),
        windows: [],
        linters: [],
        checks: {},
        notes: ["Served with the built-in static server (launch_target with staticDir)."],
      });
    }
  }

  return { root, apps, ambiguous: apps.length > 1 };
}
