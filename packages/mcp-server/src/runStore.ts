/**
 * Run store: `.a11y-fixup/runs/<run-id>/` holds run.json (all state for one
 * run) and artifacts/ (raw scanner output, logs, screenshots, .a11ytest files).
 * Tools pass references into it instead of large payloads.
 */
import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Config, ConfigOverrides } from "./config.js";
import type { CheckResult, Finding, FixCommit, FixGroup, Status, Verification } from "./model.js";
import type { ProjectInfo } from "./detect.js";

export const STORE_DIR = ".a11y-fixup";

export interface WebTargetInfo {
  baseUrl: string;
  /** Command that starts the dev server (run in the app dir), if we launched it. */
  startCommand?: string;
  /** Directory served by the built-in static server, relative to the repo root. */
  staticDir?: string;
  /** App directory relative to the repo root (where the start command runs). */
  appDir?: string;
  /** Playwright storageState file path (never copied into the store). */
  storageStatePath?: string;
}

export interface WindowsTargetInfo {
  /** Exe path relative to the repo root when it is a build output, else absolute. */
  exe?: string;
  args?: string[];
  aumid?: string;
  /** Project to build for verification, relative to the repo root. */
  project?: string;
  windowTitle?: string;
}

export interface WebStateSpec {
  route: string;
  name: string;
  steps: unknown[];
}

export interface WindowsStateSpec {
  name: string;
  window?: string;
  steps: unknown[];
}

export interface ScanRecord {
  ref: string;
  kind: "web" | "windows" | "static";
  at: string;
  engine: { name: string; version: string };
  normalized: boolean;
  purpose: "initial" | "verify" | "final";
}

export interface GroupState {
  status?: Status;
  statusReason?: string;
  notes: string[];
  worktree?: string;
  /** Commit the fix worktree started from (base, or base + dependency commits). */
  parentSha?: string;
  verification?: Verification;
  /** Hash of the patch that was verified; a different diff at commit time makes the verification stale. */
  verifiedDiffHash?: string;
  checks?: CheckResult[];
  /** The user approved a preview of this group's visual/content change. */
  previewApproved?: boolean;
}

export interface Decision {
  at: string;
  type: string;
  [key: string]: unknown;
}

export interface RunState {
  schemaVersion: 1;
  id: string;
  root: string;
  appDir: string;
  createdAt: string;
  updatedAt: string;
  baseSha: string;
  baseBranch?: string;
  dirtyAtStart: boolean;
  config: Config;
  overrides: ConfigOverrides;
  project?: ProjectInfo;
  targets: { web?: WebTargetInfo; windows?: WindowsTargetInfo };
  plan: {
    routes: string[];
    webStates: WebStateSpec[];
    windows: string[];
    windowsStates: WindowsStateSpec[];
    skipped: { item: string; reason: string }[];
  };
  scans: ScanRecord[];
  coverage: {
    scanned: { route?: string; window?: string; state?: string }[];
    failed: { route?: string; window?: string; state?: string; error: string }[];
    /** axe "incomplete" results (need a person) by rule id → routes. */
    incomplete: Record<string, { help: string; helpUrl: string; routes: string[] }>;
    testedRules: string[];
    a11ytestFiles: { window: string; state?: string; ref: string }[];
  };
  findings: Finding[];
  groups: FixGroup[];
  groupState: Record<string, GroupState>;
  commits: FixCommit[];
  integration?: {
    branch: string;
    worktree?: string;
    worktreeLinks?: string[];
    headSha?: string;
    conflicts: { groupId: string; files: string[] }[];
  };
  final?: { at: string; scanRef?: string; remaining: string[]; regressions: Finding[]; note?: string };
  checkBaseline: Record<string, boolean>;
  worktrees: Record<string, { path: string; links: string[] }>;
  decisions: Decision[];
}

export function storeDir(root: string): string {
  return path.join(root, STORE_DIR);
}

export function runDir(root: string, runId: string): string {
  if (!/^[\w.-]+$/.test(runId)) throw new Error(`Invalid run id: ${runId}`);
  return path.join(storeDir(root), "runs", runId);
}

/** Makes sure the store exists and is git-ignored even if the project's .gitignore does not list it. */
export async function ensureStore(root: string): Promise<void> {
  const dir = storeDir(root);
  await mkdir(path.join(dir, "runs"), { recursive: true });
  const gi = path.join(dir, ".gitignore");
  if (!existsSync(gi)) await writeFile(gi, "# Created by a11y-fixup: keep run data out of git\n*\n", "utf8");
}

export async function newRunId(root: string, now = new Date()): Promise<string> {
  const day = now.toISOString().slice(0, 10);
  let existing: string[] = [];
  try {
    existing = await readdir(path.join(storeDir(root), "runs"));
  } catch {
    /* none */
  }
  const nums = existing.filter((n) => n.startsWith(day + "-")).map((n) => Number(n.slice(day.length + 1)) || 0);
  const next = (nums.length ? Math.max(...nums) : 0) + 1;
  return `${day}-${String(next).padStart(2, "0")}`;
}

export function emptyRun(fields: Pick<RunState, "id" | "root" | "appDir" | "baseSha" | "baseBranch" | "dirtyAtStart" | "config" | "overrides">): RunState {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    ...fields,
    createdAt: now,
    updatedAt: now,
    targets: {},
    plan: { routes: [], webStates: [], windows: [], windowsStates: [], skipped: [] },
    scans: [],
    coverage: { scanned: [], failed: [], incomplete: {}, testedRules: [], a11ytestFiles: [] },
    findings: [],
    groups: [],
    groupState: {},
    commits: [],
    checkBaseline: {},
    worktrees: {},
    decisions: [],
  };
}

async function readRun(root: string, runId: string): Promise<RunState> {
  const file = path.join(runDir(root, runId), "run.json");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`Run ${runId} not found under ${path.join(STORE_DIR, "runs")}`);
  }
  return JSON.parse(text) as RunState;
}

async function writeRun(run: RunState): Promise<void> {
  const dir = runDir(run.root, run.id);
  await mkdir(dir, { recursive: true });
  run.updatedAt = new Date().toISOString();
  const tmp = path.join(dir, `run.json.${process.pid}.tmp`);
  await writeFile(tmp, JSON.stringify(run, null, 2), "utf8");
  await rename(tmp, path.join(dir, "run.json"));
}

export async function createRun(run: RunState): Promise<RunState> {
  await ensureStore(run.root);
  await mkdir(path.join(runDir(run.root, run.id), "artifacts"), { recursive: true });
  await writeRun(run);
  return run;
}

export async function loadRun(root: string, runId: string): Promise<RunState> {
  return readRun(root, runId);
}

// --- Serialised updates -----------------------------------------------------
// Parallel subagents call tools concurrently. Updates to one run are queued in
// process and guarded by a lock file across processes.

const queues = new Map<string, Promise<unknown>>();

async function withLockFile<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const lock = path.join(dir, "run.lock");
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const fh = await open(lock, "wx");
      await fh.writeFile(String(process.pid));
      await fh.close();
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        const st = await stat(lock);
        if (Date.now() - st.mtimeMs > 60_000) await rm(lock, { force: true }); // stale
      } catch {
        /* raced */
      }
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${lock}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { force: true });
  }
}

/** Loads the run, lets `fn` mutate it, and saves it, one update at a time. */
export async function updateRun<T>(root: string, runId: string, fn: (run: RunState) => Promise<T> | T): Promise<T> {
  const key = runDir(root, runId);
  const prev = queues.get(key) ?? Promise.resolve();
  const task = () =>
    withLockFile(key, async () => {
      const run = await readRun(root, runId);
      const result = await fn(run);
      await writeRun(run);
      return result;
    });
  const next = prev.then(task, task);
  queues.set(key, next.catch(() => undefined));
  return next;
}

export async function writeArtifact(root: string, runId: string, name: string, data: string | Buffer): Promise<string> {
  const safe = name.replace(/[^\w.@-]+/g, "_");
  const rel = path.posix.join("artifacts", safe);
  const abs = path.join(runDir(root, runId), rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, data);
  return rel;
}

export async function readArtifact(root: string, runId: string, ref: string): Promise<string> {
  const dir = path.resolve(runDir(root, runId));
  const abs = path.resolve(dir, ref);
  // A prefix check is not enough: runs/<id>1/ starts with runs/<id> too.
  const rel = path.relative(dir, abs);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw new Error(`Invalid store ref: ${ref}`);
  return readFile(abs, "utf8");
}

export function artifactPath(root: string, runId: string, ref: string): string {
  return path.join(runDir(root, runId), ref);
}

export function logDecision(run: RunState, type: string, fields: Record<string, unknown>): void {
  run.decisions.push({ at: new Date().toISOString(), type, ...fields });
}

// --- Store-wide state (e.g. tips already shown) ------------------------------

export interface StoreState {
  tipsShown: Record<string, string>;
}

export async function loadStoreState(root: string): Promise<StoreState> {
  try {
    return JSON.parse(await readFile(path.join(storeDir(root), "state.json"), "utf8")) as StoreState;
  } catch {
    return { tipsShown: {} };
  }
}

export async function saveStoreState(root: string, state: StoreState): Promise<void> {
  await ensureStore(root);
  await writeFile(path.join(storeDir(root), "state.json"), JSON.stringify(state, null, 2), "utf8");
}

export async function listRuns(root: string): Promise<string[]> {
  try {
    return (await readdir(path.join(storeDir(root), "runs"))).sort();
  } catch {
    return [];
  }
}
