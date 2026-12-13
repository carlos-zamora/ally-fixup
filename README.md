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

> Status: **v0.1, under construction.** Only the parts listed under
> [Development](#development) exist so far. The design is in
> [docs/architecture.md](docs/architecture.md).

```
Detect → Triage → Map to source → Fix → Verify → Commit → Report
```

## Development

```sh
npm install
npx playwright install chromium
npm run build            # generate host adapters, compile TypeScript, emit JSON Schemas
npm test                 # unit + git-safety property tests + web engine tests (real Chromium)
npm run licenses         # licence policy: no GPL/AGPL in anything we ship
```

In Windows Terminal, these commands are also snippets (from `.wt.json`) in the
Snippets pane when you open a tab in this folder.

| Path | What |
|---|---|
| `packages/mcp-server/` | TypeScript MCP server package: data model, config, rule tables, JSON Schemas, run store, git wrapper, tool implementations |
| `packages/engine-web/` | Playwright + axe-core runner and in-page source hints (React, Vue, Angular, Svelte) |
| `agents-src/` | **Single source** for the skill, subagents, prompts and hook |
| `adapters/` | Generated Claude Code plugin and Copilot files (`npm run gen`; do not edit by hand) |
| `fixtures/` | Deliberately inaccessible apps: plain HTML, React, WPF, WinForms |
| `.github/workflows/` | CI |

## Known limitations (v0.1)

- **Source maps** (§4.6) are not used yet. Web mapping relies on framework dev metadata
  (React `_debugSource` / `_debugStack`, Vue `__file`, Angular `ng.getOwningComponent`,
  Svelte `__svelte_meta`) and on attribute, text and markup search. Run dev builds.
- `verify.webVerifyServers` > 1 (parallel verify servers) is accepted but not
  implemented. Web fixes are verified one at a time against a single server.
- `scan_static` uses a11y lint plugins the project already has. It does not add them.
- The Copilot agent and prompt frontmatter (`tools`, `agent`) follows the current VS
  Code documentation. Re-check it when VS Code changes its custom-agent format.

## Licence

[MIT](LICENSE). Dependencies are permissive, or weak copyleft used unmodified
(axe-core, MPL-2.0). CI enforces this with `npm run licenses`.
