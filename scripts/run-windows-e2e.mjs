#!/usr/bin/env node
// Runs the Windows end-to-end test (opens real windows; needs an interactive desktop).
import { spawnSync } from "node:child_process";
const r = spawnSync("npx", ["vitest", "run", "packages/mcp-server/test/e2e-windows.test.ts"], {
  stdio: "inherit",
  shell: true,
  env: { ...process.env, A11Y_FIXUP_WIN_E2E: "1" },
});
process.exit(r.status ?? 1);
