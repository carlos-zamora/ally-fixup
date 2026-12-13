/**
 * The git wrapper is the only place git runs (§5.6). These tests pin down its
 * safety rules: worktrees live outside the repo, linked node_modules folders are
 * never followed on removal, and anything that could touch the user's branch,
 * working tree or remote is refused.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addWorktree,
  assertOwnWorktree,
  changedPaths,
  cherryPickApplies,
  commit,
  deleteRunBranch,
  git as gitRun,
  GitError,
  pruneWorktreeBase,
  removeWorktree,
  resetWorktree,
  restoreChangesSince,
  setRunRef,
  stageAll,
  worktreeBase,
} from "../src/git.js";
import { git, removeRepo, tempRepo } from "./helpers.js";

const repos: string[] = [];
afterEach(() => {
  while (repos.length) removeRepo(repos.pop()!);
});

function repo(files: Record<string, string> = { "a.html": "<p>a</p>\n", "b.html": "<p>b</p>\n" }): string {
  const r = tempRepo(files);
  repos.push(r);
  return r;
}

/** Puts a fake installed dependency in the main tree, as `npm install` would. */
function installDeps(root: string, rel = "node_modules"): string {
  const file = path.join(root, rel, "dep", "index.js");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "module.exports = 42;\n");
  return file;
}

describe("worktree location", () => {
  it("is outside the repository, per repository and per run", () => {
    const r = repo();
    const base = worktreeBase(r, "2026-12-13-01");
    expect(path.relative(r, base).startsWith("..")).toBe(true);
    expect(base.startsWith(path.join(os.tmpdir(), "a11yfx"))).toBe(true);
    expect(worktreeBase(r, "2026-12-13-01")).toBe(base);
    expect(worktreeBase(r, "2026-12-13-02")).not.toBe(base);
    expect(worktreeBase(repo(), "2026-12-13-01")).not.toBe(base);
  });
});

describe("node_modules links", () => {
  it("links node_modules into a worktree and never follows the links on removal", async () => {
    const r = repo({ ".gitignore": "node_modules/\n", "package.json": "{}\n", "web/package.json": "{}\n" });
    const rootDep = installDeps(r);
    const webDep = installDeps(r, "web/node_modules");
    const wt = path.join(worktreeBase(r, "run-links"), "FG-01");

    const info = await addWorktree(r, wt, "HEAD");
    expect(info.links.map((l) => path.relative(wt, l).split(path.sep).join("/")).sort()).toEqual(["node_modules", "web/node_modules"]);
    expect(readFileSync(path.join(wt, "node_modules", "dep", "index.js"), "utf8")).toContain("42");

    await removeWorktree(r, wt, info.links);
    expect(existsSync(wt)).toBe(false);
    expect(readFileSync(rootDep, "utf8")).toContain("42");
    expect(readFileSync(webDep, "utf8")).toContain("42");
    expect(git(r, "worktree", "list")).not.toContain("FG-01");

    await pruneWorktreeBase(r, "run-links");
    expect(existsSync(worktreeBase(r, "run-links"))).toBe(false);
  });

  it("also unlinks a root node_modules link left behind by a crash", async () => {
    const r = repo({ ".gitignore": "node_modules/\n", "package.json": "{}\n" });
    const dep = installDeps(r);
    const wt = path.join(worktreeBase(r, "run-crash"), "FG-01");
    await addWorktree(r, wt, "HEAD");

    await removeWorktree(r, wt, []); // the link list was lost
    expect(existsSync(wt)).toBe(false);
    expect(readFileSync(dep, "utf8")).toContain("42");
    await pruneWorktreeBase(r, "run-crash");
  });

  it("stages a fix without the links, whether or not the project ignores node_modules", async () => {
    for (const gitignore of ["node_modules/\n", "# nothing ignored\n"]) {
      const r = repo({ ".gitignore": gitignore, "a.html": "<p>a</p>\n" });
      installDeps(r); // with the second .gitignore, node_modules is untracked and not ignored
      const wt = path.join(worktreeBase(r, "run-stage"), "FG-01");
      const info = await addWorktree(r, wt, "HEAD");
      writeFileSync(path.join(wt, "a.html"), "<p lang=\"en\">a</p>\n");

      await stageAll(wt, info.links);
      expect(git(wt, "diff", "--cached", "--name-only")).toBe("a.html");

      await removeWorktree(r, wt, info.links);
      await pruneWorktreeBase(r, "run-stage");
    }
  });
});

describe("refusals", () => {
  it("never pushes, fetches or rewrites history, whatever options come first", async () => {
    const r = repo();
    for (const args of [["push"], ["fetch"], ["pull"], ["rebase", "main"], ["gc"], ["remote", "add", "x", "y"], ["-c", "core.x=y", "push", "origin"]]) {
      await expect(gitRun(args, { cwd: r })).rejects.toThrow(GitError);
    }
  });

  it("writes refs only under refs/a11y-fixup/ and deletes only a11y-fixup/ branches", async () => {
    const r = repo();
    const head = git(r, "rev-parse", "HEAD");
    await expect(setRunRef(r, "refs/heads/main", head)).rejects.toThrow(/outside refs\/a11y-fixup/);
    await setRunRef(r, "refs/a11y-fixup/run/FG-01", head);
    expect(git(r, "rev-parse", "refs/a11y-fixup/run/FG-01")).toBe(head);
    await expect(deleteRunBranch(r, "main")).rejects.toThrow(/not an a11y-fixup branch/);
  });

  it("refuses to reuse an existing branch for a worktree", async () => {
    const r = repo();
    await expect(addWorktree(r, path.join(worktreeBase(r, "run-b"), "x"), "HEAD", "main")).rejects.toThrow(/already exists/);
    await pruneWorktreeBase(r, "run-b");
    expect(existsSync(worktreeBase(r, "run-b"))).toBe(false);
  });

  it("refuses to modify the user's working tree", async () => {
    const r = repo();
    writeFileSync(path.join(r, "a.html"), "<p>user edit</p>\n");
    expect(() => assertOwnWorktree(r, r + path.sep)).toThrow(/user's working tree/);
    expect(() => assertOwnWorktree(r, r.toUpperCase())).toThrow(/user's working tree/);
    await expect(commit(r, r, "x")).rejects.toThrow(/user's working tree/);
    await expect(resetWorktree(r, r)).rejects.toThrow(/user's working tree/);
    await expect(restoreChangesSince(r, r, new Map())).rejects.toThrow(/user's working tree/);
    expect(readFileSync(path.join(r, "a.html"), "utf8")).toBe("<p>user edit</p>\n");
  });
});

describe("worktree helpers", () => {
  it("undoes only the changes made after a snapshot (build output, stray edits)", async () => {
    const r = repo();
    const wt = path.join(worktreeBase(r, "run-restore"), "FG-01");
    const info = await addWorktree(r, wt, "HEAD");
    writeFileSync(path.join(wt, "a.html"), "<p>the fix</p>\n");
    const before = await changedPaths(wt);

    mkdirSync(path.join(wt, "dist"));
    writeFileSync(path.join(wt, "dist", "out.js"), "built\n");
    writeFileSync(path.join(wt, "b.html"), "<p>formatter edit</p>\n");
    const undone = await restoreChangesSince(r, wt, before);

    expect(undone.sort()).toEqual(["b.html", "dist/out.js"]);
    expect(readFileSync(path.join(wt, "a.html"), "utf8")).toBe("<p>the fix</p>\n");
    expect(readFileSync(path.join(wt, "b.html"), "utf8")).toBe("<p>b</p>\n");
    expect(existsSync(path.join(wt, "dist", "out.js"))).toBe(false);
    await removeWorktree(r, wt, info.links);
    await pruneWorktreeBase(r, "run-restore");
  });

  it("proves whether a commit cherry-picks onto another without touching any tree", async () => {
    const r = repo();
    const base = git(r, "rev-parse", "HEAD");
    const make = async (name: string, file: string, text: string) => {
      const wt = path.join(worktreeBase(r, "run-pick"), name);
      const info = await addWorktree(r, wt, base);
      writeFileSync(path.join(wt, file), text);
      await stageAll(wt, info.links);
      const sha = await commit(r, wt, `fix ${name}`);
      await removeWorktree(r, wt, info.links);
      return sha;
    };
    const a = await make("A", "a.html", "<p lang=\"en\">a</p>\n");
    const b = await make("B", "b.html", "<p lang=\"en\">b</p>\n");
    const clash = await make("C", "a.html", "<p>something else</p>\n");

    expect(await cherryPickApplies(r, a, b, worktreeBase(r, "run-pick"))).toMatchObject({ ok: true });
    expect(await cherryPickApplies(r, a, clash, worktreeBase(r, "run-pick"))).toEqual({ ok: false, conflicts: ["a.html"] });
    expect(git(r, "rev-parse", "HEAD")).toBe(base);
    expect(git(r, "status", "--porcelain")).toBe("");
    await pruneWorktreeBase(r, "run-pick");
  });
});
