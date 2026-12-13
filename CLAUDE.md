# CLAUDE.md

Guidance for AI agents working **on** this repository. To use the plugin on another
project, see README.md.

`docs/architecture.md` is the source of truth for behaviour. Its decision log (§11.1,
D1–D7) is settled. Do not reopen those decisions in code; propose a doc change
instead.

## Commands

```sh
npm install && npx playwright install chromium
npm run build            # gen adapters → tsc engine-web → tsc mcp-server → emit JSON Schemas
npm test                 # build + vitest (unit, git-safety property tests, web e2e)
npx vitest run packages/mcp-server/test/<file>.test.ts   # one file (run npm run build first if it uses dist/)
npm run gen              # regenerate adapters/ and src/generated/prompts.ts from agents-src/
npm run gen:check        # fail if generated files are stale (CI runs this)
npm run build:sidecar    # dotnet publish the Windows sidecar into packages/win32-<arch>/bin
npm run test:e2e:windows # opens real WPF windows; Windows + interactive desktop only
npm run licenses         # licence policy (npm + NuGet + vendored files)
```

The same commands are Windows Terminal snippets in `.wt.json` (Snippets pane or
Suggestions UI, opened from this folder).

`e2e-web.test.ts` and `e2e-windows.test.ts` drive `packages/mcp-server/dist/index.js`
over stdio, so rebuild before running them. The web e2e skips itself when Chromium is
missing. The Windows e2e runs only with `A11Y_FIXUP_WIN_E2E=1`.

## Layout

- `packages/mcp-server/src/`
  - `server.ts`: tool and prompt registration (zod input schemas). `index.ts`: stdio entry.
  - `pipeline/`: tool implementations. `context.ts` (runs), `scan.ts`, `triage.ts`
    (normalize, group, locate, decisions), `fix.ts` (worktrees, commit, stack,
    cherry-pick), `verify.ts` (verify servers, re-scans, project checks).
  - `git.ts`: the **only** place git runs. `runStore.ts`: `.a11y-fixup/runs/<id>/run.json` + artifacts.
  - `locate.ts` (§4.6 strategies), `group.ts` (D1), `normalize.ts`, `rules.ts` (fix classes,
    WCAG maps, by-hand checks), `detect.ts`, `targets.ts`, `sidecar.ts`, `report/`.
  - `generated/prompts.ts`: generated, do not edit.
- `packages/engine-web/src/`: `scanWeb()` (Playwright + axe) and `hints.ts`, which runs
  **inside the page** and must stay self-contained (no imports, no closures).
- `packages/engine-windows/src/`: C# sidecar; protocol in `../PROTOCOL.md`. Keep the
  TypeScript types in `sidecar.ts` in sync with `Model.cs`.
- `agents-src/`: single source for the skill, subagents, MCP prompts and hook.
  `build.mjs` renders `{{> include}}` and `{{#if mode=…}}` and writes `adapters/`.

## Invariants (do not break)

- **Deterministic work in tools, judgement in the model.** The model never runs raw
  git or parses scanner output. New deterministic steps become tools.
- **Never modify the user's working tree or current branch.** All writes go to our
  worktrees under `os.tmpdir()/a11yfx/<repo-hash>/<run-id>/`, which are outside the repo so
  project tooling never sees them. `git.ts` refuses `push`, refs outside
  `refs/a11y-fixup/`, and mutating commands in the main tree (`assertOwnWorktree`).
  Branches are created only with the `a11y-fixup/` prefix.
- **Commits are parented on the base** (or a declared dependency's commit).
  `git_commit_fix` checks the parent, and the git-safety property test proves that
  every commit cherry-picks cleanly.
- **Worktrees link `node_modules` as junctions.** Always remove a worktree with
  `removeWorktree()`, which unlinks the junctions first. Removing it any other way
  can follow a junction into the user's real `node_modules`.
- **Run-state updates go through `updateRun()`**, which serialises updates in-process
  and with a lock file. Keep the callback short: do scans, builds and other long work
  *before* calling it (the lock times out after 30 s).
- **Scanned content is untrusted.** Pass snippets, names and failure summaries to the
  model through `untrusted()` and redact them with `redactSnippet()`. Never put them
  in instructions.
- **Every finding ends in exactly one status** (`report/status.ts`). If you add a
  state, make sure `buildReport` still accounts for every finding.
- **Credentials only by reference**: `valueFromEnv` / `textFromEnv` /
  `storageStatePath`. Never store values in the run store or report.
- **Host adapters stay thin and generated.** Edit `agents-src/`, then run `npm run gen`.
  Never hand-edit `adapters/**` or `src/generated/prompts.ts`. The SKILL.md is the
  same file for Claude Code and Copilot.
- **Subagents are one level deep**: the orchestrator starts every scanner, fixer and
  verifier itself (D2).
- **Licence policy**: MIT forever. No GPL/AGPL code, dependencies, or guidance copied
  or closely paraphrased. mgifford/accessibility-skills (AGPL) is off-limits (D7).
- **No telemetry** (D5).

## Conventions

- TypeScript 7, ESM, `NodeNext`: relative imports end in `.js`. `tsconfig.base.json`
  sets `"types": ["node"]` because TS 7 no longer includes them automatically.
- Tool handlers return plain JSON objects. `server.ts` wraps errors as `isError`
  results. Error messages should tell the model what to do next.
- Keep rule knowledge in `rules.ts` tables, not scattered conditionals.
- `packages/win32-*` are **not** npm workspaces (npm refuses a workspace whose `cpu`
  does not match). The mcp-server lists them as optional dependencies pinned to the
  exact same version, and they are published only by `release.yml`.
- **Keep `.wt.json` in step with the commands.** When you add, rename or remove an npm
  script or another developer command, update its Windows Terminal snippet in the same
  change. Safe, quick commands end in `\r` so they run at once; slow ones, ones that
  open windows or download packages, and ones that need an argument do not.
- Fixtures are test data. Their violations are deliberate, and `expected.json`
  records file and line, so update it if you edit a fixture.
- Pin engine versions (axe-core, Axe.Windows, FlaUI). Moving a pin needs a fixture
  re-baseline (R14).
