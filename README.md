# successor-site

Static website for Successor, a fictional AI startup. Satire.

- `public/index.html`: the homepage (single self-contained file)
- `public/favicon.svg`: the robot mark
- `wrangler.jsonc`: Cloudflare Workers config; serves `public/` as static assets

Deployed by Cloudflare's Git integration on every push to `main`
(deploy command `npx wrangler deploy`, no build step).
The page carries `noindex` until it leaves the skeleton stage.

## Worker (src/worker.js)

- `/api/leaderboard`: game scores in a SQLite Durable Object (generated names, no personal data).
- `/api/e`: anonymous event counters (+1 per event per day, allowlisted names, no cookies or IDs).
- Stats page: an unlisted path defined as `STATS_PATH` in src/worker.js.
- New blog posts: include the `track(...)` helper in the head and the `blog:<slug>` snippet before `</body>`
  (copy from public/blog/investor-update-1/index.html).

## Feedback form
The homepage `#contact` form posts to `/api/feedback`. Messages are stored in the same Durable Object
(`feedback` table) and deleted automatically after 90 days. Spam protection: a hidden `website`
honeypot field and at most 3 messages per IP per 10 minutes (IP held in memory only).
Read and delete messages at the unlisted inbox: `<stats path>/inbox` (linked from the stats page).

## Newsletter
Bryce's Investor Update lives at https://brycevanderhollen.substack.com/. Every blog post ends with the `.subscribe` box (copy it from an existing post); clicks count as `substack_click`.
