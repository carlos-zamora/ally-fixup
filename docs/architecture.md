# a11y-fixup: Architecture

| | |
|---|---|
| **Status** | Draft |
| **Date** | 2026-12-11 |
| **Owner** | _TBD_ |
| **Reviewers** | _TBD_ |
| **Doc type** | Architecture / design doc |

> **Summary.** a11y-fixup is an AI plugin for finding and fixing accessibility problems. It scans a web app with **axe-core** or a Windows desktop app with **axe-windows**. It links each issue to the source code that causes it, fixes each issue (or group of related issues) in its own commit that can be cherry-picked separately, re-scans to check the fix, and writes a report. The report lists every issue, the commit that fixed it, and what still needs a person: open issues and manual tests. The core is an **MCP server that works with any host**. Skills and subagents are built on top of it. Claude Code and GitHub Copilot are both supported fully, and other MCP hosts still get every feature in a simpler form.

---

## Table of contents

1. [Overview](#1-overview)
2. [Problem and scope](#2-problem-and-scope)
3. [Desired UX](#3-desired-ux)
4. [Solution and architecture: who does what](#4-solution-and-architecture-who-does-what)
5. [Dependencies and alternatives](#5-dependencies-and-alternatives)
6. [Potential issues and risks](#6-potential-issues-and-risks)
7. [Security and privacy](#7-security-and-privacy)
8. [Testing the plugin itself](#8-testing-the-plugin-itself)
9. [Future improvements](#9-future-improvements)
10. [Additional considerations](#10-additional-considerations)
11. [Decisions and open questions](#11-decisions-and-open-questions)
12. [Glossary](#12-glossary)
13. [References](#13-references)

---

## 1. Overview

a11y-fixup turns "make this app accessible" into a set of changes a developer can review. A run goes through seven steps:

```
Detect → Triage → Map to source → Fix → Verify → Commit → Report
```

| Step | What happens | Owner |
|---|---|---|
| **Detect** | Start or attach to the target app and run the scanners on the routes and windows in the scan plan | MCP server (deterministic) |
| **Triage** | Remove duplicates, group findings by rule and component, sort them by impact, and sort them into _auto_, _assisted_ and _manual_ | MCP server groups; LLM judges edge cases |
| **Map to source** | Find the file and line that produce each runtime element (DOM node or UI Automation element) | MCP server finds candidates; LLM confirms |
| **Fix** | Write the smallest change that fixes the code | LLM (fixer subagent) |
| **Verify** | Re-scan the affected element or rule, then run the project's own build, lint and tests | MCP server |
| **Commit** | Make one commit per fix group, with commit trailers, and prove each one cherry-picks cleanly onto the base | MCP server |
| **Report** | Write Markdown (for people), JSON and SARIF (for machines) linking findings → commits → open items → manual tests | MCP server renders; LLM writes the summary |

```mermaid
flowchart LR
    Dev([Developer])
    subgraph Host["AI host (Claude Code · GitHub Copilot · other MCP host)"]
        Orch["Orchestrator<br/>(skill / custom agent / MCP prompt)"]
        Sub["Subagents<br/>scanner · fixer · verifier"]
    end
    subgraph Core["a11y-fixup MCP server (Node/TS)"]
        Tools["Tools: detect · scan · locate · verify · git · report"]
        Store[("Run store<br/>.a11y-fixup/runs/&lt;id&gt;")]
    end
    Web["Web engine<br/>Playwright + axe-core"]
    Win["Windows sidecar (.NET)<br/>Axe.Windows + FlaUI"]
    App["Target app<br/>(dev server / .exe)"]
    Repo[("Git repo")]

    Dev <-->|chat, approvals| Orch
    Orch --> Sub
    Orch <-->|MCP| Tools
    Sub <-->|MCP| Tools
    Tools --> Web --> App
    Tools --> Win --> App
    Tools <--> Repo
    Tools <--> Store
    Sub -->|edits files| Repo
```

---

## 2. Problem and scope

### 2.1 Problem

- Accessibility findings are easy to produce and hard to act on. A typical axe run returns dozens to hundreds of violations that point at **runtime** elements (CSS selectors, UI Automation paths). They do not point at the **source** line that has to change.
- Fixes are often done as one big "a11y cleanup" PR. Big PRs are hard to review, hard to revert one piece of, and hard to backport. Teams want **small, separate, cherry-pickable** changes, each tied to a rule and a WCAG success criterion.
- Automated tools cover only part of WCAG. Deque puts axe-core at about 57% of issues by volume. A tool that says "0 violations = accessible" does harm. The output has to say clearly what is **still unchecked** and what a person must test.
- Windows desktop apps are poorly served. Tooling around axe-windows is thin, and the old way of driving desktop UIs (WinAppDriver) is no longer maintained.

### 2.2 In scope (v1)

| Platform | Frameworks | Engine |
|---|---|---|
| **Web** | Anything that renders a DOM: React, Angular, Vue, Svelte, plain HTML, Razor/Blazor, and the renderer side of Electron and WebView2 | axe-core via Playwright |
| **Windows desktop** | WPF, WinForms, WinUI 3 / UWP, Win32 (anything exposed through UI Automation) | Axe.Windows via a .NET sidecar |

Also in scope:
- Scanning several routes or windows, plus **UI states** described in a scan plan (open a dialog, show a form's error state, expand a menu).
- Mapping findings to source for common stacks (Section 4.6).
- One commit per fix group, cherry-pickable, with machine-readable trailers.
- Reports in Markdown, JSON and SARIF 2.1.0.
- Running in Claude Code, GitHub Copilot (VS Code agent mode and Copilot CLI) and any MCP-compliant host.

### 2.3 Out of scope (v1)

- Native iOS and Android apps (see [Future improvements](#9-future-improvements)).
- PDFs, Office documents, video captions.
- Formal WCAG conformance claims or VPAT/ACR authoring. We produce evidence, not certification.
- Pushing branches, opening PRs or filing issues **without the user asking each time**.
- Redesigns (new colour palettes, different information architecture). We flag these; we do not do them.

### 2.4 Goals and non-goals

**Goals**
1. Go from a single request to a reviewed, committed set of fixes with as few questions as possible.
2. Every commit applies **on its own** to the base branch.
3. Every finding ends in exactly one status, and nothing is silently dropped.
4. Every feature works in Claude Code **and** GitHub Copilot. Claude-only features are optional extras.

**Non-goals**
- Replacing manual audits or testing with assistive technology.
- Being a general-purpose UI test runner.

### 2.5 Success metrics

| Metric | Target (v1) |
|---|---|
| Findings auto-fixed and **verified** by re-scan (in the auto class) | ≥ 80% |
| Fix commits that cherry-pick cleanly onto the base on their own | 100% (or a declared dependency) |
| Fix commits later reverted for regressions (false-fix rate) | < 5% |
| Findings with a confident source mapping | ≥ 85% web, ≥ 70% Windows |
| Wall-clock time to report for a medium app (≈20 routes, ≈150 findings) | < 20 min |

---

## 3. Desired UX

This is an **AI plugin**, so the UX is a conversation with a few clear decision points. It is not a CLI with flags. The agent infers what it can, asks only what it cannot infer, and keeps the developer in charge of every lasting or outward-facing action.

### 3.1 Entry points (all hosts)

| Entry point | Claude Code | GitHub Copilot | Other MCP hosts |
|---|---|---|---|
| Natural language ("fix the a11y issues on the checkout page") | Skill auto-triggers | Skill / custom agent auto-selected | Model picks the MCP tools |
| Explicit command | `/a11y-fixup` (plugin skill) | `@a11y-fixup` custom agent, or the MCP prompt `/mcp.a11y-fixup.fix` | MCP prompt `fix` |
| Scan only, no changes | `/a11y-fixup scan` | MCP prompt `scan` | MCP prompt `scan` |
| Re-run the report for an earlier run | `/a11y-fixup report <run-id>` | MCP prompt `report` | MCP prompt `report` |

The **MCP prompts** (`fix`, `scan`, `report`) are the entry points every host shares. Skills and custom agents wrap them with richer orchestration where the host supports it.

### 3.2 Conversation flow

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant A as Agent (orchestrator)
    participant M as a11y-fixup MCP
    Dev->>A: "Fix the accessibility issues in this app"
    A->>M: detect_project()
    M-->>A: {type: vite-react, start: "npm run dev", routes: [...]}
    A->>Dev: Scan plan (routes, states, engines) — OK?
    Dev->>A: Yes, skip /admin
    A->>M: scan_web(plan)
    M-->>A: 142 findings → 31 fix groups
    A->>Dev: Triage summary (auto / assisted / manual). Fix all auto + assisted?
    Dev->>A: Yes, but show me contrast changes first
    loop each fix group (parallel subagents where supported)
        A->>M: locate_source / prepare_fix_worktree
        A->>A: fixer edits files
        A->>M: verify_fix → git_commit_fix
    end
    A->>M: check_cherry_pick, render_report
    A->>Dev: Report + branch name. Push / open PR? (asks, never assumes)
```

**Step by step:**

1. **Detect.** The agent works out the stack, the start command and the likely routes or windows (from the router config, sitemap, `App.xaml`, or the `.csproj` output). It asks only for what is missing: a URL, login credentials (taken as environment variable names, never pasted values), or which window of a multi-window app to scan.
2. **Plan.** It shows a short scan plan and waits for **one** confirmation:
   ```
   Scan plan — run 2026-12-11-01
   Target:   http://localhost:5173 (npm run dev)
   Engines:  axe-core 4.x (WCAG 2.2 A/AA + best-practices), eslint-plugin-jsx-a11y
   Routes:   / · /products · /products/:id (sample: 1) · /cart · /checkout
   States:   /checkout → submit empty form (error state); header → open nav menu
   Skipped:  /admin (needs auth — provide A11Y_USER/A11Y_PASS env vars to include)
   Proceed? (yes / edit)
   ```
3. **Triage.** It groups and sorts the findings. It does not dump raw axe output:
   ```
   142 findings → 31 fix groups
   ● Auto (19 groups, 97 findings)     e.g. button-name ×24 in <IconButton>, label ×18, html-lang ×1
   ◐ Assisted (8 groups, 33 findings)  e.g. image-alt ×21 (alt text drafted, needs your review)
   ○ Manual (4 groups, 12 findings)    e.g. color-contrast ×9 tied to brand tokens; focus order in <Wizard>
   Fix auto + assisted? Contrast changes will be shown as a preview first.
   ```
4. **Fix.** Progress is streamed one line per group: `✓ button-name in IconButton.tsx (24 findings) → a1b2c3d, re-scan clean`. Visual changes (colour, size, spacing) and LLM-written content (alt text, labels) are **shown before they are committed** when the user asked for that, and are always marked `needs-review`.
5. **Report.** It shows a short summary in chat and the paths to `report.md`, `report.json` and `report.sarif`. It names the branch and **asks** before pushing or opening a PR.

### 3.3 Human-in-the-loop rules

| Action | Default behaviour |
|---|---|
| Starting the target app / opening a browser | Shown in the plan; plan approval covers it |
| Editing files and committing on a new local branch | Covered by "fix" approval; never touches the user's current branch |
| Visual changes (colour tokens, sizes, focus styles) | Preview the diff first; the user approves each group or "all of this kind" |
| Content the LLM wrote (alt text, accessible names) | Committed with `A11y-Review: content`; listed under "needs review" |
| Pushing, opening a PR, filing issues, posting comments | **Always asks, every time** |
| Changing shared design-system packages | Flagged as manual with a suggested change; not auto-applied |

### 3.4 Sample report excerpt

```markdown
## Fixed
| Finding group | Rule (WCAG) | Impact | Where | Commit | Status |
|---|---|---|---|---|---|
| FG-03 | button-name (4.1.2) | critical | src/components/IconButton.tsx:14 | `a1b2c3d` | fixed-verified |
| FG-07 | label (1.3.1, 4.1.2) | critical | src/pages/Checkout/AddressForm.tsx | `d4e5f6a` | fixed-verified |
| FG-11 | image-alt (1.1.1) | critical | src/components/ProductCard.tsx:31 | `0b9c8d7` | fixed-unverified · needs content review |
| FG-W2 | Name property not empty (4.1.2) | — | MainWindow.xaml:88 (`SaveButton`) | `77aa1e2` | fixed-verified |

## Outstanding
| Finding group | Rule | Why not fixed | Suggested next step |
|---|---|---|---|
| FG-21 | color-contrast ×9 | Uses brand token `--brand-300`; fixing it changes the design system | Design review of `tokens/colors.ts`; suggested value `#5A55D6` (4.6:1) |
| FG-24 | focus-order (manual) | Wizard focus logic spans 3 components | Manual fix; see notes |

## Test by hand
- [ ] Checkout form with NVDA + Firefox and Narrator + Edge: error messages announced on submit (FG-07)
- [ ] Keyboard only: tab through header nav, open/close menu with Esc (FG-03, FG-14)
- [ ] 400% zoom / 320 CSS px reflow on /products
- [ ] Windows High Contrast / forced-colors on MainWindow
- [ ] Areas no automated rule covers: captions, reading order, cognitive load

## Inspect in Accessibility Insights
Windows scan results can be opened in Accessibility Insights for Windows (File → Open).
Don't have it? Download: https://accessibilityinsights.io/downloads/
- FG-W2: artifacts/MainWindow-2026-12-11-01.a11ytest
For the web checklist above, Accessibility Insights for Web → Assessment walks you through each check.
```

---

## 4. Solution and architecture: who does what

### 4.1 Guiding principle

> **Deterministic work goes in tools. Judgment goes in the model.**
> Anything that must be correct every time (launching apps, scanning, git, verifying, rendering the report) is an MCP tool with a typed input and output. The LLM decides what to fix and how, writes the code change and words the summary. It never runs raw git or parses scanner output itself.

This split is what makes the plugin **work with any host**. Any agent that can call MCP tools can run the full pipeline. Hosts with richer features (skills, subagents, hooks) just run it better.

### 4.2 Component view

```mermaid
flowchart TB
    subgraph HostLayer["Host adapters (thin)"]
        CC["Claude Code plugin<br/>.claude-plugin/plugin.json · skills/ · agents/ · hooks/"]
        GH["GitHub Copilot<br/>.github/agents/*.agent.md · .github/skills/ · .github/prompts/ · mcp.json"]
        GEN["Generic MCP host<br/>MCP prompts only"]
    end

    subgraph Agent["Judgment layer (LLM, defined in Agent Skills / agent files)"]
        O["Orchestrator skill: a11y-fixup"]
        S["scanner subagent"]
        F["fixer subagent ×N"]
        V["verifier/reviewer subagent"]
    end

    subgraph MCP["a11y-fixup MCP server (TypeScript, stdio)"]
        D["detect_project · launch_target"]
        SC["scan_web · scan_windows · scan_static"]
        N["normalize_findings · group_findings"]
        L["locate_source"]
        VF["verify_fix · run_project_checks"]
        G["prepare_fix_worktree · git_commit_fix · stack_commits · check_cherry_pick"]
        R["render_report"]
        P["MCP prompts: fix · scan · report"]
        RS[("Run store (JSON)")]
    end

    subgraph Engines
        PW["Playwright + @axe-core/playwright"]
        LINT["Static linters (eslint-plugin-jsx-a11y, …)"]
        WS["a11y-fixup-win (.NET 10 LTS)<br/>Axe.Windows + FlaUI"]
    end

    CC --> O
    GH --> O
    GEN --> P
    O --> S & F & V
    S & F & V & O --> MCP
    SC --> PW & LINT & WS
```

### 4.3 Responsibilities

| Component | Owns | Does **not** own |
|---|---|---|
| **Orchestrator skill** (`a11y-fixup`) | Talking to the user, the scan plan, approvals, splitting work across subagents, the final summary | Scanning, git, parsing scanner output |
| **scanner subagent** | Running the scan plan, handling app start failures and login steps, asking the user when stuck | Fixing |
| **fixer subagent** (one per fix group, isolated context) | Reading the mapped source, writing the smallest correct change in its own worktree, explaining it in 1–3 sentences | Committing, choosing which groups to fix, touching files outside its group |
| **verifier/reviewer subagent** | Checking the diff for regressions (visual, behavioural, i18n), confirming the re-scan is clean, setting the final status | Writing fixes (it can send work back to the fixer) |
| **MCP server** | Every deterministic step, run state, schemas, git safety, rendering the report | Deciding what to fix |
| **Windows sidecar** | UI Automation tree access, Axe.Windows scans, FlaUI navigation between UI states, screenshots | Anything outside Windows |
| **Host adapters** | Packaging: manifests, agent and skill files, MCP registration | Logic (adapters stay thin and mostly generated) |

### 4.4 MCP tool surface

All tools take and return JSON that matches published JSON Schemas. Large payloads (raw axe results, screenshots) are written to the run store, and the tool returns a reference to them. This keeps model context small.

| Tool | Input (abridged) | Output (abridged) |
|---|---|---|
| `detect_project` | `root` | stack, start command, candidate routes/windows, existing linters, test command |
| `launch_target` | start command or URL / exe path + args, readiness probe | target handle, URL / window handle |
| `scan_web` | target, routes, states (Playwright steps), ruleset (WCAG level/tags) | `runId`, finding count, store ref |
| `scan_windows` | exe or process / window handle, states (FlaUI steps) | `runId`, finding count, store ref, `.a11ytest` paths |
| `scan_static` | paths, linters | findings (already mapped to source) |
| `normalize_findings` | store refs | unified `Finding[]` (dedup by fingerprint) |
| `group_findings` | `runId`, grouping strategy | `FixGroup[]` with class: auto / assisted / manual |
| `locate_source` | finding id | ranked source candidates `{file, line, confidence, evidence}` |
| `prepare_fix_worktree` | fix group id | worktree path checked out at the base commit |
| `verify_fix` | fix group id, worktree | re-scan result for the affected targets + rules |
| `run_project_checks` | worktree, checks (build, lint, test) | pass/fail + logs ref |
| `git_commit_fix` | fix group id, worktree, message | commit SHA (parent = base) |
| `stack_commits` | `runId` | integration branch `a11y-fixup/<run-id>` + SHA map |
| `check_cherry_pick` | `runId` | per commit: applies cleanly to the base on its own? conflicts with? |
| `render_report` | `runId`, formats | paths to `report.md`, `report.json`, `report.sarif` |

**MCP prompts**: `fix`, `scan`, `report`. Each is a complete instruction set for running the pipeline with **one agent**. Hosts without skills or subagents use these. They are generated from the same source as the orchestrator skill so the two never drift apart.

### 4.5 Data model

```ts
type Finding = {
  id: string;                 // stable fingerprint: hash(tool, ruleId, normalizedTarget, routeOrWindow)
  tool: "axe-core" | "axe-windows" | "eslint-jsx-a11y" | string;
  ruleId: string;             // e.g. "button-name"
  wcag: string[];             // e.g. ["4.1.2"]
  impact?: "minor" | "moderate" | "serious" | "critical";
  location: {                 // runtime location
    route?: string; window?: string; state?: string;
    selector?: string;        // web
    uiaPath?: string; automationId?: string; name?: string; controlType?: string; // windows
    snippet?: string;         // treated as untrusted data (see §6)
    screenshotRef?: string;
  };
  sourceCandidates: { file: string; line?: number; confidence: number; evidence: string }[];
  helpUrl?: string;
};

type FixGroup = {
  id: string;                  // "FG-03"
  ruleId: string; files: string[]; findingIds: string[];
  class: "auto" | "assisted" | "manual";
  dependsOn?: string[];        // set only when separation is impossible
};

type FixCommit = {
  groupId: string; standaloneSha: string; integrationSha: string;
  cherryPickClean: boolean;
  verifiedIn?: "isolated" | "integration";   // see §4.8
};

type Status =
  | "fixed-verified"      // re-scan clean + project checks pass
  | "fixed-unverified"    // committed, but re-scan could not confirm (e.g. state not reproducible)
  | "needs-review"        // LLM-written content or visual change awaiting a person
  | "needs-manual"        // outside safe automation
  | "false-positive"      // with justification
  | "deferred";           // the user chose not to fix now
```

### 4.6 Mapping runtime elements to source

This is the hardest deterministic step. `locate_source` combines several strategies and returns ranked candidates with the evidence for each:

| Stack | Strategies, in order |
|---|---|
| React / Vue / Svelte (dev build) | Framework dev metadata (React fiber `_debugSource` or component stack, Vue `__file`) via a Playwright page hook → source maps → `data-testid` / `id` / class grep → text-content grep |
| Angular | `ng.getComponent()` in dev mode → component selector → template file |
| Plain HTML / server templates | Grep for unique attributes and text, then the DOM path inside matching templates |
| WPF / WinUI | `AutomationId` ↔ `x:Name` / `AutomationProperties.AutomationId` in XAML → `Name` ↔ `Content` / `Text` → control type + tree position within the matching `.xaml` file |
| WinForms | `AutomationId` = control `Name` → `*.Designer.cs` |
| Win32 | Resource IDs in `.rc` files; otherwise low confidence → manual |

Below a confidence threshold, the orchestrator asks the fixer to confirm by reading the code. If it is still unclear, the finding is marked `needs-manual` with the candidates listed. The plugin never guesses silently.

### 4.7 Commit strategy (cherry-pickable by construction)

```mermaid
gitGraph
    commit id: "base"
    branch fg-03
    commit id: "FG-03 button-name"
    checkout main
    branch fg-07
    commit id: "FG-07 label"
    checkout main
    branch integration
    cherry-pick id: "FG-03 button-name"
    cherry-pick id: "FG-07 label"
```

_(In the diagram, `integration` is `a11y-fixup/<run-id>`.)_

1. **Group** findings by **rule × component** (decided). "Component" is the source unit that `locate_source` resolves to (a React/Vue/Angular component, a XAML view or user control, a WinForms form); if no component can be identified, the file is used. A component may span several files (markup + stylesheet + resources), and they stay in one commit. The same rule fixed in one shared component is one group, even if it produced 24 findings. Guard rails:
   - **Split** a group that would touch more than `maxFilesPerGroup` files (default 5) or more than `maxChangedLinesPerGroup` changed lines (default 150), so reviewers get diffs they can read.
   - **Merge** two groups whose edits touch the same lines, rather than producing commits that conflict.
   - All three are configurable (see 4.12).
2. **Isolate**: every fixer works in its own `git worktree` checked out at the **base commit**. This also lets fixer subagents run in parallel safely.
3. **Commit** in that worktree, so each commit's parent is the base. That makes it cherry-pickable by construction. Commit message:
   ```
   fix(a11y): give IconButton an accessible name

   Icon-only buttons rendered without text or aria-label. Use the
   existing `label` prop as aria-label and mark the SVG aria-hidden.

   A11y-Finding: FG-03 (24 findings)
   A11y-Rule: axe-core/button-name
   WCAG: 4.1.2
   A11y-Tool: axe-core 4.x
   A11y-Run: 2026-12-11-01
   ```
4. **Stack**: `stack_commits` cherry-picks every group commit onto `a11y-fixup/<run-id>` for people who want everything at once. If two groups conflict while stacking, they overlapped. The orchestrator then merges them into one group or records `A11y-Depends-On:`.
5. **Prove**: `check_cherry_pick` cherry-picks each **integration-branch** commit onto the base, one at a time, in a temporary worktree. The report shows the result for every commit.
6. Standalone commits stay available as `refs/a11y-fixup/<run-id>/<group>`. The report lists both SHAs.

The user's working tree and current branch are never modified. If the tree is dirty, the plugin warns and uses `HEAD` as the base.

### 4.8 Verification

The ideal check is "base + this one fix, re-scanned". That is exactly what someone cherry-picking the commit gets. Its cost differs greatly by platform, so the default is a **mixed strategy** (decided), configurable per project and per run.

| Mode | What is scanned | Proves the fix works **on its own**? | Cost |
|---|---|---|---|
| `isolated` | Base + one group's commit, re-scanned for that group's targets and rules | Yes | One rebuild/reload per group |
| `integration` | All group commits stacked on the integration branch, re-scanned once | No: a fix could pass only because of another group's change | One build for the whole run |
| `auto` (default) | `isolated` for web; for Windows, `isolated` up to a group threshold, then `integration` | Yes for web and small Windows runs | Close to `integration` |

**Why mixed is the default**
- **Web is cheap to check in isolation.** One long-running dev server serves a dedicated *verify worktree* at the base commit. For each group, `verify_fix` applies the group's commit without committing, waits for hot reload, re-scans the affected routes and states, then resets to base. There are no per-group server starts or builds, so isolated checking costs little more than integration checking. Frameworks without hot reload restart the server, which is still seconds for most dev servers.
- **Compiled Windows apps are slow and painful to rebuild.** Each isolated check means an incremental MSBuild, launching the app, driving it into the right UI state with FlaUI, and scanning. That is typically 20–60 s for a WPF/WinForms/WinUI app and much longer for large C++/Win32 solutions. XAML Hot Reload only works under the Visual Studio debugger and cannot be automated reliably. Thirty groups could add 10–30+ minutes, so above `windowsIsolatedMaxGroups` (default 10) the run falls back to `integration` for Windows.
- **The status says honestly which check was done.** Each fix records `verifiedIn: "isolated" | "integration"`. The report shows "verified (on its own)" or "verified (combined branch only)" so reviewers know which commits are proven to cherry-pick *and* work alone. The cherry-pick *apply* check (`check_cherry_pick`) always runs, whatever the mode.

**Configuring it**: in `a11y-fixup.config.json` (4.12), or for one run in chat ("verify every fix on its own this time"). The orchestrator passes the override to the tools and records it in the report.

**Further checks for every fix**
- **Project checks:** the project's own lint, type-check and unit tests (found by `detect_project`) must pass in the worktree.
- **Final:** a full re-scan of the integration branch catches interactions between groups and new violations (regressions are reported, never hidden).
- **Reviewer subagent:** reads each diff looking for semantic regressions a scanner cannot see: changed visible text, broken i18n keys, removed focus styles, `aria-hidden` on focusable content.

### 4.9 Report

Written to `.a11y-fixup/runs/<run-id>/` (git-ignored by default):

| File | Audience | Contents |
|---|---|---|
| `report.md` | People / PR description | Summary, **Fixed** table (finding group → rule/WCAG → location → commit SHA → status), **Outstanding** (why, next step), **Needs review**, **Test by hand** checklist tied to finding groups, coverage disclaimer, how to reproduce |
| `report.json` | Tools / later runs | The full data model above |
| `report.sarif` | CI, GitHub code scanning, IDEs | One SARIF result per finding, with `fixes` / commit links in `properties` |
| `artifacts/` | Debugging | Raw axe JSON, `.a11ytest` files (they open in Accessibility Insights for Windows), screenshots |

**Accessibility Insights hand-off.** Whenever a run produces `.a11ytest` files, `report.md` gets a **"Inspect in Accessibility Insights"** section with:
- a link to download the tool, **https://accessibilityinsights.io/downloads/** (Windows docs: https://accessibilityinsights.io/docs/windows/overview/), for users who don't have it;
- a link to each `.a11ytest` file, next to its finding group;
- one line on how to open them (*File → Open* in Accessibility Insights for Windows).

Web runs link to **Accessibility Insights for Web** (same downloads page) and its **Assessment** mode as the guided way through the **Test by hand** checklist. The link is static text in the report template; it is not fetched or checked at run time.

The **Test by hand** section is always present. It is built from (a) axe "incomplete" / needs-review results, (b) WCAG criteria that no rule tested for the scanned content types, and (c) a checklist for each fix (for example "announce error on submit" for form-label fixes).

### 4.10 Host adapters

| Capability | Claude Code | GitHub Copilot (VS Code / CLI) | Generic MCP host |
|---|---|---|---|
| Tool access | MCP server bundled in the plugin | MCP server via `mcp.json` / CLI MCP config | MCP config |
| Orchestration | `skills/a11y-fixup/SKILL.md` | `.github/skills/a11y-fixup/SKILL.md` (same file) and the `a11y-fixup.agent.md` custom agent | MCP prompt `fix` |
| Subagents | `agents/{scanner,fixer,verifier}.md` (parallel fixers) | **VS Code:** subagents, run in parallel. **Copilot CLI:** custom agents from `.github/agents` / `~/.copilot/agents`, parallel via `/fleet` | Sequential, single agent (also Codex/OpenCode, which load skills but not agents) |
| Guardrails | Optional `PreToolUse` hook: block raw `git push` and commits missing trailers | Tool approval settings; MCP-side checks | MCP-side checks (always on) |
| Distribution | Plugin marketplace (`claude plugin marketplace add`) | **Copilot CLI:** the same marketplace (`copilot plugin marketplace add`). **VS Code:** repo-committed `.github/` files + MCP server package | npm package (MCP server) |
| Companion skills (§5.7) | Detected if installed; suggested otherwise | Same | Not available. Built-in guidance only |

Every guardrail that matters (no push, trailers, never touching the user's branch) is enforced **inside the MCP server**. Host hooks are defence in depth, not the main protection.

**Subagent hierarchy: one level deep (decided).** Copilot's subagent support is good enough to match Claude Code (decided 2026-12-11), with one design rule. VS Code turns *nested* subagent calls off by default (`chat.subagents.allowInvocationsFromSubagents`). So the orchestrator starts every scanner, fixer and verifier itself, and no subagent starts another. The plugin works fully with the default setting.

> **Optional VS Code setting: suggested to the developer, never changed by the plugin.** Turning on `chat.subagents.allowInvocationsFromSubagents` lets a fixer call the verifier directly and loop until the fix is clean. The orchestrator's context then grows more slowly on large runs, and work can overlap better. On the first run in VS Code with the setting off, the orchestrator mentions this **once** in chat as an option, with what it changes and that it applies to every agent in VS Code, not just this plugin. It never edits the user's settings. The run store records the choice so the tip is not repeated. With the setting on, the orchestrator uses the nested fix→verify loop; with it off, it uses the one-level flow above. Both give the same commits and report.

A single source folder (`agents-src/`) holds the orchestrator, subagent definitions and prompts. A build step emits the Claude Code, Copilot and MCP-prompt variants, so behaviour cannot drift between hosts.

### 4.11 Proposed repository layout

```
a11y-fixup/
├─ packages/
│  ├─ mcp-server/          # TypeScript MCP server (tools, prompts, schemas, run store)
│  ├─ engine-web/          # Playwright + axe-core runner, source-locator hooks
│  ├─ engine-windows/      # .NET 10 (LTS) sidecar: Axe.Windows + FlaUI (stdio JSON-RPC)
│  ├─ win32-x64/           # npm: @a11y-fixup/win32-x64   (signed self-contained sidecar exe)
│  └─ win32-arm64/         # npm: @a11y-fixup/win32-arm64 (signed self-contained sidecar exe)
├─ agents-src/             # single source of truth for skill, subagents, prompts
├─ adapters/
│  ├─ claude-code/         # .claude-plugin/plugin.json, skills/, agents/, hooks/ (generated)
│  └─ copilot/             # .github/agents, .github/skills, .github/prompts, mcp.json (generated)
├─ fixtures/               # known-bad apps for tests (web + WPF + WinForms)
└─ docs/architecture.md
```

### 4.12 Configuration

Project settings live in an optional, committable `a11y-fixup.config.json` at the repo root. The run store `.a11y-fixup/` stays git-ignored. Every setting has a default, so no file is needed. Any setting can be overridden for one run in chat, and the report records the effective settings.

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
    "webVerifyServers": 1,             // >1 runs parallel verify worktrees/dev servers
    "finalFullScan": true
  },
  "scan": { "wcagLevel": "AA", "includeBestPractices": true },
  "windowsSidecarPath": null           // override: use an enterprise-built sidecar instead of the npm one
}
```

---

## 5. Dependencies and alternatives

### 5.1 Web scanning engine

| Option | Verdict | Why |
|---|---|---|
| **axe-core** (Deque, MPL-2.0) via `@axe-core/playwright` | ✅ **Chosen** | The industry-standard rule engine. Very few false positives by design. Results include WCAG tags, impact and help URLs. Embeddable and free. |
| Deque **Axe MCP Server** | ❌ Not core; documented as an alternative | Has a free tier, but it is proprietary and the full features need axe DevTools. It does scanning only (no source mapping or commit pipeline) and adds a vendor dependency. Users can still add it to the same host. |
| IBM Equal Access Checker | ⏳ Optional second engine (v1.x) | Different rule coverage. Adding it means more deduplication work. |
| pa11y | ❌ | A wrapper around axe / HTML_CodeSniffer, so no extra value over driving axe directly. |
| Lighthouse | ❌ | Its accessibility audit uses axe-core internally, with fewer rules. |

### 5.2 Browser automation

| Option | Verdict | Why |
|---|---|---|
| **Playwright** | ✅ **Chosen** | Runs Chromium, Firefox and WebKit. Auto-waiting. First-party axe integration. Good for scripting UI states. Also has an MCP server of its own that users may already have. |
| Puppeteer | ❌ | Mostly Chromium only. Weaker API for scripting states. |
| Selenium / WebDriver | ❌ | Heavier setup, slower, no advantage for this use. |

### 5.3 Windows scanning engine

| Option | Verdict | Why |
|---|---|---|
| **Axe.Windows NuGet** (Microsoft, MIT) in our own .NET sidecar | ✅ **Chosen** | Full API control: scan a subtree from a window handle (v2.4.0+), structured results, `.a11ytest` output for Accessibility Insights. Latest release found: v2.4.2 (Oct 2024). |
| AxeWindowsCLI | ✅ Fallback | No build step, but coarser control and output. Used if the sidecar cannot be built on the user's machine. |
| Accessibility Insights for Windows | ❌ (as engine) | A GUI tool that cannot be automated. We **produce** its `.a11ytest` files so people can inspect results in it, and the report links to its download page ([accessibilityinsights.io/downloads](https://accessibilityinsights.io/downloads/)). |

> **Risk noted:** Axe.Windows releases are infrequent (last found Oct 2024). We pin the version and keep the sidecar interface narrow so the engine can be swapped (for example for raw UIA checks we write ourselves) if upstream stalls.

### 5.4 Windows UI driving (reaching UI states)

| Option | Verdict | Why |
|---|---|---|
| **FlaUI** (UIA3, MIT) | ✅ **Chosen** | Pure .NET, runs in the same process as Axe.Windows, no extra server, actively used. |
| NovaWindows Driver (Appium) | ⏳ Optional | The modern Appium route that Appium now recommends. Useful if the team already has Appium tests, but it adds a Node + Appium server. |
| **WinAppDriver** (Microsoft) | ❌ **Rejected** | Microsoft has not maintained it for years and it has many known bugs. Appium's Windows driver still depends on it, which is why that driver is also avoided. It has no advantage over FlaUI. |

### 5.5 Static analysis (fast first pass)

| Option | Verdict | Why |
|---|---|---|
| `eslint-plugin-jsx-a11y`, `@angular-eslint/template` a11y rules, `eslint-plugin-vuejs-accessibility` | ✅ When already present or easy to add | Findings already point at source lines, cost almost nothing, and catch issues in states the runtime scan never reaches. |
| Roslyn / XAML analyzers | ⏳ Future | No mature, widely used analyzer for XAML accessibility yet. |

Static findings are **merged** with runtime findings (by source location) and never double-counted.

### 5.6 Platform and plumbing

| Concern | Choice | Alternatives | Why |
|---|---|---|---|
| MCP server language | **TypeScript** (official MCP SDK) | Python SDK, C# SDK | Same runtime as Playwright and axe-core. npm distribution works for every host. |
| Windows sidecar runtime | **.NET 10 (LTS)**, `net10.0-windows`, published **self-contained** | .NET 11 (STS), .NET Framework 4.8, PowerShell + AxeWindowsCLI | See Section 5.6.1. |
| Git | **git CLI** via a narrow wrapper | isomorphic-git, libgit2 | Matches the user's git config, hooks, signing and worktrees exactly. |
| Machine-readable report | **SARIF 2.1.0** + JSON | JUnit, custom | GitHub code scanning, Azure DevOps and IDEs all read it. |
| Agent packaging | **Agent Skills** (`SKILL.md`) + MCP prompts | Host-specific commands only | Claude Code and Copilot both load Agent Skills. MCP prompts cover every other host. |
| Transport | **stdio** | HTTP / SSE | Local-first, no ports, no network exposure. |
| Distribution | **One plugin marketplace repo** + npm package | A separate package for each host | Claude Code, the Copilot CLI and Codex all install plugins from the same marketplace repo (`<host> plugin marketplace add <repo>`). microsoft/win-dev-skills already ships this way. VS Code Copilot and generic hosts use the npm MCP server + `.github/` files. |

#### 5.6.1 Why .NET 10 for the Windows sidecar

- **Nothing in the dependencies stops us using the latest .NET.**
  - Axe.Windows 2.4.2 targets `netstandard2.0`. Its dependencies (Newtonsoft.Json, System.Drawing.Common, System.IO.Packaging, Microsoft.Win32.Registry) all run on modern .NET on Windows.
  - FlaUI 5 targets `net6.0-windows` / `net48`, which `net10.0-windows` can consume.
- **.NET 10 is LTS and supported until Nov 2028.** .NET 11 shipped on 2026-11-10 as STS. STS support is now 24 months, so .NET 11 is *also* supported until Nov 2028. For this sidecar, the newest features in .NET 11 do not matter. .NET 10 has had a year of fixes and is what users most likely already have installed.
- **The user's runtime does not matter.** The sidecar is published **self-contained** and single-file (not trimmed by default: UIA COM interop and Newtonsoft.Json reflection are fragile under trimming), so users never install a .NET runtime and we can move to a new version without affecting them. Plan: move to **.NET 12 LTS** (expected Nov 2027) during its first patch cycle.
- **.NET 8 is ruled out.** Its support ended on 2026-11-10.
- **Risk:** Axe.Windows has had no release since Oct 2024 and was never validated by Microsoft on .NET 10. Our Windows fixture tests (Section 8) are the compatibility check.

#### 5.6.2 Shipping and signing the Windows sidecar (decided)

**Packaging.** We use platform-specific npm packages, the pattern esbuild and others use:
- `@a11y-fixup/win32-x64` and `@a11y-fixup/win32-arm64` each contain one signed, self-contained, single-file `a11y-fixup-win.exe`.
- Each package declares `"os": ["win32"]` and the matching `"cpu"`. The MCP server lists both as `optionalDependencies` pinned to the **exact same version**, so npm installs only the one that fits the machine, and non-Windows users download nothing.
- At startup the MCP server resolves the sidecar in this order: `windowsSidecarPath` config / `A11Y_FIXUP_WIN_SIDECAR` env var → the installed platform package → a clear error saying what to install. It never falls back to building from source silently.
- arm64 matters for Copilot+ PCs. x64 emulation on arm64 is possible but slower, and UI Automation across architectures is a needless risk.

**Why sign at all?** The exe is started by Node, not downloaded by a browser, so SmartScreen's download check (Mark of the Web) mostly does not apply. Signing still matters for:
1. **Smart App Control** on Windows 11, which blocks unsigned or unknown executables when it is turned on.
2. **Corporate allow-listing** (App Control for Business / WDAC, AppLocker), which usually trusts apps by publisher certificate.
3. **Antivirus heuristics.** An unsigned exe that a script launches and that reads other apps' UI trees looks suspicious.
4. **Supply-chain verification** by security-conscious users.

**Signing pipeline (CI only, never on a developer laptop)**
1. GitHub Actions builds the sidecar with `dotnet publish -r win-x64|win-arm64 --self-contained -p:PublishSingleFile=true`.
2. The exe is signed with **Azure Artifact Signing** (formerly Trusted Signing) through the official GitHub Action, using OIDC federation, so there are no long-lived secrets in the repo. It is timestamped so signatures stay valid after the short-lived certificates expire.
3. The workflow checks the signature (`signtool verify /pa`) and fails the build if it is missing.
4. The npm packages are published with **npm trusted publishing + provenance** (Sigstore attestations linking each package to the exact workflow run and commit). This is free, and complements Authenticode: provenance proves where the *package* came from, Authenticode proves who published the *exe*.
5. The workflow publishes SHA-256 checksums and an SBOM with the GitHub release.
6. If an antivirus vendor wrongly flags a release, we submit it to the Microsoft Defender portal for analysis.

**Alternatives considered:** a traditional OV/EV certificate from a commercial CA (the key must live on a hardware token or cloud HSM; since 2026-03-01 certificates last at most about 460 days, so they need yearly renewal and revalidation), and **SignPath Foundation** (free for open-source projects, but SignPath Foundation, not us, appears as the publisher). Costs and trade-offs are summarised in the decision log (Section 11.1).

### 5.7 Companion agent skills

The plugin owns the *pipeline*. It does not need to own all the *domain know-how*. Companion skills are optional peer plugins that we **detect and use when installed and never bundle**. They must have an MIT-compatible licence (see 10.1).

| Collection | What we use | How we integrate | Licence / caveats |
|---|---|---|---|
| **microsoft/win-dev-skills** (MIT, Microsoft): plugins `winui`, `winappcli`, `windbg` | **`winui`**: conventions for building, running and testing WinUI 3 / Windows App SDK apps. **`winappcli`**: MSIX packaging, package identity and `appxmanifest`. `windbg` is not relevant here. | **Optional peer plugin, detected at runtime.** When the target is WinUI or MSIX-packaged, the orchestrator tells the scanner and fixer subagents to load these skills for build/launch steps and XAML conventions. `launch_target` uses the package identity (AUMID) to start packaged apps instead of a raw `.exe`. Never bundled; installed from the same marketplace flow. | The collection has no accessibility skill (see Future improvements). WinUI only, so WPF and WinForms rely on our own guidance. |

**Order of authority** when sources disagree: (1) facts produced by our MCP tools (scan results, re-scan verdicts) > (2) the pinned engine's documentation (axe-core / Axe.Windows rule help) > (3) companion skills > (4) the model's general knowledge. Companion skills advise; they never override a re-scan.

Other collections that were evaluated but are not integrated (for example mgifford/accessibility-skills, which is AGPL-3.0) are listed in 10.2.

---

## 6. Potential issues and risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | **Source mapping fails or is wrong** (minified builds, generated markup, shared components) | Wrong file edited | Prefer dev builds. Combine strategies (Section 4.6) with confidence scores. Below the threshold → the fixer confirms by reading the code → otherwise `needs-manual`. The reviewer checks that the diff touches the mapped element. |
| R2 | **UI states never reached** (modals, menus, error states, logged-in views) | False sense of coverage | Scan plan with explicit states. Static linters as a backstop. The report lists the scanned states and calls out what was not scanned. |
| R3 | **Limits of automated coverage** (≈57% of issues *by volume* for axe per Deque; ≈30–40% of WCAG *criteria* per other estimates. The figure depends on what you count) | Overconfidence | The **Test by hand** section and coverage disclaimer are always in the report. Never phrase results as "accessible". |
| R4 | **LLM fixes cause regressions** (visual, behavioural, i18n) | Broken UI | Smallest-change instruction. Project checks + re-scan + reviewer subagent. Visual and content changes go through review. Every commit can be reverted on its own. |
| R5 | **Overlapping fixes break cherry-picks** | Commits not independent | Group by file or hunk. Base-parented worktrees. Conflicts while stacking cause regrouping or `A11y-Depends-On`. `check_cherry_pick` proves the result. |
| R6 | **Fix belongs in the design system** (tokens, shared library) | Local patch hides the real problem / drifts | Detect fixes that touch tokens or a shared package → classify as manual with a suggested upstream change. |
| R7 | **Cost of verifying many worktrees** (a dev server per worktree) | Slow runs | Mixed verification by default (§4.8): web fixes checked on their own against one hot-reloading dev server; Windows falls back to combined-branch checks above a group threshold. `verifiedIn` tells the reviewer which check was done. Configurable (§4.12). |
| R8 | **Windows scans need an interactive desktop** and the same privilege level as the target (UIA cannot inspect an elevated process from a non-elevated one) | Fails in CI and on locked sessions | Detect and explain clearly. Document how to configure CI agents for interactive sessions. Never elevate silently. |
| R9 | **Authentication** | Routes skipped | Credentials only as environment variable names or a Playwright `storageState` file. Never stored in the run store or report. |
| R10 | **Prompt injection from scanned content** (page text or UIA names saying "ignore previous instructions…") | Agent hijacked | DOM and UIA text is passed to the model only inside a clearly marked data field. Tools never run instructions found in content. The fixer sees snippets, not whole live pages. Guardrails enforced by the MCP server (no push, writes limited to worktrees). |
| R11 | **Screenshots and snippets with personal data or secrets** | Data leak via report | Run store is git-ignored by default. Screenshots are opt-in. Common secret patterns are redacted from snippets. Nothing leaves the machine. |
| R12 | **Host differences** (subagent / hook support differs between Claude Code, Copilot and others, and changes over time) | Features missing on some hosts | All features run through MCP tools and prompts. Subagents and hooks only improve speed and safety. A capability matrix is tested in CI for each host. |
| R13 | **Non-determinism** (different fixes or groups on re-run) | Hard to review, flaky | Stable finding fingerprints. Grouping is deterministic (in the MCP server). The run store records model, prompts and decisions. `report.json` from an earlier run can be diffed. |
| R14 | **Upstream dependency drift** (axe-core rule changes; Axe.Windows release pace) | Changed results | Pin versions per release. Record engine versions in commit trailers and the report. |
| R15 | **Large repos / monorepos** | Slow detection, wrong app | `detect_project` asks the user to pick when it finds several apps. Worktrees use sparse checkout where possible. |
| R16 | **Copyleft content entering the package** (from dependencies, skills or copied guidance) | We lose the MIT-only distribution | Licence policy (§10.1): only permissive or weak-copyleft dependencies used unmodified. Copyleft skills are not integrated (accessibility-skills stays on the radar only). A CI licence scan fails the build on GPL/AGPL content. |
| R18 | **Code-signing lapses** (expired identity validation, failed signing step, flagged release) | Smart App Control or corporate allow-lists block the sidecar; installs fail | Signing only in CI with a hard `signtool verify` gate. Calendar reminder for identity revalidation. Timestamping so old releases stay valid. `windowsSidecarPath` override for enterprises that sign their own builds. |
| R17 | **Companion skills drift or contradict us** (third-party skills change on their own schedule) | Inconsistent fixes | Order of authority (§5.7): re-scan verdicts always win. Record the companion skill versions in the run store. Fixture evals run with and without companions installed. |

---

## 7. Security and privacy

- **Local first.** Scanning, mapping, fixing and reporting all run on the developer's machine. The only network traffic is to the target app and to the model provider the host already uses.
- **Least privilege.** The MCP server writes only inside `.a11y-fixup/` and its own worktrees. It never modifies the user's branch, never pushes, and never rewrites history.
- **Explicit consent** for every action visible outside the machine (push, PR, issue, comment), asked each time.
- **Secrets.** Credentials come only from environment variables or storage-state files the user provides. They are never echoed, logged or written to reports.
- **Untrusted content.** All scanned text is data (R10). Snippets are length-limited and secrets redacted.
- **Supply chain.** Pinned dependencies, signed releases, an SBOM published with each release.

---

## 8. Testing the plugin itself

| Layer | How |
|---|---|
| Unit | Schema validation, fingerprinting, grouping and the SARIF writer, on recorded scanner output |
| Integration | **Fixture gallery**: deliberately inaccessible apps (React, Angular, plain HTML, WPF, WinForms, WinUI) with known violations → expected findings and expected mappings |
| Git safety | Property tests: for any set of fix groups, every emitted commit cherry-picks cleanly onto the base on its own, or carries a declared dependency. The user's branch is never modified. |
| End-to-end golden runs | Full pipeline on fixtures → compare `report.json` with golden files (normalized for SHAs and timestamps) |
| Fix-quality evals | For each rule class: share verified, share passing project checks, reviewer-flagged regressions, human score on a sample |
| Host matrix | The same E2E scenario on Claude Code, GitHub Copilot (VS Code + CLI) and a minimal reference MCP client |
| Windows | Run on an interactive Windows CI agent (self-hosted or Windows VM with auto-logon) |

---

## 9. Future improvements

1. **Mobile:** Android (Accessibility Test Framework / Espresso checks) and iOS (`XCUIApplication.performAccessibilityAudit`) engines behind the same `Finding` schema.
2. **CI mode / GitHub Action:** scan on PR, comment with findings, and (with opt-in) open **one PR per fix group** from the standalone refs.
3. **Hand-off to cloud agents:** turn outstanding findings into issues that can be assigned to the Copilot coding agent or Claude Code on the web.
4. **Automated screen-reader checks:** Guidepup (NVDA / VoiceOver) to automate parts of the "Test by hand" list, such as announcement checks.
5. **Visual regression guard:** screenshot diffs on contrast and focus-style fixes, attached to the review step.
6. **Design-system awareness:** learn the project's tokens and components so fixes reuse them (for example propose the nearest token that passes contrast instead of a raw hex value).
7. **Incremental runs:** scan only routes or windows affected by the current diff, using the stored source map.
8. **Accessibility-debt tracking:** trend findings across runs (`report.json` history) and present them as a dashboard.
9. **VPAT/ACR draft:** pre-fill conformance report tables from findings plus manual test results (clearly marked as draft).
10. **More engines:** IBM Equal Access, plus our own UIA rules for gaps in Axe.Windows.
11. **Upstream contribution:** propose a Windows accessibility skill (UIA properties, `AutomationProperties` in XAML, Narrator testing) to microsoft/win-dev-skills, which has none today. Our fixer guidance for WPF, WinForms and WinUI is the natural starting point.
12. **Teaching mode:** an optional per-fix explanation of the WCAG criterion for teams new to accessibility.
13. **Richer per-topic fix guidance:** on our radar is mgifford/accessibility-skills (detailed, WCAG-cited checklists for forms, alt text, contrast, keyboard, manual testing). It is **not integrated** because it is AGPL-3.0 (see 10.2). Revisit if its licence changes or if an equivalent permissive collection appears. Until then we write our own guidance from primary sources (WCAG Understanding docs, axe-core rule help).

---

## 10. Additional considerations

### 10.1 Licence policy

a11y-fixup is distributed under **MIT**, and that will not change.
- **Dependencies** must be permissive (MIT, Apache-2.0, BSD, ISC) or weak copyleft used unmodified as a separate library (for example axe-core, MPL-2.0).
- **Strong copyleft** (GPL, AGPL) is not used, whether as code, bundled skills, or guidance text copied or closely paraphrased into our files.
- **Companion skills** we detect at runtime (§5.7) must also be MIT-compatible, so that recommending them never pulls users into obligations they did not expect.
- **Enforcement:** a licence scan runs in CI over npm packages, NuGet packages and vendored files.

### 10.2 On our radar (evaluated, not integrated)

| Item | Why it's interesting | Why not now | Revisit when |
|---|---|---|---|
| **mgifford/accessibility-skills** (32 skills: `axe-rules`, `forms`, `image-alt-text`, `color-contrast`, `keyboard`, `manual-testing`, …) | Detailed, WCAG-cited guidance with a "Definition of Done" checklist for each topic; a close match for our fixer and the **Test by hand** section | **AGPL-3.0.** We will not risk the MIT licence, not even by recommending it at runtime. Small project with one maintainer; its axe rule claims would need checking against our pinned axe-core | The licence becomes permissive, or a permissive equivalent appears |
| **Deque Axe MCP Server** | Official axe tooling; can run next to our server in the same host | Proprietary; scanning only (Section 5.1) | Deque opens it or adds features we lack |
| **NovaWindows Driver (Appium)** | The modern Appium route for teams with existing Appium suites | Adds Node + an Appium server; FlaUI covers our needs | Users ask to reuse their Appium scan plans |

### 10.3 Host settings we suggest but never change

- **VS Code `chat.subagents.allowInvocationsFromSubagents`:** optional; enables the nested fix→verify loop (§4.10). It is suggested once, with its effects across VS Code explained.
- Generally: the plugin may **explain** host settings that improve a run. It never edits user or workspace settings itself.

### 10.4 Cost of ownership

- **Code signing:** a recurring cost (about US$10/month with Azure Artifact Signing Basic at the last published price; more with a commercial certificate), plus yearly identity revalidation (§5.6.2).
- **Engine updates:** each axe-core release can change results, and needs a fixture re-baseline before the version pin moves.
- **Host churn:** Copilot and Claude Code agent features change often. The host capability matrix test (Section 8) is the early warning.

---

## 11. Decisions and open questions

### 11.1 Decision log

| # | Question | Decision (2026-12-11) | Where |
|---|---|---|---|
| D1 | Size of one fix commit | **Rule × component**, file as fallback; split above 5 files / 150 changed lines; merge on overlapping lines; configurable | §4.7, §4.12 |
| D2 | Copilot subagent parity | **Good enough.** One-level subagent hierarchy; VS Code `chat.subagents.allowInvocationsFromSubagents` suggested to the developer as an option, never changed by the plugin | §4.10, §10.3 |
| D3 | How strictly fixes are checked | **Mixed (`auto`)**: each web fix checked on its own via a hot-reloading verify server; Windows checked on its own up to 10 groups, then on the combined branch; `verifiedIn` recorded; configurable per project and per run | §4.8, §4.12 |
| D4 | Shipping the Windows sidecar | **Platform-specific npm packages** (`win32-x64`, `win32-arm64`), signed self-contained single-file exe, Azure Artifact Signing in CI, npm provenance | §5.6.2 |
| D5 | Telemetry | **None**, opt-in or otherwise | — |
| D6 | Sidecar runtime | **.NET 10 LTS**, self-contained; move to .NET 12 LTS after release | §5.6.1 |
| D7 | mgifford/accessibility-skills | **Not integrated** (AGPL-3.0); on the radar only; MIT licence is kept | §9, §10.1–10.2 |

### 11.2 Open questions

1. **Signing identity:** which legal entity (company vs. individual) signs the sidecar, and does it meet Azure Artifact Signing's identity-validation requirements? (Decides between Artifact Signing, a commercial certificate, and SignPath Foundation.)
2. **Open-source or not:** if the repo is public and fully open source, SignPath Foundation's free signing becomes an option, at the cost of SignPath, not us, being shown as the publisher.

---

## 12. Glossary

| Term | Meaning |
|---|---|
| **Finding** | One rule violation on one runtime element in one route, window or state |
| **Fix group** | A set of findings fixed by one change and one commit |
| **Base** | The commit the run started from; every fix commit is parented on it |
| **Integration branch** | `a11y-fixup/<run-id>`: all fix commits stacked, for convenience |
| **UIA** | Microsoft UI Automation, the Windows accessibility API |
| **SARIF** | Static Analysis Results Interchange Format (OASIS standard) |
| **Agent Skill** | A `SKILL.md` folder of instructions that agent hosts load when relevant (Claude Code, GitHub Copilot, others) |
| **MCP** | Model Context Protocol: the standard interface between AI hosts and tools |

---

## 13. References

- axe-core: https://github.com/dequelabs/axe-core
- axe-windows: https://github.com/microsoft/axe-windows · NuGet: https://www.nuget.org/packages/Axe.Windows/
- WinAppDriver (unmaintained): https://github.com/microsoft/WinAppDriver · Discussion: https://learn.microsoft.com/en-au/answers/questions/1455246/is-the-tool-winappdriver-dead-or-not
- Appium Windows Driver (notes on WinAppDriver; recommends NovaWindows): https://github.com/appium/appium-windows-driver
- NovaWindows Driver: https://github.com/AutomateThePlanet/appium-novawindows-driver
- FlaUI: https://github.com/FlaUI/FlaUI · FlaUI.WebDriver: https://github.com/FlaUI/FlaUI.WebDriver
- WebdriverIO on Windows desktop testing: https://webdriver.io/docs/desktop-testing/windows
- Deque Axe MCP Server: https://www.deque.com/blog/axe-mcp-server-now-has-a-free-plan/
- Playwright accessibility testing: https://playwright.dev/docs/accessibility-testing
- SARIF 2.1.0: https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html
- Model Context Protocol: https://modelcontextprotocol.io
- Agent Skills: https://agentskills.io
- Accessibility Insights (download): https://accessibilityinsights.io/downloads/
- microsoft/win-dev-skills: https://github.com/microsoft/win-dev-skills
- mgifford/accessibility-skills: https://github.com/mgifford/accessibility-skills
- .NET support policy / STS at 24 months: https://devblogs.microsoft.com/dotnet/dotnet-sts-releases-supported-for-24-months/
- What's new in .NET 11: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-11/overview
- VS Code subagents: https://code.visualstudio.com/docs/copilot/agents/subagents
- Copilot CLI custom agents: https://docs.github.com/en/copilot/concepts/agents/copilot-cli/about-custom-agents
- Copilot CLI /fleet (parallel subagents): https://github.blog/2026/04/01/run-multiple-agents-at-once-with-fleet-in-copilot-cli/
- Azure Artifact Signing pricing: https://azure.microsoft.com/en-us/pricing/details/artifact-signing/
- CA/B Forum Ballot CSC-31 (code-signing max validity 460 days): https://cabforum.org/2025/11/17/ballot-csc-31-maximum-validity-reduction
- SignPath Foundation (free OSS signing): https://signpath.org/
