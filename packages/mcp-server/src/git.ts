/**
 * Narrow git wrapper (§5.6). The model never runs raw git: every git operation
 * the pipeline needs is a function here, and the wrapper refuses anything that
 * could change the user's branch, push, or rewrite history.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, rm, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { run, type RunResult } from "./util/proc.js";

const FORBIDDEN = new Set(["push", "rebase", "filter-branch", "filter-repo", "gc", "prune", "remote", "fetch", "pull", "send-email", "request-pull"]);

export class GitError extends Error {
  constructor(
    message: string,
    readonly result?: RunResult,
  ) {
    super(message);
    this.name = "GitError";
  }
}

export interface GitOptions {
  cwd: string;
  input?: string;
  /** Return the result instead of throwing on a non-zero exit. */
  allowFail?: boolean;
  env?: NodeJS.ProcessEnv;
}

export async function git(args: string[], opts: GitOptions): Promise<RunResult> {
  const sub = args.find((a) => !a.startsWith("-"));
  if (sub && FORBIDDEN.has(sub)) throw new GitError(`a11y-fixup never runs "git ${sub}"`);
  const result = await run("git", args, {
    cwd: opts.cwd,
    input: opts.input,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...opts.env },
  });
  if (result.code !== 0 && !opts.allowFail) {
    throw new GitError(`git ${args.join(" ")} failed (${result.code}): ${result.stderr.trim() || result.stdout.trim()}`, result);
  }
  return result;
}

export async function gitOut(args: string[], cwd: string): Promise<string> {
  return (await git(args, { cwd })).stdout.trim();
}

export async function repoRoot(dir: string): Promise<string> {
  const out = await gitOut(["rev-parse", "--show-toplevel"], dir).catch(() => {
    throw new GitError(`${dir} is not inside a git repository. a11y-fixup needs git to make reviewable commits.`);
  });
  return path.resolve(out);
}

export async function headSha(cwd: string): Promise<string> {
  return gitOut(["rev-parse", "HEAD"], cwd);
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  const r = await git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd, allowFail: true });
  return r.code === 0 ? r.stdout.trim() : undefined;
}

export async function isDirty(cwd: string): Promise<boolean> {
  return (await gitOut(["status", "--porcelain"], cwd)).length > 0;
}

/** Files tracked or untracked-but-not-ignored, relative to `cwd`, forward slashes. */
export async function listFiles(cwd: string): Promise<string[]> {
  const out = await gitOut(["ls-files", "--cached", "--others", "--exclude-standard", "-z"], cwd);
  return out.split("\0").filter(Boolean);
}

/** Directory for this run's worktrees, outside the repo so project tools never pick them up. */
export function worktreeBase(root: string, runId: string): string {
  const h = createHash("sha256").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 8);
  return path.join(os.tmpdir(), "a11yfx", h, runId);
}

export interface WorktreeInfo {
  path: string;
  links: string[];
}

/**
 * Adds a worktree at `commitish`. Detached by default; with `branch` a new
 * local branch is created (never an existing one, never the user's branch).
 * node_modules folders of the main tree are linked in so builds and dev servers work.
 */
export async function addWorktree(root: string, wtPath: string, commitish: string, branch?: string): Promise<WorktreeInfo> {
  if (existsSync(wtPath)) await removeWorktree(root, wtPath, []);
  await mkdir(path.dirname(wtPath), { recursive: true });
  const args = ["worktree", "add"];
  if (branch) {
    const exists = await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: root, allowFail: true });
    if (exists.code === 0) throw new GitError(`Branch ${branch} already exists; refusing to reuse it.`);
    args.push("-b", branch);
  } else args.push("--detach");
  args.push(wtPath, commitish);
  await git(args, { cwd: root });
  const links = await linkNodeModules(root, wtPath);
  return { path: wtPath, links };
}

/** Links `node_modules` folders (up to 3 levels deep) from the main tree into a worktree. */
async function linkNodeModules(root: string, wtPath: string): Promise<string[]> {
  const links: string[] = [];
  const walk = async (rel: string, depth: number): Promise<void> => {
    const abs = path.join(root, rel);
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name === "node_modules") {
        const target = path.join(abs, e.name);
        const dest = path.join(wtPath, rel, e.name);
        if (existsSync(path.join(wtPath, rel)) && !existsSync(dest)) {
          await symlink(target, dest, process.platform === "win32" ? "junction" : "dir");
          links.push(dest);
        }
        continue;
      }
      if (depth < 3 && !e.name.startsWith(".") && !["dist", "build", "bin", "obj", "out", "target"].includes(e.name)) {
        await walk(path.join(rel, e.name), depth + 1);
      }
    }
  };
  await walk("", 0);
  return links;
}

/** Removes links first (so nothing follows them into the user's node_modules), then the worktree. */
export async function removeWorktree(root: string, wtPath: string, links: string[]): Promise<void> {
  for (const link of links) {
    try {
      const st = await lstat(link);
      if (st.isSymbolicLink()) await unlink(link);
    } catch {
      /* already gone */
    }
  }
  // Also catch links left by an earlier crash.
  const stray = path.join(wtPath, "node_modules");
  try {
    if ((await lstat(stray)).isSymbolicLink()) await unlink(stray);
  } catch {
    /* none */
  }
  await git(["worktree", "remove", "--force", wtPath], { cwd: root, allowFail: true });
  if (existsSync(wtPath)) {
    // Only remove if no links remain inside.
    await rm(wtPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  await git(["worktree", "prune"], { cwd: root, allowFail: true }).catch(() => undefined);
}

/**
 * Stages every change in a worktree except the node_modules links we created.
 * Links the project already ignores need no exclusion (naming an ignored path in
 * a pathspec makes `git add` fail), so only unignored ones are excluded.
 */
export async function stageAll(wt: string, links: string[] = []): Promise<void> {
  const excludes: string[] = [];
  for (const link of links) {
    const rel = path.relative(wt, link).split(path.sep).join("/");
    if (!rel || rel.startsWith("..")) continue;
    const ignored = await git(["check-ignore", "-q", "--no-index", rel], { cwd: wt, allowFail: true });
    if (ignored.code !== 0) excludes.push(`:(exclude,literal)${rel}`);
  }
  await git(["add", "-A", "--", ".", ...excludes], { cwd: wt });
}

export interface DiffStat {
  files: string[];
  linesChanged: number;
}

export async function stagedDiffStat(wt: string): Promise<DiffStat> {
  const out = await gitOut(["diff", "--cached", "--numstat", "-z"], wt);
  return parseNumstat(out);
}

export async function commitDiffStat(cwd: string, from: string, to: string): Promise<DiffStat> {
  const out = await gitOut(["diff", "--numstat", "-z", from, to], cwd);
  return parseNumstat(out);
}

function parseNumstat(out: string): DiffStat {
  const files: string[] = [];
  let lines = 0;
  // -z format: "<add>\t<del>\t<path>\0" (renames: "<add>\t<del>\t\0<old>\0<new>\0")
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const m = p.match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
    if (!m) continue;
    lines += (m[1] === "-" ? 0 : Number(m[1])) + (m[2] === "-" ? 0 : Number(m[2]));
    if (m[3]) files.push(m[3]);
    else {
      i += 2;
      if (parts[i]) files.push(parts[i]!);
    }
  }
  return { files, linesChanged: lines };
}

export async function stagedDiff(wt: string): Promise<string> {
  return (await git(["diff", "--cached", "--binary"], { cwd: wt })).stdout;
}

export async function commitDiff(cwd: string, from: string, to: string): Promise<string> {
  return (await git(["diff", "--binary", from, to], { cwd })).stdout;
}

export async function applyPatch(wt: string, patch: string): Promise<void> {
  if (!patch.trim()) return;
  await git(["apply", "--binary", "--whitespace=nowarn", "-"], { cwd: wt, input: patch });
}

/** Discards all changes in one of our own worktrees (never the user's tree). */
export async function resetWorktree(root: string, wt: string, to = "HEAD"): Promise<void> {
  assertOwnWorktree(root, wt);
  await git(["reset", "--hard", "-q", to], { cwd: wt });
  await git(["clean", "-fdq", "-e", "node_modules"], { cwd: wt });
}

export async function checkoutDetached(root: string, wt: string, sha: string): Promise<void> {
  assertOwnWorktree(root, wt);
  await git(["checkout", "-q", "--detach", sha], { cwd: wt });
}

export function assertOwnWorktree(root: string, wt: string): void {
  if (path.resolve(root).toLowerCase() === path.resolve(wt).toLowerCase()) {
    throw new GitError("Refusing to modify the user's working tree; a11y-fixup only writes to its own worktrees.");
  }
}

export async function commit(root: string, wt: string, message: string): Promise<string> {
  assertOwnWorktree(root, wt);
  const msgFile = path.join(wt, "..", `.msg-${path.basename(wt)}.txt`);
  await writeFile(msgFile, message, "utf8");
  try {
    // Respects the user's git config: identity, signing and hooks.
    await git(["commit", "-q", "-F", msgFile], { cwd: wt });
  } finally {
    await rm(msgFile, { force: true });
  }
  return headSha(wt);
}

/** Creates or moves a ref under refs/a11y-fixup/ only. */
export async function setRunRef(root: string, ref: string, sha: string): Promise<void> {
  if (!ref.startsWith("refs/a11y-fixup/")) throw new GitError(`Refusing to write ref outside refs/a11y-fixup/: ${ref}`);
  await git(["update-ref", ref, sha], { cwd: root });
}

export interface PickResult {
  ok: boolean;
  sha?: string;
  conflicts: string[];
}

/** Cherry-picks `sha` onto HEAD of one of our worktrees, aborting cleanly on conflict. */
export async function cherryPick(root: string, wt: string, sha: string): Promise<PickResult> {
  assertOwnWorktree(root, wt);
  const r = await git(["cherry-pick", "-x", "--allow-empty", sha], { cwd: wt, allowFail: true });
  if (r.code === 0) return { ok: true, sha: await headSha(wt), conflicts: [] };
  const conflicts = (await git(["diff", "--name-only", "--diff-filter=U"], { cwd: wt, allowFail: true })).stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  await git(["cherry-pick", "--abort"], { cwd: wt, allowFail: true });
  return { ok: false, conflicts };
}

/**
 * Checks whether `sha` cherry-picks cleanly onto `onto` without touching any
 * worktree: a three-way merge of (sha^ → sha) into `onto` via `git merge-tree`.
 * Falls back to a throwaway worktree on git versions without --write-tree.
 */
export async function cherryPickApplies(root: string, onto: string, sha: string, scratchDir: string): Promise<PickResult> {
  const r = await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${sha}^`, onto, sha], {
    cwd: root,
    allowFail: true,
  });
  if (r.code === 0) return { ok: true, conflicts: [] };
  if (r.code === 1) {
    const lines = r.stdout.trim().split("\n");
    return { ok: false, conflicts: lines.slice(1).filter(Boolean) };
  }
  // Older git: use a temporary worktree.
  const wt = path.join(scratchDir, `pick-${sha.slice(0, 8)}`);
  const info = await addWorktree(root, wt, onto);
  try {
    return await cherryPick(root, wt, sha);
  } finally {
    await removeWorktree(root, wt, info.links);
  }
}

export async function branchExists(root: string, branch: string): Promise<boolean> {
  const r = await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: root, allowFail: true });
  return r.code === 0;
}

export async function isAncestor(root: string, a: string, b: string): Promise<boolean> {
  const r = await git(["merge-base", "--is-ancestor", a, b], { cwd: root, allowFail: true });
  return r.code === 0;
}

/** Deletes a branch this tool created (a11y-fixup/ prefix only), unless it is checked out somewhere. */
export async function deleteRunBranch(root: string, branch: string): Promise<void> {
  if (!branch.startsWith("a11y-fixup/")) throw new GitError(`Refusing to delete ${branch}: not an a11y-fixup branch`);
  if ((await currentBranch(root)) === branch) throw new GitError(`${branch} is checked out in your working tree; not deleting it.`);
  await git(["branch", "-D", branch], { cwd: root, allowFail: true });
}

/** Paths with changes in a worktree (tracked and untracked, ignored files excluded). */
export async function changedPaths(wt: string): Promise<Map<string, string>> {
  const out = (await git(["status", "--porcelain", "-z", "-uall"], { cwd: wt })).stdout;
  const map = new Map<string, string>();
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const code = entry.slice(0, 2);
    map.set(entry.slice(3), code);
    if (code[0] === "R" || code[0] === "C") i++; // skip the rename source
  }
  return map;
}

/**
 * Undoes changes made after `before` was taken (e.g. build output or formatter
 * edits left by project checks), keeping the paths that were already changed.
 * Only for our own worktrees.
 */
export async function restoreChangesSince(root: string, wt: string, before: Map<string, string>): Promise<string[]> {
  assertOwnWorktree(root, wt);
  const now = await changedPaths(wt);
  const undone: string[] = [];
  for (const [p, code] of now) {
    if (before.has(p) || p === "node_modules" || p.endsWith("/node_modules")) continue;
    if (code === "??") await rm(path.join(wt, p), { force: true, recursive: true });
    else await git(["checkout", "-q", "HEAD", "--", p], { cwd: wt, allowFail: true });
    undone.push(p);
  }
  return undone;
}

/** Removes a run's worktree folder and its per-repo parent once they are empty. */
export async function pruneWorktreeBase(root: string, runId: string): Promise<void> {
  const base = worktreeBase(root, runId);
  for (const dir of [base, path.dirname(base), path.dirname(path.dirname(base))]) {
    try {
      if ((await readdir(dir)).length) return;
      await rmdir(dir);
    } catch {
      return;
    }
  }
}
