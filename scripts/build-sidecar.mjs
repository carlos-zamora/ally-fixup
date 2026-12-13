#!/usr/bin/env node
/**
 * Publishes the Windows sidecar into packages/win32-<arch>/bin/ (unsigned; CI signs releases).
 * Usage: node scripts/build-sidecar.mjs [x64|arm64|all]   (default: this machine's arch)
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = process.argv[2] ?? (process.arch === "arm64" ? "arm64" : "x64");
const archs = arg === "all" ? ["x64", "arm64"] : [arg];
for (const arch of archs) {
  const out = path.join(root, "packages", `win32-${arch}`, "bin");
  console.log(`Publishing win-${arch} → ${path.relative(root, out)}`);
  const r = spawnSync(
    "dotnet",
    ["publish", path.join(root, "packages/engine-windows/src/A11yFixup.Win.csproj"), "-c", "Release", "-r", `win-${arch}`, "--self-contained", "-p:PublishSingleFile=true", "-o", out, "-nologo"],
    { stdio: "inherit" },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
}
