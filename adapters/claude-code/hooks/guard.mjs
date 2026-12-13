#!/usr/bin/env node
/**
 * a11y-fixup PreToolUse guard for Claude Code (defence in depth; the MCP server
 * enforces the real guardrails).
 *
 * - Pushing an a11y-fixup branch or ref always asks the user ("ask"), every time.
 * - Raw `git commit` / `git cherry-pick` / `git reset` inside an a11y-fixup
 *   worktree is denied: commits must go through git_commit_fix so they carry
 *   trailers and stay parented on the base.
 * - A `fix(a11y):` commit typed by hand without A11y-* trailers is denied.
 *
 * Everything else passes through untouched.
 */
import { readFileSync } from "node:fs";

function respond(decision, reason) {
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }),
  );
  process.exit(0);
}

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch {
  process.exit(0);
}
if (input.tool_name !== "Bash" && input.tool_name !== "PowerShell") process.exit(0);
const command = String(input.tool_input?.command ?? "");
const cwd = String(input.cwd ?? "");
if (!/\bgit\b/.test(command)) process.exit(0);

const inWorktree = /[\\/]a11yfx[\\/]/i.test(cwd) || /[\\/]a11yfx[\\/]/i.test(command);

if (/\bgit\b[^|;&]*\bpush\b/.test(command) && /a11y-fixup/.test(command)) {
  respond("ask", "a11y-fixup: pushing a fix branch is outward-facing. Confirm with the user before every push.");
}
if (inWorktree && /\bgit\b[^|;&]*\b(commit|cherry-pick|reset|rebase|checkout|switch|merge)\b/.test(command)) {
  respond("deny", "a11y-fixup: do not run git inside a fix worktree. Use the MCP tools (verify_fix, git_commit_fix, stack_commits).");
}
if (/\bgit\b[^|;&]*\bcommit\b/.test(command) && /fix\(a11y\)/.test(command) && !/A11y-Finding:/.test(command)) {
  respond("deny", "a11y-fixup: fix(a11y) commits must carry A11y-* trailers. Use git_commit_fix.");
}
process.exit(0);
