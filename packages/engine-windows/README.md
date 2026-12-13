# engine-windows: a11y-fixup Windows sidecar (.NET 10)

A small self-contained .NET 10 executable that gives the MCP server access to
Microsoft UI Automation: Axe.Windows 2.4.2 for scanning and FlaUI 5 (UIA3) for
launching apps and reaching UI states. It speaks JSON-RPC over stdio; see
[PROTOCOL.md](PROTOCOL.md).

```sh
dotnet build src/A11yFixup.Win.csproj                 # dev build
npm run build:sidecar                                  # from the repo root: publish into packages/win32-<arch>/bin
```

Why .NET 10, self-contained and untrimmed: see docs/architecture.md §5.6.1.
Shipping and signing: §5.6.2 and `.github/workflows/release.yml`.
