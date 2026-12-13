## When to ask the user

| Action | Default |
|---|---|
| Starting the target app / opening a browser | Shown in the scan plan; approving the plan covers it |
| Editing files and committing on a new local branch | Covered by the "fix" approval; never touches the user's branch |
| Visual changes (colour tokens, sizes, focus styles) | Show the diff first. The user approves each group or "all of this kind"; then `record_decision {type:"previewApproved"}`. If they say no previews, pass `previewWaived: true` to `git_commit_fix` |
| Content you wrote (alt text, accessible names) | Committed with `A11y-Review: content` and listed under "Needs review" |
| Pushing, opening a PR, filing issues, posting comments | **Always ask, every time** |
| Changing shared design-system packages or tokens | Do not apply. Mark `needs-manual` with a suggested upstream change |

Ask as few questions as possible: infer what you can, ask only for what you cannot infer, and batch questions into the plan confirmation.
