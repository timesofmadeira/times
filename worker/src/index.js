// tom-rotate: every 97 minutes, unfeature the posts it featured last time and
// feature 1-2 random posts from the list in rotate.js on GitHub. Editing that
// list on GitHub takes effect on the next rotation, no redeploy needed.

const API_BASE = "https://blogs.hyvor.com/api/console/v0/blog/times-of-madeira";
const LIST_URL = "https://raw.githubusercontent.com/timesofmadeira/times/main/rotate.js";
const INTERVAL_MIN = 97; // 1h37
const MIN_FEATURED = 1;
const MAX_FEATURED = 2;

async function loadPostIds() {
  const res = await fetch(LIST_URL, { cf: { cacheTtl: 60 } });
  if (!res.ok) throw new Error(`list fetch failed: HTTP ${res.status}`);
  const src = await res.text();
  const ids = [...new Set([...src.matchAll(/"(\d+)",\s*\/\//g)].map((m) => m[1]))];
  if (ids.length < MAX_FEATURED) throw new Error(`list has only ${ids.length} post id(s)`);
  return ids;
}

async function patchPost(env, id, isFeatured) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${API_BASE}/post/${id}`, {
      method: "PATCH",
      headers: { "X-API-KEY": env.HYVOR_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ is_featured: isFeatured }),
    });
    if (res.ok) return;
    if (attempt === 3) throw new Error(`PATCH ${id} -> HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
}

function pickRandom(ids, count) {
  const arr = [...ids];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, count);
}

async function rotate(env) {
  const ids = await loadPostIds();
  const previous = JSON.parse((await env.STATE.get("featured")) || "[]");

  // Don't pick the same posts twice in a row.
  const pool = ids.filter((id) => !previous.includes(id));
  const count = MIN_FEATURED + Math.floor(Math.random() * (MAX_FEATURED - MIN_FEATURED + 1));
  const next = pickRandom(pool.length >= count ? pool : ids, count);

  for (const id of previous) {
    await patchPost(env, id, false).catch((e) => console.error(`unfeature ${id}: ${e.message}`));
  }
  for (const id of next) await patchPost(env, id, true);

  await env.STATE.put("featured", JSON.stringify(next));
  await env.STATE.put("last_run", new Date().toISOString());
  console.log(`unfeatured [${previous.join(", ")}], featured [${next.join(", ")}] from ${ids.length} posts`);
}

export default {
  async scheduled(event, env, ctx) {
    const minute = Math.floor(event.scheduledTime / 60000);
    if (minute % INTERVAL_MIN !== 0) return;
    ctx.waitUntil(rotate(env));
  },
};
