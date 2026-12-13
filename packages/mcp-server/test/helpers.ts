import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const FIXTURES = path.join(REPO_ROOT, "fixtures");

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A throwaway git repo with the given files (or a copied fixture) committed as the base. */
export function tempRepo(files: Record<string, string> | { fixture: string }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "a11yfx-test-"));
  if ("fixture" in files) {
    cpSync(path.join(FIXTURES, files.fixture as string), dir, { recursive: true, filter: (src) => !/[\\/](bin|obj|node_modules)([\\/]|$)/.test(src) });
  } else {
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), content);
    }
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "user.name", "a11y-fixup test");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

export function removeRepo(dir: string): void {
  try {
    execFileSync("git", ["worktree", "prune"], { cwd: dir, stdio: "ignore" });
  } catch {
    /* ignore */
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
