# tom-rotate

Cloudflare Worker that rotates the featured posts on timesofmadeira.com every
97 minutes (1h37): it unfeatures the 1-2 posts it featured last time and
features 1-2 new random ones.

- Post list: read live from `rotate.js` in this repo, so add or remove posts
  there as before. Changes apply at the next rotation, no redeploy.
- State: KV namespace `tom-rotate-state`, key `featured` (ids it last featured).
- Secret: `HYVOR_API_KEY` (`npx wrangler secret put HYVOR_API_KEY`).
- Deploy: `cd worker && npx wrangler deploy`.
- Logs: `cd worker && npx wrangler tail`.
