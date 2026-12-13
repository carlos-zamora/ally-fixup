import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { killTree, run, shellQuote } from "../src/util/proc.js";

const node = process.execPath;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number, ms = 5000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !alive(pid);
}

describe("run", () => {
  it("captures stdout, stderr and the exit code without throwing", async () => {
    const r = await run(node, ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"]);
    expect(r).toEqual({ code: 3, stdout: "out", stderr: "err", timedOut: false });
  });

  it("passes input on stdin", async () => {
    const r = await run(node, ["-e", "process.stdin.pipe(process.stdout)"], { input: "hello" });
    expect(r.stdout).toBe("hello");
    expect(r.code).toBe(0);
  });

  it("kills a process that runs past its timeout", async () => {
    const started = Date.now();
    const r = await run(node, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 500 });
    expect(r.timedOut).toBe(true);
    expect(r.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("rejects when the program does not exist", async () => {
    await expect(run("a11yfx-no-such-program", [])).rejects.toThrow();
  });
});

describe("killTree", () => {
  it("kills the process and its children, then resolves", async () => {
    // The parent starts a grandchild and prints its pid, as a dev server starting a bundler would.
    const script =
      "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });" +
      "console.log(c.pid); setInterval(() => {}, 1000);";
    const parent = spawn(node, ["-e", script], { stdio: ["ignore", "pipe", "ignore"], detached: process.platform !== "win32" });
    const grandchild = await new Promise<number>((resolve) => parent.stdout!.once("data", (d: Buffer) => resolve(Number(String(d).trim()))));
    expect(alive(grandchild)).toBe(true);

    await killTree(parent);

    expect(alive(parent.pid!)).toBe(false);
    expect(await gone(grandchild)).toBe(true);
  });

  it("does nothing for a process that already exited", async () => {
    const child = spawn(node, ["-e", ""], { stdio: "ignore" });
    await new Promise((r) => child.once("exit", r));
    await expect(killTree(child, 1000)).resolves.toBeUndefined();
  });
});

describe("shellQuote", () => {
  it("quotes only the arguments that need it", () => {
    expect(shellQuote(["npm", "run", "build:sidecar", "--", "C:\\x y", 'say "hi"'])).toBe('npm run build:sidecar -- "C:\\x y" "say \\"hi\\""');
  });
});
