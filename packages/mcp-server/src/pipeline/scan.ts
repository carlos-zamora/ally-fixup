/** scan_web, scan_windows, scan_static: run the engines and store raw output. */
import { existsSync } from "node:fs";
import path from "node:path";
import { scanWeb, tagsFor, type WebScanResult, type WebStep } from "@a11y-fixup/engine-web";
import { artifactPath, runDir, updateRun, writeArtifact, type RunState, type ScanRecord } from "../runStore.js";
import { getSidecar, type WinScanResult, type WinStep } from "../sidecar.js";
import { canonicalPath, getTarget, registerWindowsTarget, relativeInside, type WebTarget } from "../targets.js";
import { run as runProc } from "../util/proc.js";
import { redactSnippet, toPosix, untrusted } from "../util/text.js";
import { ensureRun, type RunRef } from "./context.js";
import type { StaticScanRaw } from "../normalize.js";

export interface WebStateInput {
  route: string;
  name: string;
  steps: WebStep[];
}

export interface ScanWebInput extends RunRef {
  targetId?: string;
  baseUrl?: string;
  routes: string[];
  states?: WebStateInput[];
  ruleset?: { wcagLevel?: "A" | "AA" | "AAA"; includeBestPractices?: boolean; tags?: string[] };
  storageStatePath?: string;
  loginSteps?: WebStep[];
  loginUrl?: string;
  skipped?: { item: string; reason: string }[];
}

/** Text from the scanned app (error messages can quote the page or window): length-limited, secrets redacted, marked as data. */
function scanned(text: string | undefined, max?: number) {
  return untrusted(redactSnippet(text, max));
}

function countNodes(raw: WebScanResult): number {
  return raw.pages.reduce((n, p) => n + p.violations.reduce((m, v) => m + v.nodes.length, 0), 0);
}

export async function scanWebTool(input: ScanWebInput) {
  const { run, created, warnings } = await ensureRun(input);
  let baseUrl = input.baseUrl;
  let target: WebTarget | undefined;
  if (input.targetId) {
    const t = getTarget(input.targetId);
    if (t.kind !== "web") throw new Error(`${input.targetId} is not a web target`);
    target = t;
    baseUrl = t.url;
  }
  if (!baseUrl) throw new Error("scan_web needs targetId (from launch_target) or baseUrl");

  const tags = input.ruleset?.tags ?? tagsFor(input.ruleset?.wcagLevel ?? run.config.scan.wcagLevel, input.ruleset?.includeBestPractices ?? run.config.scan.includeBestPractices);
  const targets = [
    ...input.routes.map((route) => ({ route })),
    ...(input.states ?? []).map((s) => ({ route: s.route, state: s.name, steps: s.steps })),
  ];
  const raw = await scanWeb({
    baseUrl,
    targets,
    tags,
    browser: run.config.scan.browser,
    storageStatePath: input.storageStatePath,
    loginSteps: input.loginSteps,
    loginUrl: input.loginUrl,
    screenshotDir: run.config.scan.screenshots ? path.join(runDir(run.root, run.id), "artifacts", "screenshots") : undefined,
  });

  const n = run.scans.filter((s) => s.kind === "web").length + 1;
  const ref = await writeArtifact(run.root, run.id, `axe-web-${n}.json`, JSON.stringify(raw, null, 2));
  await updateRun(run.root, run.id, (r) => {
    r.scans.push({ ref, kind: "web", at: raw.finishedAt, engine: { name: "axe-core", version: raw.engine.version }, normalized: false, purpose: "initial" } satisfies ScanRecord);
    r.plan.routes = [...new Set([...r.plan.routes, ...input.routes])];
    for (const s of input.states ?? []) {
      if (!r.plan.webStates.some((x) => x.route === s.route && x.name === s.name)) r.plan.webStates.push(s);
    }
    for (const s of input.skipped ?? []) if (!r.plan.skipped.some((x) => x.item === s.item)) r.plan.skipped.push(s);
    r.targets.web = {
      ...r.targets.web,
      baseUrl,
      startCommand: target?.command ?? r.targets.web?.startCommand,
      staticDir: target?.staticDir ? toPosix(path.relative(canonicalPath(r.root), target.staticDir)) : r.targets.web?.staticDir,
      appDir: target?.cwd ? toPosix(path.relative(canonicalPath(r.root), target.cwd)) : (r.targets.web?.appDir ?? r.appDir),
      storageStatePath: input.storageStatePath,
    };
  });
  return {
    runId: run.id,
    createdRun: created,
    warnings,
    storeRef: ref,
    engine: raw.engine,
    targetsScanned: raw.pages.filter((p) => !p.error).length,
    targetsFailed: raw.pages.filter((p) => p.error).map((p) => ({ route: p.route, state: p.state, error: scanned(p.error) })),
    violationNodes: countNodes(raw),
    next: "normalize_findings",
  };
}

export interface WindowsStateInput {
  name: string;
  window?: string;
  steps: WinStep[];
}

export interface ScanWindowsInput extends RunRef {
  targetId?: string;
  processId?: number;
  windowTitle?: string;
  states?: WindowsStateInput[];
  project?: string;
  skipped?: { item: string; reason: string }[];
}

export async function scanWindowsTool(input: ScanWindowsInput) {
  const { run, created, warnings } = await ensureRun(input);
  let processId = input.processId;
  let exe: string | undefined;
  if (input.targetId) {
    const t = getTarget(input.targetId);
    if (t.kind !== "windows") throw new Error(`${input.targetId} is not a Windows target`);
    processId = t.processId;
    exe = t.exe;
  }
  if (!processId) throw new Error("scan_windows needs targetId (from launch_target) or processId");
  const sidecar = getSidecar(run.config.windowsSidecarPath);
  const outDir = path.join(runDir(run.root, run.id), "artifacts");

  const results: { state?: string; ref: string; raw: WinScanResult }[] = [];
  const passes: (WindowsStateInput | undefined)[] = [undefined, ...(input.states ?? [])];
  const n0 = run.scans.filter((s) => s.kind === "windows").length;
  for (const [i, st] of passes.entries()) {
    const raw = await sidecar.call<WinScanResult>("scan", {
      processId,
      windowTitle: st?.window ?? input.windowTitle,
      steps: st?.steps ?? [],
      state: st?.name,
      outputDir: outDir,
      scanId: `${run.id}-${st?.name ?? "default"}`.replace(/[^\w.-]+/g, "_"),
    });
    const ref = await writeArtifact(run.root, run.id, `axe-windows-${n0 + i + 1}.json`, JSON.stringify(raw, null, 2));
    results.push({ state: st?.name, ref, raw });
  }

  await updateRun(run.root, run.id, (r: RunState) => {
    for (const res of results) {
      r.scans.push({ ref: res.ref, kind: "windows", at: new Date().toISOString(), engine: res.raw.engine, normalized: false, purpose: "initial" });
      if (res.raw.a11ytestPath) {
        r.coverage.a11ytestFiles.push({ window: res.raw.window.title, state: res.state, ref: toPosix(path.relative(runDir(r.root, r.id), res.raw.a11ytestPath)) });
      }
      if (!r.plan.windows.includes(res.raw.window.title)) r.plan.windows.push(res.raw.window.title);
    }
    for (const s of input.states ?? []) if (!r.plan.windowsStates.some((x) => x.name === s.name)) r.plan.windowsStates.push(s);
    for (const s of input.skipped ?? []) if (!r.plan.skipped.some((x) => x.item === s.item)) r.plan.skipped.push(s);
    const inside = exe ? relativeInside(r.root, exe) : undefined;
    const relExe = inside !== undefined ? toPosix(inside) : exe;
    r.targets.windows = {
      ...r.targets.windows,
      exe: relExe ?? r.targets.windows?.exe,
      windowTitle: input.windowTitle ?? results[0]?.raw.window.title,
      project: input.project ?? r.targets.windows?.project ?? r.project?.apps.find((a) => a.platform === "windows")?.project,
    };
  });

  return {
    runId: run.id,
    createdRun: created,
    warnings,
    scans: results.map((r) => ({
      state: r.state,
      storeRef: r.ref,
      window: scanned(r.raw.window.title, 200),
      errors: r.raw.errors.length,
      a11ytest: r.raw.a11ytestPath ? toPosix(path.relative(run.root, r.raw.a11ytestPath)) : undefined,
      error: scanned(r.raw.error),
    })),
    next: "normalize_findings",
  };
}

export async function launchWindowsApp(configPath: string | null, opts: { exe?: string; args?: string[]; aumid?: string; processId?: number; cwd: string }) {
  const sidecar = getSidecar(configPath);
  if (opts.processId) return registerWindowsTarget(opts.processId, undefined, false);
  const exe = opts.exe ? path.resolve(opts.cwd, opts.exe) : undefined;
  if (exe && !existsSync(exe)) throw new Error(`${exe} does not exist. Build the app first (e.g. dotnet build).`);
  const res = await sidecar.call<{ processId: number }>("launch", { exe, args: opts.args ?? [], aumid: opts.aumid });
  return registerWindowsTarget(res.processId, exe, true);
}

export interface ScanStaticInput extends RunRef {
  paths?: string[];
}

export async function scanStaticTool(input: ScanStaticInput) {
  const { run, created, warnings } = await ensureRun(input);
  const app = run.project?.apps.find((a) => a.dir === run.appDir) ?? run.project?.apps.find((a) => a.platform === "web");
  const cwd = path.join(run.root, app?.dir ?? run.appDir);
  if (!app || app.linters.length === 0) {
    return {
      runId: run.id,
      createdRun: created,
      skipped: true,
      reason: "No a11y lint plugin (eslint-plugin-jsx-a11y, eslint-plugin-vuejs-accessibility, @angular-eslint/template) is configured in this project. Suggest adding one; a11y-fixup does not change project dependencies on its own.",
    };
  }
  const bin = path.join(cwd, "node_modules", ".bin", process.platform === "win32" ? "eslint.cmd" : "eslint");
  const rootBin = path.join(run.root, "node_modules", ".bin", process.platform === "win32" ? "eslint.cmd" : "eslint");
  const eslint = existsSync(bin) ? bin : existsSync(rootBin) ? rootBin : undefined;
  if (!eslint) return { runId: run.id, createdRun: created, skipped: true, reason: "ESLint is not installed (run the project's install first)." };

  const version = (await runProc(eslint, ["--version"], { cwd, shell: process.platform === "win32" })).stdout.trim().replace(/^v/, "");
  const res = await runProc(eslint, ["-f", "json", ...(input.paths?.length ? input.paths : ["."])], {
    cwd,
    shell: process.platform === "win32",
    timeoutMs: run.config.checks.timeoutMs,
    maxOutput: 64 * 1024 * 1024,
  });
  let results: StaticScanRaw["results"];
  try {
    results = JSON.parse(res.stdout);
  } catch {
    throw new Error(`ESLint did not return JSON (exit ${res.code}): ${(res.stderr || res.stdout).slice(0, 1500)}`);
  }
  const raw: StaticScanRaw = { tool: "eslint", version, results };
  const n = run.scans.filter((s) => s.kind === "static").length + 1;
  const ref = await writeArtifact(run.root, run.id, `eslint-${n}.json`, JSON.stringify(raw));
  await updateRun(run.root, run.id, (r) => {
    r.scans.push({ ref, kind: "static", at: new Date().toISOString(), engine: { name: "eslint", version }, normalized: false, purpose: "initial" });
  });
  const a11yMessages = results.reduce((n2, f) => n2 + f.messages.filter((m) => m.ruleId && /a11y|accessibility|@angular-eslint\/template/.test(m.ruleId)).length, 0);
  return { runId: run.id, createdRun: created, warnings, storeRef: ref, linters: app.linters, a11yMessages, next: "normalize_findings", artifact: toPosix(path.relative(run.root, artifactPath(run.root, run.id, ref))) };
}
