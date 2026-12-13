/**
 * The MCP surface: the server registers every tool and prompt the docs and the
 * agents rely on, each tool has an input schema, errors come back as isError
 * results that tell the model what to do, and agents-src names only real tools.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROMPTS } from "../src/generated/prompts.js";
import { createServer } from "../src/server.js";
import { REPO_ROOT } from "./helpers.js";

const TOOLS = [
  "detect_project", "start_run", "launch_target", "stop_target", "scan_web", "scan_windows", "scan_static", "normalize_findings", "group_findings",
  "locate_source", "get_fix_group", "record_decision", "get_run", "prepare_fix_worktree", "verify_fix", "run_project_checks", "git_commit_fix",
  "stack_commits", "check_cherry_pick", "render_report", "cleanup_run",
];

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? markdownFiles(p) : p.endsWith(".md") ? [p] : [];
  });
}

describe("MCP server surface", () => {
  const client = new Client({ name: "a11y-fixup-test", version: "0.0.0" });
  beforeAll(async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().connect(serverSide);
    await client.connect(clientSide);
  });
  afterAll(() => client.close());

  it("registers the 21 tools, each with an object input schema and a description", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    for (const t of tools) {
      expect(t.inputSchema.type, t.name).toBe("object");
      expect(t.description?.length, t.name).toBeGreaterThan(20);
    }
  });

  it("registers the fix, scan and report prompts with the generated text", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(["fix", "report", "scan"]);
    const fix = await client.getPrompt({ name: "fix", arguments: {} });
    expect(JSON.stringify(fix.messages)).toContain(JSON.stringify(PROMPTS.fix).slice(1, 60));
  });

  it("returns tool errors as isError results that say what to do next", async () => {
    const res = (await client.callTool({ name: "get_fix_group", arguments: { root: REPO_ROOT, runId: "1999-01-01-01", groupId: "FG-01" } })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/not found/);
  });

  it("agents-src names only tools the server registers", () => {
    const text = markdownFiles(path.join(REPO_ROOT, "agents-src")).map((f) => readFileSync(f, "utf8")).join("\n");
    const named = new Set([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!));
    expect(named.size).toBeGreaterThan(10);
    expect([...named].filter((n) => !TOOLS.includes(n))).toEqual([]);
  });
});
