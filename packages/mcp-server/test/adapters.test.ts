/**
 * The host adapters are generated from agents-src/ and must stay thin and in step
 * (§4.10): one SKILL.md for both hosts, the same subagents on both, subagents one
 * level deep (D2), and every MCP config pinned to the server version.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./helpers.js";

const read = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), "utf8");
const json = (rel: string) => JSON.parse(read(rel));
const VERSION = json("packages/mcp-server/package.json").version as string;
const CLAUDE = "adapters/claude-code";
const COPILOT = "adapters/copilot/.github";

function frontmatter(rel: string): Record<string, string> {
  const m = read(rel).match(/^---\n([\s\S]*?)\n---/);
  if (!m) throw new Error(`${rel} has no frontmatter`);
  return Object.fromEntries(m[1]!.split("\n").map((l) => l.match(/^([\w-]+):\s*(.*)$/)).filter((x) => !!x).map((x) => [x![1]!, x![2]!]));
}
const list = (dir: string) => readdirSync(path.join(REPO_ROOT, dir)).sort();

describe("generated host adapters", () => {
  it("ship the same SKILL.md to Claude Code and Copilot", () => {
    expect(read(`${CLAUDE}/skills/a11y-fixup/SKILL.md`)).toBe(read(`${COPILOT}/skills/a11y-fixup/SKILL.md`));
  });

  it("define the same subagents, with the same descriptions, on both hosts", () => {
    const claude = list(`${CLAUDE}/agents`).map((f) => frontmatter(`${CLAUDE}/agents/${f}`));
    const copilot = list(`${COPILOT}/agents`).filter((f) => f !== "a11y-fixup.agent.md").map((f) => frontmatter(`${COPILOT}/agents/${f}`));
    expect(claude.map((a) => a.name)).toEqual(["a11y-fixer", "a11y-scanner", "a11y-verifier"]);
    expect(copilot.map((a) => [a.name, a.description])).toEqual(claude.map((a) => [a.name, a.description]));
  });

  it("keep subagents one level deep: only the orchestrator may start agents (D2)", () => {
    for (const f of list(`${CLAUDE}/agents`)) expect(frontmatter(`${CLAUDE}/agents/${f}`).tools ?? "").not.toMatch(/\b(Task|Agent)\b/);
    for (const f of list(`${COPILOT}/agents`)) {
      const tools = frontmatter(`${COPILOT}/agents/${f}`).tools ?? "[]";
      expect(JSON.parse(tools).includes("agent"), f).toBe(f === "a11y-fixup.agent.md");
    }
  });

  it("mark every generated Markdown file as generated", () => {
    const files = [
      `${CLAUDE}/skills/a11y-fixup/SKILL.md`,
      ...list(`${CLAUDE}/agents`).map((f) => `${CLAUDE}/agents/${f}`),
      ...list(`${COPILOT}/agents`).map((f) => `${COPILOT}/agents/${f}`),
      ...list(`${COPILOT}/prompts`).map((f) => `${COPILOT}/prompts/${f}`),
    ];
    for (const f of files) expect(read(f), f).toContain("by agents-src/build.mjs. Do not edit");
  });

  it("ship the hook unchanged", () => {
    expect(read(`${CLAUDE}/hooks/guard.mjs`)).toBe(read("agents-src/hooks/guard.mjs"));
    expect(json(`${CLAUDE}/hooks/hooks.json`).hooks.PreToolUse[0].hooks[0].command).toContain("guard.mjs");
  });

  it("pin the MCP server and plugin to the package version", () => {
    const pinned = ["-y", `@a11y-fixup/mcp-server@${VERSION}`];
    expect(json(`${CLAUDE}/.mcp.json`).mcpServers["a11y-fixup"].args).toEqual(pinned);
    expect(json("adapters/copilot/.vscode/mcp.json").servers["a11y-fixup"].args).toEqual(pinned);
    expect(json(`${CLAUDE}/.claude-plugin/plugin.json`).version).toBe(VERSION);
    expect(json(".claude-plugin/marketplace.json").plugins[0]).toMatchObject({ name: "a11y-fixup", source: "./adapters/claude-code", version: VERSION, license: "MIT" });
  });

  it("generate the three MCP prompts for single-agent hosts", async () => {
    const { PROMPTS } = (await import("../src/generated/prompts.js")) as { PROMPTS: Record<string, unknown> };
    expect(Object.keys(PROMPTS).sort()).toEqual(["fix", "report", "scan"]);
  });
});
