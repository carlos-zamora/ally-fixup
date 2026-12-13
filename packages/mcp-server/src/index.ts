#!/usr/bin/env node
/** stdio entry point: `a11y-fixup-mcp` (local-first; no ports, no network exposure). */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, VERSION } from "./server.js";
import { disposeSidecar } from "./sidecar.js";
import { stopAllTargets } from "./targets.js";

if (process.argv.includes("--version")) {
  console.log(VERSION);
  process.exit(0);
}

const server = createServer();
const transport = new StdioServerTransport();

let shuttingDown = false;
async function shutdown(code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  await stopAllTargets().catch(() => undefined);
  disposeSidecar();
  await server.close().catch(() => undefined);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
process.stdin.on("close", () => void shutdown(0));

await server.connect(transport);
// stdout belongs to the protocol; diagnostics go to stderr.
console.error(`a11y-fixup MCP server ${VERSION} ready (stdio)`);
