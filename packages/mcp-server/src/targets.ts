/**
 * launch_target / stop_target: starts or attaches to the app under test.
 * Web: a dev-server command (readiness = URL answers), a URL to attach to, or
 * the built-in static file server. Windows: an exe or AUMID via the sidecar.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { killTree } from "./util/proc.js";

/**
 * Long, symlink-free form of a path. On Windows this expands 8.3 short names
 * (C:\Users\RUNNER~1\...), so paths from git, os.tmpdir() and the host compare equal.
 */
export function canonicalPath(p: string): string {
  const abs = path.resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    // Not there (yet): canonicalise the nearest existing parent.
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(canonicalPath(parent), path.basename(abs));
  }
}

/** `p` relative to `root`, or undefined when `p` is not inside `root`. */
export function relativeInside(root: string, p: string): string | undefined {
  const rel = path.relative(canonicalPath(root), canonicalPath(p));
  return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel) ? undefined : rel;
}

export interface WebTarget {
  id: string;
  kind: "web";
  url: string;
  cwd?: string;
  command?: string;
  staticDir?: string;
  proc?: ChildProcess;
  server?: http.Server;
  output: string;
}

export interface WindowsTarget {
  id: string;
  kind: "windows";
  processId: number;
  exe?: string;
  launchedByUs: boolean;
}

export type Target = WebTarget | WindowsTarget;

const targets = new Map<string, Target>();
let counter = 0;

export function getTarget(id: string): Target {
  const t = targets.get(id);
  if (!t) throw new Error(`Unknown target ${id}. Targets live only as long as the MCP server; launch it again.`);
  return t;
}

export function listTargets(): Target[] {
  return [...targets.values()];
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Minimal static server bound to 127.0.0.1 on a free port. Serves only inside `dir`. */
export function startStaticServer(dir: string): Promise<{ server: http.Server; url: string }> {
  const rootDir = path.resolve(dir);
  const server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
      let file = path.resolve(rootDir, "." + urlPath);
      // A prefix check is not enough: "<dir>-other/x" starts with "<dir>" too.
      const rel = path.relative(rootDir, file);
      if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
        res.writeHead(403).end();
        return;
      }
      if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, "index.html");
      if (!existsSync(file) && existsSync(file + ".html")) file += ".html";
      if (!existsSync(file)) {
        res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
        return;
      }
      res.writeHead(200, { "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(500).end();
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

async function urlAnswers(url: string): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(url, { signal: ctrl.signal, redirect: "manual" });
    clearTimeout(t);
    return res.status < 500;
  } catch {
    return false;
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const host = (h: string) => (h === "127.0.0.1" || h === "[::1]" ? "localhost" : h);
    return host(x.hostname) === host(y.hostname) && x.port === y.port;
  } catch {
    return false;
  }
}

const URL_IN_OUTPUT = /(https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d+[^\s"'\x1b]*)/;

export interface LaunchWebOptions {
  command?: string;
  url?: string;
  staticDir?: string;
  cwd: string;
  env?: Record<string, string>;
  readyTimeoutMs?: number;
}

export async function launchWeb(opts: LaunchWebOptions): Promise<WebTarget> {
  const id = `t${++counter}`;
  if (opts.staticDir !== undefined) {
    const dir = canonicalPath(path.resolve(opts.cwd, opts.staticDir));
    const { server, url } = await startStaticServer(dir);
    const t: WebTarget = { id, kind: "web", url, staticDir: dir, server, output: "" };
    targets.set(id, t);
    return t;
  }
  if (!opts.command) {
    if (!opts.url) throw new Error("launch_target needs a command, a url or a staticDir");
    if (!(await urlAnswers(opts.url))) throw new Error(`Nothing answers at ${opts.url}. Start the app or pass its start command.`);
    const t: WebTarget = { id, kind: "web", url: opts.url, output: "" };
    targets.set(id, t);
    return t;
  }

  // If something already answers at the expected URL (another server still holds the
  // port), only the URL our server prints can be trusted.
  const occupied = opts.url ? await urlAnswers(opts.url) : false;
  const proc = spawn(opts.command, {
    cwd: opts.cwd,
    shell: true,
    windowsHide: true,
    detached: process.platform !== "win32",
    env: { ...process.env, BROWSER: "none", FORCE_COLOR: "0", NO_COLOR: "1", CI: "1", ...opts.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const t: WebTarget = { id, kind: "web", url: opts.url ?? "", cwd: canonicalPath(opts.cwd), command: opts.command, proc, output: "" };
  targets.set(id, t);
  let announced: string | undefined;
  const onData = (d: Buffer) => {
    const s = d.toString("utf8");
    t.output = (t.output + s).slice(-20_000);
    if (!announced) {
      const m = s.replace(/\x1b\[[0-9;]*m/g, "").match(URL_IN_OUTPUT);
      if (m) announced = m[1]!.replace("0.0.0.0", "localhost").replace(/[).,]+$/, "");
    }
  };
  proc.stdout?.on("data", onData);
  proc.stderr?.on("data", onData);

  const deadline = Date.now() + (opts.readyTimeoutMs ?? 120_000);
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      targets.delete(id);
      throw new Error(`"${opts.command}" exited with code ${proc.exitCode} before the app was ready.\n${t.output.slice(-2000)}`);
    }
    // Prefer the URL the server prints (ports move when the default is taken).
    const candidates = occupied ? [announced] : [announced, opts.url];
    for (const candidate of candidates.filter((c): c is string => !!c && !(occupied && sameOrigin(c, opts.url!)))) {
      if (await urlAnswers(candidate)) {
        t.url = candidate;
        return t;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  await killTree(proc);
  targets.delete(id);
  throw new Error(
    occupied
      ? `${opts.url} was already in use by another process and "${opts.command}" did not print another URL. Stop the other server and try again.\n${t.output.slice(-2000)}`
      : `Timed out waiting for ${opts.url ?? "the dev server"} (${opts.command}).\n${t.output.slice(-2000)}`,
  );
}

export function registerWindowsTarget(processId: number, exe: string | undefined, launchedByUs: boolean): WindowsTarget {
  const t: WindowsTarget = { id: `t${++counter}`, kind: "windows", processId, exe, launchedByUs };
  targets.set(t.id, t);
  return t;
}

export async function stopTarget(id: string): Promise<void> {
  const t = targets.get(id);
  if (!t) return;
  targets.delete(id);
  if (t.kind === "web") {
    if (t.proc && t.proc.exitCode === null) await killTree(t.proc);
    if (t.server) await new Promise<void>((r) => t.server!.close(() => r()));
  } else if (t.launchedByUs) {
    await killTree(t.processId);
  }
}

export async function stopAllTargets(): Promise<void> {
  await Promise.all([...targets.keys()].map((id) => stopTarget(id)));
}
