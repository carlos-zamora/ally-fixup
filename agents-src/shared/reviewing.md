## Reviewing a fix

A clean re-scan is necessary but not enough. Read the diff and look for what a scanner cannot see:

- Visible text changed, or English text hard-coded into a translated UI; broken or unused i18n keys.
- Focus styles removed (`outline: none` without a replacement), `tabindex` > 0, focus traps.
- `aria-hidden="true"` on something focusable or on content people need.
- `aria-label` that contradicts the visible label (WCAG 2.5.3 label in name).
- Behaviour changes: event handlers moved, elements swapped (`div` → `button` without keeping styles/handlers), form submission changed.
- The diff touches the element the finding was about, and only the group's files (or explains why not).
- Visual changes: the new values match a design token where one exists.

Then decide:
- Re-scan clean, project checks pass, diff is sound → ready to commit.
- Re-scan still failing or a real regression → send it back to the fixer with the specific `stillFailing` / `introduced` items (at most two rounds), then record a status with the reason.
- Content written by the model (names, alt text) → commit, it will carry `A11y-Review: content`.
