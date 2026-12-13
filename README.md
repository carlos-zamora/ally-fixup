# a11y-fixup

An AI plugin that finds and fixes accessibility problems in **web apps** (axe-core) and
**Windows desktop apps** (Axe.Windows). It links each issue to the source code that
causes it, fixes each issue or group of related issues in **its own commit that can be
cherry-picked separately**, re-scans to check the fix, and writes a report. The report
lists every issue, the commit that fixed it, and what still needs a person: open
issues and manual tests.

The core is an **MCP server that works with any host**. Skills and subagents sit on top
of it. Claude Code and GitHub Copilot are fully supported, and other MCP hosts get
every feature in a simpler, single-agent form.

> Status: **v0.1, pre-release.** The npm packages are not published yet; see
> [Development](#development) to run it from this repository. The design is in
> [docs/architecture.md](docs/architecture.md).

```
Detect → Triage → Map to source → Fix → Verify → Commit → Report
```

## What you get

- **Small, reviewable commits.** One commit per fix group (rule × component), each
  parented on the base commit, so any one of them cherry-picks cleanly on its own.
  `check_cherry_pick` proves it for every commit. Each commit carries trailers:

  ```
  fix(a11y): give IconButton an accessible name

  Icon-only buttons rendered without text or aria-label. Use the
  existing `label` prop as aria-label and mark the SVG aria-hidden.

  A11y-Finding: FG-03 (24 findings)
  A11y-Rule: axe-core/button-name
  WCAG: 4.1.2
  A11y-Tool: axe-core 4.14.1
  A11y-Run: 2026-12-11-01
  ```

- **A local branch** `a11y-fixup/<run-id>` with all fixes stacked, plus a ref per fix,
  `refs/a11y-fixup/<run-id>/<group>`. Your current branch and working tree are never
  touched, and nothing is pushed unless you ask, every time.
- **Verified fixes.** Each web fix is re-scanned on its own (base + that one change)
  against a single hot-reloading dev server. Windows fixes are rebuilt and re-scanned
  on their own up to 10 groups, then on the combined branch. The report says which
  check each fix got.
- **An honest report** in `.a11y-fixup/runs/<run-id>/`: `report.md` (for people and PR
  descriptions), `report.json`, and `report.sarif` (GitHub code scanning, IDEs). Every
  finding ends in exactly one status: `fixed-verified`, `fixed-unverified`,
  `needs-review`, `needs-manual`, `false-positive` or `deferred`. There is always a
  **Test by hand** checklist, because automated rules find only part of all
  accessibility problems. Windows runs also produce `.a11ytest` files that open in
  [Accessibility Insights for Windows](https://accessibilityinsights.io/downloads/).

## Install

Requirements: Node.js ≥ 20.19, git, and for web scans Playwright's Chromium
(`npx playwright install chromium`). Windows scans need Windows 10/11 with an
interactive desktop, at the same privilege level as the app under test.

| Host | How |
|---|---|
| **Claude Code** | `claude plugin marketplace add carlos-zamora/ally-fixup`, then `claude plugin install a11y-fixup@a11y-fixup` |
| **GitHub Copilot CLI** | `copilot plugin marketplace add carlos-zamora/ally-fixup`, then install `a11y-fixup` |
| **VS Code (Copilot agent mode)** | Copy `adapters/copilot/.github/` and `adapters/copilot/.vscode/mcp.json` into your repository |
| **Any other MCP host** | Register the stdio server `npx -y @a11y-fixup/mcp-server` and use its `fix`, `scan` and `report` prompts |

On Windows, npm installs the signed sidecar for your CPU (`@a11y-fixup/win32-x64` or
`@a11y-fixup/win32-arm64`) automatically. Non-Windows machines download nothing extra.

## Use

Just ask: *"Fix the accessibility issues on the checkout page."* The agent works out
the stack, shows a short scan plan and waits for one confirmation, scans, shows a
grouped triage, and then fixes, verifies and commits each group, streaming one line
per group. It shows visual changes (colours, sizes) as a preview before committing,
flags content it wrote (alt text, names) for review, and asks before pushing or
opening a PR.

| | Claude Code | GitHub Copilot | Other MCP hosts |
|---|---|---|---|
| Fix | `/a11y-fixup` | `@a11y-fixup`, or `/a11y-fix` | prompt `fix` |
| Scan only, no changes | `/a11y-fixup scan` | `/a11y-scan` | prompt `scan` |
| Report for an earlier run | `/a11y-fixup report <run-id>` | `/a11y-report` | prompt `report` |

Login for protected routes: give the **names** of environment variables
(`A11Y_USER`, `A11Y_PASS`) or a Playwright `storageState` file. Never paste passwords
into the chat.

## Configuration

Optional `a11y-fixup.config.json` at the repository root (comments allowed). Every
setting has a default, any setting can be overridden for one run in chat ("verify
every fix on its own this time"), and the report records the effective settings.
JSON Schema: [`packages/mcp-server/schemas/config.schema.json`](packages/mcp-server/schemas/config.schema.json).

```jsonc
{
  "grouping": {
    "strategy": "rule-component",      // rule-component (default) | rule-file
    "maxFilesPerGroup": 5,
    "maxChangedLinesPerGroup": 150
  },
  "verify": {
    "mode": "auto",                    // auto (default) | isolated | integration
    "windowsIsolatedMaxGroups": 10,    // auto: isolated Windows checks up to this many groups
    "finalFullScan": true,
    "reloadWaitMs": 1500               // wait for hot reload before re-scanning
  },
  "scan": { "wcagLevel": "AA", "includeBestPractices": true, "screenshots": false, "browser": "chromium" },
  "locate": { "minConfidence": 0.6 },  // below this, the agent confirms the source by reading code
  "checks": { "commands": { "test": "npm run test:unit" }, "timeoutMs": 600000 },
  "windowsSidecarPath": null           // use an enterprise-built sidecar instead of the npm one
}
```

## MCP tools

All tools take and return JSON. Large payloads (raw scanner output, logs,
screenshots) go to the run store, and tools return references to them.

| Tool | Purpose |
|---|---|
| `detect_project` | Stack, start command, routes / windows, a11y linters, project checks |
| `start_run` | Optional: start a run with per-run setting overrides |
| `launch_target` / `stop_target` | Dev server (URL the server prints wins), URL, built-in static server, or Windows exe / AUMID |
| `scan_web` / `scan_windows` / `scan_static` | axe-core via Playwright, Axe.Windows via the sidecar, project ESLint a11y plugins |
| `normalize_findings` | Unified findings with stable fingerprints |
| `group_findings` | Source mapping + rule × component groups, classed auto / assisted / manual |
| `locate_source` | Ranked `{file, line, confidence, evidence}` for one finding |
| `get_fix_group` | Everything a fixer needs for one group (scanned content marked as untrusted data) |
| `record_decision` | Statuses with reasons, notes, confirmed sources, dependencies, merges, preview approvals |
| `prepare_fix_worktree` | A git worktree at the base (+ declared dependencies) for one group |
| `verify_fix` | Re-scan: `group` (isolated), `integration`, or `final` (full scan, regressions) |
| `run_project_checks` | The project's build / lint / typecheck / test in the worktree; failures that also happen on the base are marked pre-existing |
| `git_commit_fix` | One commit with trailers, parented on the base; refuses unapproved visual changes and oversize diffs |
| `stack_commits` / `check_cherry_pick` | Integration branch; proof that each commit applies to the base on its own |
| `render_report` / `get_run` / `cleanup_run` | Report files, run state, worktree clean-up |

`start_run`, `stop_target`, `get_fix_group`, `record_decision`, `get_run` and
`cleanup_run` go beyond the tool list in the architecture doc. They hold the run
state the model needs, and the judgements it records, so that guarantees like "every
finding ends in exactly one status" hold.

## Development

```sh
npm install
npx playwright install chromium
npm run build            # generate host adapters, compile TypeScript, emit JSON Schemas
npm test                 # unit + git-safety property tests + web end-to-end (real Chromium)
npm run build:sidecar    # Windows: publish the .NET 10 sidecar into packages/win32-<arch>/bin
npm run test:e2e:windows # Windows: end-to-end on the WPF fixture (opens real windows)
npm run licenses         # licence policy: no GPL/AGPL in anything we ship
```

In Windows Terminal, these commands are also snippets (from `.wt.json`) in the
Snippets pane when you open a tab in this folder.

To try the server from a checkout in any MCP host, register
`node <repo>/packages/mcp-server/dist/index.js` as a stdio server. In Claude Code you
can also load the plugin directly with `claude --plugin-dir adapters/claude-code`
after pointing its `.mcp.json` at your local build. For Windows scans, set
`A11Y_FIXUP_WIN_SIDECAR` to the sidecar exe (or run `npm run build:sidecar`).

| Path | What |
|---|---|
| `packages/mcp-server/` | TypeScript MCP server: tools, prompts, schemas, run store, git wrapper, report renderers |
| `packages/engine-web/` | Playwright + axe-core runner and in-page source hints (React, Vue, Angular, Svelte) |
| `packages/engine-windows/` | .NET 10 sidecar: Axe.Windows + FlaUI over JSON-RPC ([PROTOCOL.md](packages/engine-windows/PROTOCOL.md)) |
| `packages/win32-x64/`, `packages/win32-arm64/` | Platform npm packages for the signed sidecar exe (not npm workspaces) |
| `agents-src/` | **Single source** for the skill, subagents, prompts and hook |
| `adapters/` | Generated Claude Code plugin and Copilot files (`npm run gen`; do not edit by hand) |
| `fixtures/` | Deliberately inaccessible apps: plain HTML, React, WPF, WinForms |
| `.github/workflows/` | CI, and the release pipeline (Azure Artifact Signing, npm provenance, SBOM) |

## Known limitations (v0.1)

- **Source maps** (§4.6) are not used yet. Web mapping relies on framework dev metadata
  (React `_debugSource` / `_debugStack`, Vue `__file`, Angular `ng.getOwningComponent`,
  Svelte `__svelte_meta`) and on attribute, text and markup search. Run dev builds.
- `verify.webVerifyServers` > 1 (parallel verify servers) is accepted but not
  implemented. Web fixes are verified one at a time against a single server.
- `scan_static` uses a11y lint plugins the project already has. It does not add them.
- There is no AxeWindowsCLI fallback yet. Windows scanning needs the sidecar.
- Windows verification launches the app's Debug build output, so the scanned exe
  must be a build output inside the repository.
- The Copilot agent and prompt frontmatter (`tools`, `agent`) follows the current VS
  Code documentation. Re-check it when VS Code changes its custom-agent format.
- Coverage: automated rules find only part of all accessibility problems (about 57% of
  issues by volume for axe-core, fewer by WCAG criteria). a11y-fixup produces
  evidence, not a conformance claim.

## Licence

[MIT](LICENSE). Dependencies are permissive, or weak copyleft used unmodified
(axe-core, MPL-2.0). CI enforces this with `npm run licenses`.
