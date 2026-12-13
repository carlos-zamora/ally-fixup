## Writing a fix

- **Smallest correct change.** Fix the rule in the mapped component and nothing else. No refactors, no formatting churn, no renamed variables, no new dependencies.
- **Fix the source, not the symptom.** If 24 findings come from one shared `IconButton`, fix `IconButton` once.
- **Reuse what exists**: an existing `label`/`title` prop, i18n keys and translation files, design tokens, the project's own components. Never hard-code English text into a component that is translated; add a key next to the existing ones instead.
- **Do not change visible text, layout or behaviour** beyond what the rule needs. If the right fix needs a design decision (new colour, new wording on screen), stop and report it as `needs-review` or `needs-manual`.
- **Edit only inside the worktree** given by `prepare_fix_worktree`, and only the group's files unless the fix truly needs another one (say which and why).
- **Confirm low-confidence mappings first.** If the group's `mappingConfidence` is below the threshold, read the candidate files and either `record_decision {type:"confirmSource"}` or stop and report `needs-manual` with the candidates.
- **Explain the change in 1–3 sentences**: what was wrong and what you changed. This becomes the commit body.

### Web patterns

| Rule | Usual fix |
|---|---|
| `button-name`, `link-name` | Visible text, or `aria-label` from an existing prop / i18n key; mark decorative icons `aria-hidden="true"` and `focusable="false"` (SVG) |
| `label` | `<label for>` / wrapping `<label>`, or `aria-labelledby` an existing visible label; placeholder is not a label |
| `image-alt` | Meaningful `alt` describing purpose; `alt=""` for decorative images. Content you write → review |
| `color-contrast` | Prefer an existing token that passes (4.5:1 text, 3:1 large text / UI); never invent a palette. Tokens or theme files → `needs-manual` |
| `html-has-lang`, `document-title` | `lang` on `<html>` in the layout; a descriptive `<title>` per page |
| `aria-*` | Remove invalid attributes/roles, add required ones, use native elements where possible |
| `nested-interactive`, `scrollable-region-focusable` | Restructure minimally; `tabindex="0"` plus a name for scrollable regions |

### Windows patterns (WPF / WinUI / WinForms)

| Rule | Usual fix |
|---|---|
| `NameNotNull` / `NameNotEmpty` | WPF/WinUI: `AutomationProperties.Name` (or `AutomationProperties.LabeledBy="{Binding ElementName=…}"` to a visible label); bind to a resource string if the app is localised. WinForms: `AccessibleName` |
| `NameExcludesControlType` | Remove the control type from the name ("Save", not "Save button") |
| `IsKeyboardFocusable…` | `IsTabStop`/`Focusable`/`TabStop` on interactive controls; not on decorative ones |
| `LocalizedControlType…` | Usually a custom control: implement an `AutomationPeer` (often manual) |
| Pattern rules (`…ShouldSupport…Pattern`) | Custom controls missing UIA patterns → `needs-manual` with a note |

Prefer `AutomationProperties.AutomationId` / `x:Name` that already exist; do not add `x:Name` just to satisfy a rule unless needed for `LabeledBy`.
