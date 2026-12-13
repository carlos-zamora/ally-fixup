/**
 * Client for the Windows sidecar (a11y-fixup-win.exe, .NET 10): newline-
 * delimited JSON-RPC 2.0 over stdio. See packages/engine-windows/PROTOCOL.md.
 *
 * Resolution order (§5.6.2): windowsSidecarPath config / A11Y_FIXUP_WIN_SIDECAR
 * → installed platform package → clear error. Never builds from source.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

export interface WinElement {
  name?: string;
  automationId?: string;
  controlType?: string;
  localizedControlType?: string;
  className?: string;
  frameworkId?: string;
  boundingRectangle?: string;
  /** Ancestor chain, e.g. "Window[MainWindow]/Pane/Button[SaveButton]". */
  path?: string;
  helpText?: string;
}

export interface WinScanError {
  ruleId: string;
  description: string;
  howToFix?: string;
  standard?: string;
  propertyId?: number;
  element: WinElement;
}

export interface WinScanResult {
  engine: { name: "axe-windows"; version: string };
  window: { title: string; handle: number; processId: number };
  state?: string;
  a11ytestPath?: string;
  errors: WinScanError[];
  error?: string;
}

export type WinStepAction = "invoke" | "click" | "focus" | "type" | "key" | "expand" | "collapse" | "select" | "toggle" | "wait" | "waitFor" | "closeWindow";

export interface WinStep {
  action: WinStepAction;
  automationId?: string;
  name?: string;
  controlType?: string;
  text?: string;
  textFromEnv?: string;
  key?: string;
  ms?: number;
}

export class SidecarNotFoundError extends Error {
  constructor(tried: string[]) {
    super(
      [
        "The Windows sidecar (a11y-fixup-win.exe) was not found.",
        `Install the platform package for this machine: npm install @a11y-fixup/win32-${process.arch === "arm64" ? "arm64" : "x64"}`,
        "or set windowsSidecarPath in a11y-fixup.config.json / the A11Y_FIXUP_WIN_SIDECAR environment variable.",
        `Looked in: ${tried.join(", ") || "(nothing)"}`,
      ].join("\n"),
    );
    this.name = "SidecarNotFoundError";
  }
}

export function resolveSidecar(configPath: string | null | undefined): string {
  const tried: string[] = [];
  const explicit = configPath || process.env.A11Y_FIXUP_WIN_SIDECAR;
  if (explicit) {
    tried.push(explicit);
    if (existsSync(explicit)) return explicit;
    throw new SidecarNotFoundError(tried);
  }
  if (process.platform !== "win32") throw new Error("Windows scanning needs Windows: UI Automation is a Windows API.");
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const pkg = `@a11y-fixup/win32-${arch}`;
  try {
    const require = createRequire(import.meta.url);
    const pkgJson = require.resolve(`${pkg}/package.json`);
    const exe = path.join(path.dirname(pkgJson), "bin", "a11y-fixup-win.exe");
    tried.push(exe);
    if (existsSync(exe)) return exe;
  } catch {
    tried.push(pkg);
  }
  // Monorepo checkout: the same package folder, filled by `npm run build:sidecar`.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const local = path.resolve(here, "..", "..", `win32-${arch}`, "bin", "a11y-fixup-win.exe");
  tried.push(local);
  if (existsSync(local)) return local;
  throw new SidecarNotFoundError(tried);
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class SidecarClient {
  private proc?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stderr = "";

  constructor(private readonly exe: string) {}

  private start(): ChildProcessWithoutNullStreams {
    if (this.proc && this.proc.exitCode === null) return this.proc;
    const proc = spawn(this.exe, ["--stdio"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;
    const rl = createInterface({ input: proc.stdout });
    rl.on("line", (line) => {
      let msg: { id?: number; result?: unknown; error?: { message: string; data?: unknown } };
      try {
        msg = JSON.parse(line);
      } catch {
        return; // ignore non-protocol output
      }
      if (typeof msg.id !== "number") return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`Sidecar: ${msg.error.message}`));
      else p.resolve(msg.result);
    });
    proc.stderr.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString("utf8")).slice(-8000);
    });
    proc.on("exit", (code) => {
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`Sidecar exited with code ${code}. ${this.stderr.trim().split("\n").slice(-5).join(" ")}`));
        this.pending.delete(id);
      }
    });
    return proc;
  }

  call<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = 180_000): Promise<T> {
    const proc = this.start();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Sidecar call ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  dispose(): void {
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "shutdown", params: {} }) + "\n");
      } catch {
        /* ignore */
      }
      setTimeout(() => this.proc?.kill(), 500).unref();
    }
  }
}

let shared: { exe: string; client: SidecarClient } | undefined;

export function getSidecar(configPath: string | null | undefined): SidecarClient {
  const exe = resolveSidecar(configPath);
  if (!shared || shared.exe !== exe) {
    shared?.client.dispose();
    shared = { exe, client: new SidecarClient(exe) };
  }
  return shared.client;
}

export function disposeSidecar(): void {
  shared?.client.dispose();
  shared = undefined;
}
