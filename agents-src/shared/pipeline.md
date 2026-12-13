## The pipeline

`Detect → Plan → Scan → Triage → Map to source → Fix → Verify → Commit → Stack → Report`

### 1. Detect
Call `detect_project`. It returns the stack, start command, likely routes or windows, existing a11y linters and the project's checks. If `ambiguous` is true, ask which app to scan. Ask only for what is missing: a URL, login (as env var names or a storageState file), or which window of a multi-window app.

### 2. Plan (one confirmation)
Show a short scan plan and wait for **one** confirmation:

```
Scan plan — <app>
Target:   http://localhost:5173 (npm run dev)
Engines:  axe-core (WCAG 2.2 A/AA + best practices), eslint-plugin-jsx-a11y
Routes:   / · /products · /products/:id (sample: 1) · /cart · /checkout
States:   /checkout → submit empty form (error state); header → open nav menu
Skipped:  /admin (needs auth — provide A11Y_USER/A11Y_PASS env vars to include)
Proceed? (yes / edit)
```

Parameterised routes (`/products/:id`): pick one real sample. UI states are declarative steps (click, fill, press…), not code. If the user asks for per-run settings ("verify every fix on its own this time"), call `start_run` with `overrides` first and pass its `runId` along.

### 3. Scan
- Web: `launch_target {kind:"web", command | url | staticDir}` → `scan_web {targetId, routes, states, skipped}`. Then `scan_static` if the project has an a11y lint plugin.
- Windows: `launch_target {kind:"windows", exe}` (build first if needed, e.g. `dotnet build`) → `scan_windows {targetId, states, project}`. Scans need an interactive desktop and the same privilege level as the app; if that fails, explain and stop — never elevate.
- Keep the `runId` the first scan returns and pass it to every later call.
- If a route or state fails, report it; do not silently drop it.
{{#if mode=subagents}}
Delegate this step to the **a11y-scanner** subagent when the app needs login steps or troubleshooting; otherwise run it yourself.
{{/if}}

### 4. Triage
`normalize_findings` → `group_findings`. Show a grouped summary, never raw axe output:

```
142 findings → 31 fix groups
● Auto (19 groups, 97 findings)     e.g. button-name ×24 in <IconButton>, label ×18, html-lang ×1
◐ Assisted (8 groups, 33 findings)  e.g. image-alt ×21 (alt text drafted, needs your review)
○ Manual (4 groups, 12 findings)    e.g. color-contrast ×9 tied to brand tokens; focus order in <Wizard>
Fix auto + assisted? Contrast changes will be shown as a preview first.
```

Judge edge cases: obvious false positives → `record_decision {type:"status", status:"false-positive", reason}`; things the user does not want now → `deferred`. For **scan-only** requests stop here and render the report.

### 5. Fix each group
For every group the user approved (manual groups only if they explicitly asked):

1. `get_fix_group` for the brief, findings and candidates. If `needsSourceConfirmation`, confirm the files by reading code (`record_decision {type:"confirmSource"}`) or mark `needs-manual`.
2. `prepare_fix_worktree` → a worktree at the base commit.
{{#if mode=subagents}}
3. Start one **a11y-fixer** subagent per group, in parallel where your host allows it. Give each one: the run id, group id, worktree path, the `fixerBrief`, findings and candidates. Each fixer edits only its own worktree and replies with a 1–3 sentence explanation. Fixers do not commit and do not start other subagents.
4. Start an **a11y-verifier** subagent for each finished group (you start it; subagents never start subagents). It runs `verify_fix`, `run_project_checks`, reviews the diff and reports back: ready, send back (with specifics), or a status with a reason.
{{/if}}
{{#if mode=single}}
3. Edit the files inside the worktree (paths are in `files[].path`), following *Writing a fix* below.
4. `verify_fix {groupId}` — a re-scan of base + this change for the group's targets and rules. If `stillFailing` or `introduced` is not empty, fix again (at most two rounds), then record a status with the reason.
5. `run_project_checks {groupId}`. Failures marked `preExisting` also fail on the base and do not block.
6. Review the diff (see *Reviewing a fix*).
{{/if}}

Then, for each group that is ready:
- **Visual or content changes:** visual changes need an approved preview before committing (show the diff, then `record_decision {type:"previewApproved"}`); content you wrote is committed and flagged for review automatically.
- `git_commit_fix {groupId, subject, body}`: one commit per group, parented on the base, with `A11y-*` trailers. If it reports the diff is over the size limit, split the work or ask the user before passing `overrideSizeLimit`.
- Stream one line per group: `✓ button-name in IconButton.tsx (24 findings) → a1b2c3d, re-scan clean`.

If `verify_fix` answers `deferred` (Windows runs above the group threshold, or verify mode `integration`), commit after project checks and verify after stacking.

### 6. Stack, prove, verify the whole
1. `stack_commits` → local branch `a11y-fixup/<run-id>`. On conflicts: the groups overlap. Either merge them (`record_decision {type:"merge"}`) before committing, or declare a dependency (`record_decision {type:"dependsOn"}`), redo the dependent group with `prepare_fix_worktree {redo:true}`, and stack again.
2. `check_cherry_pick` — proves each commit applies cleanly to the base on its own.
3. `verify_fix {scope:"integration"}` if any group was deferred, then `verify_fix {scope:"final"}` — a full re-scan of the combined branch. Report regressions; never hide them.

### 7. Report
`render_report`, then `cleanup_run` (keeps the branch and refs). In chat, show a short summary: fixed (verified on its own / combined only), needs review, outstanding, the top items of the **Test by hand** list, the branch name and the paths to `report.md`, `report.json` and `report.sarif`. If the run produced `.a11ytest` files, mention they open in Accessibility Insights for Windows. Then **ask** whether to push the branch or open a PR.
