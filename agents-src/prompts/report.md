---
description: Re-render and summarise the report of an earlier a11y-fixup run.
---

# Re-render an a11y-fixup report

1. If no run id was given, call `get_run` without one to list runs and use the latest (say which).
2. `render_report {runId}`.
3. Summarise for the user: fixed (verified on its own / combined branch only), needs review, outstanding (with why), regressions, the **Test by hand** list, the integration branch, and the paths to `report.md`, `report.json` and `report.sarif`. Mention `.a11ytest` files open in Accessibility Insights for Windows (download: https://accessibilityinsights.io/downloads/).
4. Never say the app is "accessible". Ask before pushing or opening a PR.
