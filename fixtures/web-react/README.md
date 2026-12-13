# Fixture: React (Vite)

A small React 19 app with known violations in shared components, so one fix
covers many findings:

| Rule | Source | Findings |
|---|---|---|
| `html-has-lang` | `index.html` | 1 per route |
| `button-name` | `src/components/IconButton.jsx` (the `label` prop is unused) | 2 per route |
| `image-alt` | `src/components/ProductCard.jsx` | 2 on `/` |
| `label` | `src/pages/Checkout.jsx` | 2 on `/checkout` |

It is not part of the npm workspaces. To try the plugin on it:

```sh
# copy it outside this repo first: a11y-fixup needs the app to be its own git repo
cp -r fixtures/web-react /tmp/web-react && cd /tmp/web-react
npm install
git init -q && git add -A && git commit -qm base
# then, in your AI host: "fix the accessibility issues in this app"
```

Source mapping uses React's dev-mode metadata (`_debugStack` in React 19), so run
the dev server (`npm run dev`), not a production build.
