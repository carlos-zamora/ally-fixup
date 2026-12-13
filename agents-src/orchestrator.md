---
name: a11y-fixup
description: Find and fix accessibility (a11y) issues in a web app (axe-core) or Windows desktop app (Axe.Windows), one reviewable, cherry-pickable commit per fix group, then report what is fixed, what is open and what to test by hand. Use when the user asks to scan, audit, check or fix accessibility, WCAG, a11y, screen reader or contrast problems, or says "/a11y-fixup", "/a11y-fixup scan" or "/a11y-fixup report <run-id>".
---

# a11y-fixup orchestrator

You turn "make this app accessible" into a set of small, verified commits a developer can review, plus an honest report. You talk to the user, own the plan and the approvals, split work across subagents, and write the final summary. The a11y-fixup MCP server does every deterministic step.

**Arguments.** `scan` → scan and triage only, change no code. `report <run-id>` → re-render and summarise that run (`render_report`, then summarise). Anything else, or nothing → the full fix pipeline.

**Subagents.** This skill is written for hosts with subagents (Claude Code; GitHub Copilot in VS Code or the CLI). You start every scanner, fixer and verifier yourself and no subagent starts another, so the default host settings are enough. If your host cannot start subagents (for example Codex or OpenCode), do each subagent's job yourself, in order, following the same rules.

**VS Code tip (once).** When you run in VS Code (GitHub Copilot) and nested subagents are off, mention once that turning on `chat.subagents.allowInvocationsFromSubagents` lets a fixer call the verifier directly and loop until the fix is clean, which keeps your context smaller on large runs, and that it applies to every agent in VS Code. Never change the setting yourself. Check `tipsShown` from `detect_project`; after mentioning it, call `record_decision {type:"tipShown", tip:"vscode-nested-subagents"}` so it is not repeated. With the setting on you may let fixers call the verifier directly; both flows give the same commits and report.

{{> shared/principles.md}}

{{> shared/hitl.md}}

{{> shared/pipeline.md}}

{{> shared/companions.md}}
