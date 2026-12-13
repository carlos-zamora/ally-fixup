# Windows sidecar protocol

`a11y-fixup-win.exe --stdio` speaks newline-delimited JSON-RPC 2.0: one request per
line on stdin, one response per line on stdout. stdout carries nothing else;
diagnostics go to stderr. The MCP server keeps one sidecar process per session
(`packages/mcp-server/src/sidecar.ts`).

Other flags: `--version` prints the sidecar version; `--self-test` prints engine
versions as JSON (CI uses it after signing).

## Methods

| Method | Params | Result |
|---|---|---|
| `ping` | — | `{sidecar, axeWindows, flaUI, runtime, arch}` |
| `launch` | `{exe?, args?, aumid?, waitMs?}` | `{processId, window: {title, handle, processId}}` |
| `listWindows` | `{processId}` | `[{title, handle, processId}]` |
| `scan` | `{processId, windowTitle?, steps?, state?, outputDir?, scanId?, rules?}` | `WinScanResult` (below) |
| `kill` | `{processId}` | `true` |
| `shutdown` | — | `true`, then the process exits |

`scan` runs `steps` first (from the main window), then scans the window whose title
matches `windowTitle` (exact, then substring; main window if omitted) with
Axe.Windows, rooted at that window's handle. With `outputDir`, Axe.Windows writes an
`.a11ytest` file that opens in Accessibility Insights for Windows. `rules` filters
the result to those rule ids (used by verification re-scans).

### Steps

`{action, automationId?, name?, controlType?, text?, textFromEnv?, key?, ms?}` with
`action` one of `invoke`, `click`, `focus`, `type`, `key`, `expand`, `collapse`,
`select`, `toggle`, `wait`, `waitFor`, `closeWindow`. Elements are found by
`automationId` (preferred) or `name`, optionally narrowed by `controlType`, in the
main window and then the process's other windows (dialogs). `textFromEnv` reads
the text from an environment variable so credentials never appear in a plan.

### WinScanResult

```json
{
  "engine": { "name": "axe-windows", "version": "2.4.2" },
  "window": { "title": "Fixture Notes", "handle": 25301476, "processId": 49784 },
  "state": "save dialog",
  "a11ytestPath": "C:\\...\\artifacts\\run_1_of_6.a11ytest",
  "errors": [
    {
      "ruleId": "NameNotNull",
      "description": "The Name property of a focusable element must not be null.",
      "howToFix": "…",
      "standard": "ObjectInformation",
      "propertyId": 30005,
      "element": {
        "name": null,
        "automationId": "SaveButton",
        "controlType": "Button",
        "localizedControlType": "button",
        "className": "Button",
        "frameworkId": "WPF",
        "boundingRectangle": "[l=56,t=109,r=88,b=141]",
        "path": "Window[Fixture Notes]/ToolBar/Button[SaveButton]"
      }
    }
  ]
}
```

## Errors

JSON-RPC errors: `-32700` parse, `-32600` invalid request, `-32601` unknown method,
`-32602` bad params, `-32000` engine failure, `-32001` access denied (the target runs
elevated: UI Automation cannot inspect an elevated process from a non-elevated one),
`-32002` no main window, `-32003` window not found, `-32004` element not found.

## Requirements

An interactive desktop session at the same privilege level as the target app. In CI
this means a self-hosted or VM agent with auto-logon (see the README).
