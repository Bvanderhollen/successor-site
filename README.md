# successor-site

Static website for Successor, a fictional AI startup. Satire.

- `public/index.html`: the homepage (single self-contained file)
- `public/favicon.svg`: the robot mark
- `wrangler.jsonc`: Cloudflare Workers config; serves `public/` as static assets

Deployed by Cloudflare's Git integration on every push to `main`
(deploy command `npx wrangler deploy`, no build step).
The page carries `noindex` until it leaves the skeleton stage.
