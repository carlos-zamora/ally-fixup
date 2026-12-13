#!/usr/bin/env node
/**
 * Generates every host adapter from agents-src/, so behaviour cannot drift
 * between hosts (§4.10):
 *
 *   adapters/claude-code/   Claude Code plugin: skill, subagents, hooks, .mcp.json
 *   adapters/copilot/       GitHub Copilot: .github/skills, .github/agents, .github/prompts, .vscode/mcp.json
 *   packages/mcp-server/src/generated/prompts.ts   MCP prompts fix / scan / report (single-agent mode)
 *   .claude-plugin/marketplace.json                 one marketplace for Claude Code, Copilot CLI and Codex
 *
 * Template syntax (no nesting of #if):
 *   {{> shared/file.md}}            include, relative to agents-src/
 *   {{#if mode=single}}…{{/if}}     mode: subagents | single;  host: claude | copilot | mcp
 *
 * Usage: node agents-src/build.mjs [--check]
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SRC, "..");
const pkg = JSON.parse(readFileSync(path.join(ROOT, "packages/mcp-server/package.json"), "utf8"));
const VERSION = pkg.version;
const CHECK = process.argv.includes("--check");
const MCP_COMMAND = { command: "npx", args: ["-y", `@a11y-fixup/mcp-server@${VERSION}`] };

const read = (rel) => readFileSync(path.join(SRC, rel), "utf8").replace(/\r\n/g, "\n");

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith("[")) v = JSON.parse(v);
    meta[kv[1]] = v;
  }
  return { meta, body: text.slice(m[0].length) };
}

function render(body, ctx, depth = 0) {
  if (depth > 5) throw new Error("include depth exceeded");
  let out = body.replace(/\{\{>\s*([\w./-]+)\s*\}\}/g, (_, rel) => render(parseFrontmatter(read(rel)).body.trim(), ctx, depth + 1));
  out = out.replace(/\{\{#if (\w+)=([\w|]+)\}\}\n?([\s\S]*?)\{\{\/if\}\}\n?/g, (_, key, values, inner) => (values.split("|").includes(ctx[key]) ? inner : ""));
  return out.replace(/\n{3,}/g, "\n\n");
}

function yamlValue(v) {
  if (Array.isArray(v)) return JSON.stringify(v).replace(/","/g, "\", \"");
  return /^[\s\-?:,[\]{}#&*!|>'"%@`]|: | #|\s$/.test(v) ? JSON.stringify(v) : v;
}

function frontmatter(obj) {
  const lines = Object.entries(obj)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${yamlValue(v)}`);
  return `---\n${lines.join("\n")}\n---\n`;
}

const banner = (src) => `<!-- Generated from agents-src/${src} by agents-src/build.mjs. Do not edit; edit the source and run npm run gen. -->\n\n`;

const outputs = new Map();
const emit = (rel, content) => outputs.set(rel, content.endsWith("\n") ? content : content + "\n");

// --- Orchestrator skill (identical file for Claude Code and Copilot) -------------
{
  const { meta, body } = parseFrontmatter(read("orchestrator.md"));
  const skill = frontmatter({ name: meta.name, description: meta.description }) + "\n" + banner("orchestrator.md") + render(body, { mode: "subagents", host: "skill" }).trim();
  emit("adapters/claude-code/skills/a11y-fixup/SKILL.md", skill);
  emit("adapters/copilot/.github/skills/a11y-fixup/SKILL.md", skill);

  // Copilot custom agent @a11y-fixup: same instructions, as an agent.
  emit(
    "adapters/copilot/.github/agents/a11y-fixup.agent.md",
    frontmatter({
      name: "a11y-fixup",
      description: meta.description,
      tools: ["a11y-fixup/*", "read", "edit", "search", "runCommands", "agent"],
    }) +
      "\n" +
      banner("orchestrator.md") +
      render(body, { mode: "subagents", host: "copilot" }).trim(),
  );
}

// --- Subagents ----------------------------------------------------------------------
for (const name of ["scanner", "fixer", "verifier"]) {
  const { meta, body } = parseFrontmatter(read(`agents/${name}.md`));
  const claudeTools = meta["claude-tools"] === "inherit" ? undefined : meta["claude-tools"];
  emit(
    `adapters/claude-code/agents/${meta.name}.md`,
    frontmatter({ name: meta.name, description: meta.description, tools: claudeTools }) + "\n" + banner(`agents/${name}.md`) + render(body, { mode: "subagents", host: "claude" }).trim(),
  );
  emit(
    `adapters/copilot/.github/agents/${meta.name}.agent.md`,
    frontmatter({ name: meta.name, description: meta.description, tools: meta["copilot-tools"] }) + "\n" + banner(`agents/${name}.md`) + render(body, { mode: "subagents", host: "copilot" }).trim(),
  );
}

// --- MCP prompts (single agent) and Copilot prompt files ------------------------------
const prompts = {};
for (const name of ["fix", "scan", "report"]) {
  const { meta, body } = parseFrontmatter(read(`prompts/${name}.md`));
  prompts[name] = render(body, { mode: "single", host: "mcp" }).trim();
  emit(
    `adapters/copilot/.github/prompts/a11y-${name}.prompt.md`,
    frontmatter({ description: meta.description, agent: "a11y-fixup" }) +
      "\n" +
      banner(`prompts/${name}.md`) +
      (name === "fix"
        ? "Run the a11y-fixup pipeline (detect → plan → scan → triage → fix → verify → commit → report) for: ${input:request:what to fix, e.g. the checkout page}\n"
        : name === "scan"
          ? "Run a11y-fixup in scan-only mode (no code changes) for: ${input:request:what to scan}\n"
          : "Re-render and summarise the a11y-fixup report for run: ${input:runId:run id, or leave empty for the latest}\n"),
  );
}
emit(
  "packages/mcp-server/src/generated/prompts.ts",
  `// Generated from agents-src/prompts by agents-src/build.mjs. Do not edit; run npm run gen.\n` +
    `export const PROMPTS = ${JSON.stringify(prompts, null, 2)} as const;\n`,
);

// --- Claude Code plugin packaging -------------------------------------------------------
const description = "Find and fix accessibility issues in web (axe-core) and Windows desktop (Axe.Windows) apps: one verified, cherry-pickable commit per fix group, plus a report of what is fixed, open, and to test by hand.";
emit(
  "adapters/claude-code/.claude-plugin/plugin.json",
  JSON.stringify(
    {
      name: "a11y-fixup",
      version: VERSION,
      description,
      author: { name: "a11y-fixup contributors" },
      license: "MIT",
      keywords: ["accessibility", "a11y", "wcag", "axe-core", "axe-windows", "mcp"],
    },
    null,
    2,
  ),
);
emit("adapters/claude-code/.mcp.json", JSON.stringify({ mcpServers: { "a11y-fixup": MCP_COMMAND } }, null, 2));
emit(
  "adapters/claude-code/hooks/hooks.json",
  JSON.stringify(
    {
      description: "a11y-fixup guard (defence in depth): ask before pushing fix branches; deny raw git inside fix worktrees.",
      hooks: {
        PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [{ type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs"', timeout: 10 }] }],
      },
    },
    null,
    2,
  ),
);
emit("adapters/claude-code/hooks/guard.mjs", read("hooks/guard.mjs"));

// --- Copilot MCP registration -------------------------------------------------------------
emit("adapters/copilot/.vscode/mcp.json", JSON.stringify({ servers: { "a11y-fixup": { type: "stdio", ...MCP_COMMAND } } }, null, 2));

// --- One marketplace for every host that installs plugins ------------------------------------
emit(
  ".claude-plugin/marketplace.json",
  JSON.stringify(
    {
      name: "a11y-fixup",
      owner: { name: "a11y-fixup contributors" },
      metadata: { description },
      plugins: [{ name: "a11y-fixup", source: "./adapters/claude-code", description, version: VERSION, license: "MIT", category: "accessibility" }],
    },
    null,
    2,
  ),
);

// --- Write or check --------------------------------------------------------------------------
let drift = 0;
for (const [rel, content] of outputs) {
  const abs = path.join(ROOT, rel);
  const current = existsSync(abs) ? readFileSync(abs, "utf8").replace(/\r\n/g, "\n") : undefined;
  if (current === content) continue;
  if (CHECK) {
    console.error(`out of date: ${rel}`);
    drift++;
    continue;
  }
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
  console.log(`wrote ${rel}`);
}
if (CHECK && drift) {
  console.error(`\n${drift} generated file(s) are out of date. Run: npm run gen`);
  process.exit(1);
}
if (!CHECK) console.log(`${outputs.size} files up to date.`);

