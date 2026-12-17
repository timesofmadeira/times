# tom-rotate

Cloudflare Worker that rotates the featured posts on timesofmadeira.com every
97 minutes (1h37): it unfeatures the 1-2 posts it featured last time and
features 1-2 new random ones.

- Admin page: https://tom-rotate.timesofmadeira.workers.dev/admin
  (password = secret `ADMIN_PASSWORD`). Add posts by pasting a link or
  searching by title, remove them, see what is featured, rotate now.
  Changes apply at the next rotation, no redeploy.
- Post list: KV namespace `tom-rotate-state`, key `list` (`[{id, title, url, added}]`).
  `rotate.js` in the repo root is no longer read by the worker.
- Fair rotation: posts are dealt like a shuffled deck (key `queue`), so every
  post is featured once per round (~1 week at 158 posts) before any repeats.
  New posts are slotted into the current round at a random spot.
- State: same namespace, keys `featured` (ids it last featured) and `last_run`.
- Secrets: `HYVOR_API_KEY`, `ADMIN_PASSWORD` (`npx wrangler secret put <NAME>`).
- Deploy: `cd worker && npx wrangler deploy`.
- Logs: `cd worker && npx wrangler tail`.
