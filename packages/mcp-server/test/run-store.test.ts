/**
 * The run store (.a11y-fixup/runs/<id>/) and start_run: run ids, self-ignoring
 * store, config + overrides, and serialised updates that parallel subagents rely on.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRun } from "../src/pipeline/context.js";
import { loadRun, readArtifact, runDir, updateRun, writeArtifact } from "../src/runStore.js";
import { git, removeRepo, tempRepo } from "./helpers.js";

const repos: string[] = [];
afterEach(() => {
  while (repos.length) removeRepo(repos.pop()!);
});

function repo(files: Record<string, string> = { "index.html": "<!doctype html><title>x</title>\n" }): string {
  const r = tempRepo(files);
  repos.push(r);
  return r;
}

describe("start_run", () => {
  it("numbers runs per day, records the base and keeps the store out of git", async () => {
    const r = repo();
    const { run, warnings } = await startRun({ root: r });
    const second = await startRun({ root: r });

    expect(run.id).toMatch(/^\d{4}-\d{2}-\d{2}-01$/);
    expect(second.run.id).toBe(run.id.replace(/-01$/, "-02"));
    expect(run.baseSha).toBe(git(r, "rev-parse", "HEAD"));
    expect(run.baseBranch).toBe("main");
    expect(run.dirtyAtStart).toBe(false);
    expect(warnings).toEqual([]);
    expect(run.project?.apps[0]?.stack).toBe("static-html");
    expect(readFileSync(path.join(r, ".a11y-fixup", ".gitignore"), "utf8")).toMatch(/^\*$/m);
    expect(git(r, "status", "--porcelain")).toBe("");
  });

  it("warns about uncommitted changes and leaves them alone", async () => {
    const r = repo();
    writeFileSync(path.join(r, "index.html"), "<!doctype html><title>edited</title>\n");
    const { run, warnings } = await startRun({ root: r });
    expect(run.dirtyAtStart).toBe(true);
    expect(warnings).toHaveLength(1);
    expect(readFileSync(path.join(r, "index.html"), "utf8")).toContain("edited");
  });

  it("applies the project config file, then the per-run overrides", async () => {
    const r = repo({ "index.html": "<p>x</p>\n", "a11y-fixup.config.json": '{ "verify": { "mode": "isolated" }, // project\n "grouping": { "maxFilesPerGroup": 3 } }\n' });
    const { run } = await startRun({ root: r, overrides: { grouping: { maxFilesPerGroup: 2 } } });
    expect(run.config.verify.mode).toBe("isolated");
    expect(run.config.grouping.maxFilesPerGroup).toBe(2);
    expect(run.config.grouping.maxChangedLinesPerGroup).toBe(150);
    expect(run.overrides).toEqual({ grouping: { maxFilesPerGroup: 2 } });
  });

  it("explains when the folder is not a git repository", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "a11yfx-nogit-"));
    try {
      await expect(startRun({ root: dir })).rejects.toThrow(/not inside a git repository/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("updateRun", () => {
  it("applies concurrent updates one at a time, so none is lost", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        updateRun(r, run.id, async (s) => {
          await new Promise((res) => setTimeout(res, Math.random() * 5));
          s.decisions.push({ at: "", type: "test", i });
          return i;
        }),
      ),
    );
    expect(results).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect((await loadRun(r, run.id)).decisions).toHaveLength(20);
  });

  it("releases the lock and saves nothing when an update throws", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    await expect(
      updateRun(r, run.id, (s) => {
        s.decisions.push({ at: "", type: "half-done" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(existsSync(path.join(runDir(r, run.id), "run.lock"))).toBe(false);
    await updateRun(r, run.id, (s) => void s.decisions.push({ at: "", type: "ok" }));
    expect((await loadRun(r, run.id)).decisions.map((d) => d.type)).toEqual(["ok"]);
  });

  it("waits for a lock held by another process, and breaks a stale one", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    const lock = path.join(runDir(r, run.id), "run.lock");

    writeFileSync(lock, "99999");
    let done = false;
    const pending = updateRun(r, run.id, () => void (done = true));
    await new Promise((res) => setTimeout(res, 300));
    expect(done).toBe(false);
    rmSync(lock);
    await pending;
    expect(done).toBe(true);

    writeFileSync(lock, "99999");
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    const started = Date.now();
    await updateRun(r, run.id, () => undefined);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("artifacts and ids", () => {
  it("rejects run ids and refs that would escape the store", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    expect(() => runDir(r, "../outside")).toThrow(/Invalid run id/);
    await expect(readArtifact(r, run.id, "../../../index.html")).rejects.toThrow(/Invalid store ref/);
    await expect(loadRun(r, "2000-01-01-01")).rejects.toThrow(/not found/);
  });

  it("does not read from a sibling run whose id starts with this one", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    const sibling = path.join(path.dirname(runDir(r, run.id)), `${run.id}1`);
    mkdirSync(sibling, { recursive: true });
    writeFileSync(path.join(sibling, "secret.json"), "{}");
    await expect(readArtifact(r, run.id, `../${run.id}1/secret.json`)).rejects.toThrow(/Invalid store ref/);
  });

  it("stores artifacts under safe names and reads them back", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    const ref = await writeArtifact(r, run.id, "scan web/route?.json", '{"ok":true}');
    expect(ref).toBe("artifacts/scan_web_route_.json");
    expect(await readArtifact(r, run.id, ref)).toBe('{"ok":true}');
  });
});
