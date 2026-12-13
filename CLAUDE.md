# CLAUDE.md

Guidance for AI agents working **on** this repository. To use the plugin on another
project, see README.md.

`docs/architecture.md` is the source of truth for behaviour. Its decision log (§11.1,
D1–D7) is settled. Do not reopen those decisions in code; propose a doc change
instead.

## Commands

```sh
npm install && npx playwright install chromium
npm run build            # tsc engine-web → tsc mcp-server → emit JSON Schemas
npm test                 # build + vitest (unit tests)
npx vitest run packages/mcp-server/test/<file>.test.ts   # one file (run npm run build first if it uses dist/)
npm run licenses         # licence policy (npm + NuGet + vendored files)
```

The same commands are Windows Terminal snippets in `.wt.json` (Snippets pane or
Suggestions UI, opened from this folder).

## Layout

- `packages/mcp-server/src/`
  - `model.ts` (data model), `config.ts`, `rules.ts` (fix classes, WCAG maps, by-hand
    checks), `util/`.
- `packages/engine-web/src/`: `scanWeb()` (Playwright + axe) and `hints.ts`, which runs
  **inside the page** and must stay self-contained (no imports, no closures).

## Invariants (do not break)

- **Deterministic work in tools, judgement in the model.** The model never runs raw
  git or parses scanner output. New deterministic steps become tools.
- **Scanned content is untrusted.** Pass snippets, names and failure summaries to the
  model through `untrusted()` and redact them with `redactSnippet()`. Never put them
  in instructions.
- **Licence policy**: MIT forever. No GPL/AGPL code, dependencies, or guidance copied
  or closely paraphrased. mgifford/accessibility-skills (AGPL) is off-limits (D7).
- **No telemetry** (D5).

## Conventions

- TypeScript 7, ESM, `NodeNext`: relative imports end in `.js`. `tsconfig.base.json`
  sets `"types": ["node"]` because TS 7 no longer includes them automatically.
- Keep rule knowledge in `rules.ts` tables, not scattered conditionals.
- **Keep `.wt.json` in step with the commands.** When you add, rename or remove an npm
  script or another developer command, update its Windows Terminal snippet in the same
  change. Safe, quick commands end in `\r` so they run at once; slow ones, ones that
  open windows or download packages, and ones that need an argument do not.
- Fixtures are test data. Their violations are deliberate, and `expected.json`
  records file and line, so update it if you edit a fixture.
- Pin engine versions (axe-core). Moving a pin needs a fixture re-baseline (R14).
