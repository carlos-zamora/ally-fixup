import path from "node:path";
import { loadConfig, type ConfigOverrides } from "../config.js";
import { detectProject } from "../detect.js";
import { currentBranch, headSha, isDirty, repoRoot } from "../git.js";
import { createRun, emptyRun, loadRun, newRunId, type RunState } from "../runStore.js";
import { toPosix } from "../util/text.js";

export interface RunRef {
  root?: string;
  runId?: string;
}

/** Repository root for a path (tools accept any folder inside the repo). */
export async function resolveRoot(root?: string): Promise<{ repo: string; appDir: string }> {
  const start = path.resolve(root ?? process.cwd());
  const repo = await repoRoot(start);
  const rel = toPosix(path.relative(repo, start));
  return { repo, appDir: rel.startsWith("..") ? "" : rel };
}

export interface StartRunInput {
  root?: string;
  overrides?: ConfigOverrides;
}

export async function startRun(input: StartRunInput): Promise<{ run: RunState; warnings: string[] }> {
  const { repo, appDir } = await resolveRoot(input.root);
  const warnings: string[] = [];
  const dirty = await isDirty(repo);
  if (dirty) {
    warnings.push("The working tree has uncommitted changes. They are not part of the base: fixes are made on HEAD and your files are left as they are.");
  }
  const config = await loadConfig(repo, input.overrides);
  const run = emptyRun({
    id: await newRunId(repo),
    root: repo,
    appDir,
    baseSha: await headSha(repo),
    baseBranch: await currentBranch(repo),
    dirtyAtStart: dirty,
    config,
    overrides: input.overrides ?? {},
  });
  run.project = await detectProject(repo).catch(() => undefined);
  await createRun(run);
  return { run, warnings };
}

/** Loads an existing run, or starts one when no runId is given. */
export async function ensureRun(ref: RunRef): Promise<{ run: RunState; created: boolean; warnings: string[] }> {
  if (ref.runId) {
    const { repo } = await resolveRoot(ref.root);
    return { run: await loadRun(repo, ref.runId), created: false, warnings: [] };
  }
  const { run, warnings } = await startRun({ root: ref.root });
  return { run, created: true, warnings };
}

export async function requireRun(ref: RunRef & { runId: string }): Promise<RunState> {
  const { repo } = await resolveRoot(ref.root);
  return loadRun(repo, ref.runId);
}
