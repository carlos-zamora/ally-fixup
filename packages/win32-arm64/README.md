# @a11y-fixup/win32-arm64

Platform package holding the signed, self-contained, single-file
`bin/a11y-fixup-win.exe` for Windows on arm64. `@a11y-fixup/mcp-server` lists it as an
optional dependency pinned to the same version, so npm installs only the package
that matches the machine.

The exe is built and signed in CI only (`.github/workflows/release.yml`). For local
development run `npm run build:sidecar` at the repo root, which publishes an
unsigned build into `bin/` (git-ignored).

This folder is intentionally **not** an npm workspace: npm refuses to install a
workspace whose `cpu` does not match the machine.
