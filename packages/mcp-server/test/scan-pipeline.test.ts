/**
 * launch_target / stop_target and scan_web / scan_static as the pipeline uses
 * them: the built-in static server, dev-server commands (the URL the server
 * prints wins, and a port that was already taken is never trusted), and a real
 * scan of the plain HTML fixture stored in the run.
 */
import { realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { isBrowserInstalled } from "@a11y-fixup/engine-web";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startRun } from "../src/pipeline/context.js";
import { scanStaticTool, scanWebTool } from "../src/pipeline/scan.js";
import { normalizeTool } from "../src/pipeline/triage.js";
import { loadRun } from "../src/runStore.js";
import { getTarget, launchWeb, listTargets, relativeInside, stopTarget } from "../src/targets.js";
import { removeRepo, tempRepo } from "./helpers.js";

const hasBrowser = await isBrowserInstalled("chromium");

/** A stand-in dev server: listens on $PORT (or any port), says its $NAME, and prints its URL when $PRINT is set. */
const DEV_SERVER = `import http from "node:http";
const s = http.createServer((q, r) => r.end("ok " + process.env.NAME)).listen(Number(process.env.PORT || 0), "127.0.0.1", () => {
  if (process.env.PRINT) console.log("  Local:   http://127.0.0.1:" + s.address().port + "/");
});
`;
const node = `"${process.execPath}"`;

async function text(url: string): Promise<string> {
  return (await fetch(url)).text();
}
async function answers(url: string): Promise<boolean> {
  return fetch(url).then(() => true, () => false);
}
function rawGet(url: string, rawPath: string): Promise<number> {
  const u = new URL(url);
  return new Promise((resolve, reject) => http.get({ host: u.hostname, port: u.port, path: rawPath }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on("error", reject));
}
async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const repos: string[] = [];
afterEach(async () => {
  for (const t of listTargets()) await stopTarget(t.id);
});
afterAll(() => {
  while (repos.length) removeRepo(repos.pop()!);
});
function repo(): string {
  const r = tempRepo({ fixture: "web-plain" });
  writeFileSync(path.join(r, "dev-server.mjs"), DEV_SERVER);
  repos.push(r);
  return r;
}

describe("launch_target: built-in static server", () => {
  it("serves the folder on 127.0.0.1, resolves .html, and refuses paths outside it", async () => {
    const r = repo();
    const t = await launchWeb({ staticDir: "", cwd: r });
    expect(t.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(await text(t.url)).toContain("Fixture Shop");
    expect(await text(new URL("checkout", t.url).toString())).toContain("Checkout");
    // A real file next to the served folder must never be served, however the path is encoded.
    const secret = path.join(path.dirname(r), `${path.basename(r)}-secret.txt`);
    writeFileSync(secret, "do not serve");
    try {
      expect([403, 404]).toContain(await rawGet(t.url, `/%2e%2e/${path.basename(secret)}`)); // the URL parser resolves this one first
      expect(await rawGet(t.url, `/..%2f${path.basename(secret)}`)).toBe(403);
      // A backslash separates paths only on Windows; elsewhere it is part of a (missing) file name.
      expect([403, 404]).toContain(await rawGet(t.url, `/..%5c${path.basename(secret)}`));
    } finally {
      rmSync(secret, { force: true });
    }
    expect((await fetch(new URL("missing.html", t.url))).status).toBe(404);

    await stopTarget(t.id);
    expect(await answers(t.url)).toBe(false);
    expect(() => getTarget(t.id)).toThrow(/Unknown target/);
  });
});

describe("paths", () => {
  it("records the same folder however the repository path is spelled (junctions, symlinks, Windows 8.3 names)", async () => {
    const r = repo();
    const alias = `${r}-alias`;
    symlinkSync(r, alias, process.platform === "win32" ? "junction" : "dir");
    try {
      const t = await launchWeb({ staticDir: "", cwd: alias });
      expect(t.staticDir).toBe(realpathSync.native(r));
      expect(relativeInside(r, path.join(alias, "bin", "App.exe"))).toBe(path.join("bin", "App.exe"));
    } finally {
      rmSync(alias, { recursive: false, force: true });
    }
  });

  it("does not treat a sibling folder with the same prefix as inside the repository", () => {
    const r = repo();
    expect(relativeInside(r, r)).toBe("");
    expect(relativeInside(r, `${r}2${path.sep}bin${path.sep}App.exe`)).toBeUndefined();
    expect(relativeInside(r, path.dirname(r))).toBeUndefined();
  });
});

describe("launch_target: dev-server command", () => {
  it("is ready when the expected URL answers", async () => {
    const r = repo();
    const port = await freePort();
    const t = await launchWeb({ command: `${node} dev-server.mjs`, cwd: r, url: `http://127.0.0.1:${port}/`, env: { PORT: String(port), NAME: "dev" }, readyTimeoutMs: 20_000 });
    expect(t.url).toBe(`http://127.0.0.1:${port}/`);
    expect(await text(t.url)).toBe("ok dev");
    await stopTarget(t.id);
    expect(await answers(t.url)).toBe(false);
  });

  it("prefers the URL the server prints", async () => {
    const r = repo();
    const port = await freePort();
    const t = await launchWeb({ command: `${node} dev-server.mjs`, cwd: r, url: `http://127.0.0.1:${port}/`, env: { PRINT: "1", NAME: "printed" }, readyTimeoutMs: 20_000 });
    expect(t.url).not.toBe(`http://127.0.0.1:${port}/`);
    expect(await text(t.url)).toBe("ok printed");
  });

  describe("when another server already holds the expected port", () => {
    let old: http.Server;
    let oldUrl: string;
    beforeAll(async () => {
      old = http.createServer((q, res) => res.end("ok old")).listen(0, "127.0.0.1");
      await new Promise((r) => old.once("listening", r));
      oldUrl = `http://127.0.0.1:${(old.address() as AddressInfo).port}/`;
    });
    afterAll(() => new Promise<void>((r) => old.close(() => r())));

    it("uses the URL the new server prints, never the old one", async () => {
      const r = repo();
      const t = await launchWeb({ command: `${node} dev-server.mjs`, cwd: r, url: oldUrl, env: { PRINT: "1", NAME: "new" }, readyTimeoutMs: 20_000 });
      expect(t.url).not.toBe(oldUrl);
      expect(await text(t.url)).toBe("ok new");
    });

    it("fails with an explanation when the new server prints no URL", async () => {
      const r = repo();
      await expect(launchWeb({ command: `${node} dev-server.mjs`, cwd: r, url: oldUrl, env: { NAME: "silent" }, readyTimeoutMs: 3_000 })).rejects.toThrow(/already in use/);
      expect(listTargets()).toEqual([]);
    });
  });

  it("reports a command that exits before the app is ready", async () => {
    const r = repo();
    await expect(launchWeb({ command: `${node} -e "process.exit(7)"`, cwd: r, url: "http://127.0.0.1:1/", readyTimeoutMs: 20_000 })).rejects.toThrow(/exited with code 7/);
  });

  it("attaches to a URL only when something answers there", async () => {
    await expect(launchWeb({ url: "http://127.0.0.1:1/", cwd: "." })).rejects.toThrow(/Nothing answers/);
  });
});

describe("scan_static", () => {
  it("skips, with a reason, when the project has no a11y lint plugin", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    const res = await scanStaticTool({ root: r, runId: run.id });
    expect(res).toMatchObject({ skipped: true, reason: expect.stringContaining("does not change project dependencies") });
  });
});

describe.skipIf(!hasBrowser)("scan_web", () => {
  it("scans the fixture through a launched target and stores the raw result in the run", async () => {
    const r = repo();
    const { run } = await startRun({ root: r });
    const t = await launchWeb({ staticDir: "", cwd: r });
    const res = await scanWebTool({ root: r, runId: run.id, targetId: t.id, routes: ["/", "/checkout.html"], skipped: [{ item: "/admin", reason: "needs auth" }] });
    expect(res).toMatchObject({ runId: run.id, createdRun: false, targetsScanned: 2, targetsFailed: [], next: "normalize_findings" });
    expect(res.violationNodes).toBeGreaterThanOrEqual(8);

    const stored = await loadRun(r, run.id);
    expect(stored.scans).toEqual([expect.objectContaining({ ref: res.storeRef, kind: "web", purpose: "initial", normalized: false })]);
    expect(stored.plan.routes).toEqual(["/", "/checkout.html"]);
    expect(stored.plan.skipped).toEqual([{ item: "/admin", reason: "needs auth" }]);
    expect(stored.targets.web).toMatchObject({ baseUrl: t.url, staticDir: "" });

    const n = await normalizeTool({ root: r, runId: run.id });
    expect(n.totalFindings).toBe(res.violationNodes);
    expect(n.byRule.map((x) => x.rule)).toEqual(expect.arrayContaining(["axe-core/button-name", "axe-core/label", "axe-core/image-alt"]));
  });
});
