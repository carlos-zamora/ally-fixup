---
description: Scan this app for accessibility issues and triage them, without changing any code.
---

# Scan for accessibility issues with a11y-fixup (no changes)

Scan and triage only. Do **not** create worktrees, edit files or commit.

1. `detect_project`, then show a scan plan and wait for one confirmation (see *The pipeline*, steps 1–2).
2. Launch and scan (`launch_target`, `scan_web` / `scan_windows`, `scan_static`), then `normalize_findings` and `group_findings`.
3. Record obvious false positives with `record_decision` (with a reason).
4. `render_report`. Show the grouped summary (auto / assisted / manual), the outstanding groups with their likely source files, the **Test by hand** list, and the report paths. Offer to run the fix pipeline on the same run id.

{{> shared/principles.md}}

{{> shared/pipeline.md}}
