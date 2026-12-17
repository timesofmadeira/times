// tom-rotate: every 97 minutes, unfeature the posts it featured last time and
// feature 1-2 random posts from the rotation list. The list lives in KV (key
// "list") and is managed on the admin page at /admin, so changes apply at the
// next rotation with no redeploy.

import ADMIN_HTML from "./admin.html";

const API_BASE = "https://blogs.hyvor.com/api/console/v0/blog/times-of-madeira";
const INTERVAL_MIN = 97; // 1h37
const MIN_FEATURED = 1;
const MAX_FEATURED = 2;

async function loadList(env) {
  return JSON.parse((await env.STATE.get("list")) || "[]");
}

async function saveList(env, list) {
  await env.STATE.put("list", JSON.stringify(list));
}

// Post ids still to be featured in the current round, in order.
async function loadQueue(env) {
  return JSON.parse((await env.STATE.get("queue")) || "[]");
}

async function loadPostIds(env) {
  const ids = [...new Set((await loadList(env)).map((p) => p.id))];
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
  const ids = await loadPostIds(env);
  const previous = JSON.parse((await env.STATE.get("featured")) || "[]");
  const count = MIN_FEATURED + Math.floor(Math.random() * (MAX_FEATURED - MIN_FEATURED + 1));

  // Deal posts like a shuffled deck: every post gets one turn per round, and
  // a new round is only shuffled once the current one runs out. Posts shown
  // just now go to the end of the new round so they don't repeat back to back.
  let queue = (await loadQueue(env)).filter((id) => ids.includes(id));
  if (queue.length < count) {
    const round = pickRandom(ids.filter((id) => !queue.includes(id)), ids.length);
    queue = queue.concat(round.filter((id) => !previous.includes(id)), round.filter((id) => previous.includes(id)));
  }
  const next = queue.splice(0, count);
  await env.STATE.put("queue", JSON.stringify(queue));

  for (const id of previous) {
    await patchPost(env, id, false).catch((e) => console.error(`unfeature ${id}: ${e.message}`));
  }
  for (const id of next) await patchPost(env, id, true);

  await env.STATE.put("featured", JSON.stringify(next));
  await env.STATE.put("last_run", new Date().toISOString());
  console.log(`unfeatured [${previous.join(", ")}], featured [${next.join(", ")}] from ${ids.length} posts`);
  return next;
}

// --- admin -------------------------------------------------------------------

async function searchPosts(env, q) {
  const res = await fetch(`${API_BASE}/posts?search=${encodeURIComponent(q)}&limit=20`, {
    headers: { "X-API-KEY": env.HYVOR_API_KEY },
  });
  if (!res.ok) throw new Error(`search -> HTTP ${res.status}`);
  const list = await res.json();
  return (Array.isArray(list) ? list : [])
    .filter((p) => !p.is_page && p.published_at)
    .map((p) => ({ id: String(p.id), title: p.title, url: p.url, published_at: p.published_at }));
}

// Accepts a post URL or a bare slug and returns {id, title, url}.
async function resolvePost(env, input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("empty input");
  const slug = raw.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop();
  const hits = await searchPosts(env, slug);
  const hit = hits.find((p) => p.url.replace(/\/+$/, "").split("/").pop() === slug);
  if (!hit) throw new Error(`no published post found for "${slug}"`);
  return hit;
}

function nextRun() {
  const minute = Math.floor(Date.now() / 60000);
  return new Date((Math.floor(minute / INTERVAL_MIN) + 1) * INTERVAL_MIN * 60000).toISOString();
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function authorized(request, env) {
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const want = env.ADMIN_PASSWORD || "";
  if (!want || given.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= given.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

async function state(env) {
  return {
    list: await loadList(env),
    featured: JSON.parse((await env.STATE.get("featured")) || "[]"),
    last_run: await env.STATE.get("last_run"),
    next_run: nextRun(),
    interval_min: INTERVAL_MIN,
    queue_left: (await loadQueue(env)).length,
  };
}

async function api(request, env, path) {
  if (!authorized(request, env)) return json({ error: "wrong password" }, 401);

  if (request.method === "GET" && path === "/api/state") return json(await state(env));

  if (request.method === "GET" && path === "/api/search") {
    const q = new URL(request.url).searchParams.get("q") || "";
    return json(q.trim() ? await searchPosts(env, q.trim()) : []);
  }

  if (request.method === "POST" && path === "/api/posts") {
    const body = await request.json().catch(() => ({}));
    const post = await resolvePost(env, body.url || body.id);
    const list = await loadList(env);
    if (list.some((p) => p.id === post.id)) return json({ error: "already in the list", post }, 409);
    list.unshift({ ...post, added: new Date().toISOString() });
    await saveList(env, list);
    // Slot the new post into a random spot of the current round, so it gets
    // its turn this round instead of waiting for the next shuffle.
    const queue = await loadQueue(env);
    queue.splice(Math.floor(Math.random() * (queue.length + 1)), 0, post.id);
    await env.STATE.put("queue", JSON.stringify(queue));
    return json(await state(env));
  }

  const del = path.match(/^\/api\/posts\/(\d+)$/);
  if (request.method === "DELETE" && del) {
    const id = del[1];
    await saveList(env, (await loadList(env)).filter((p) => p.id !== id));
    // A removed post that is featured right now comes off the homepage at once.
    const featured = JSON.parse((await env.STATE.get("featured")) || "[]");
    if (featured.includes(id)) {
      await patchPost(env, id, false);
      await env.STATE.put("featured", JSON.stringify(featured.filter((f) => f !== id)));
    }
    return json(await state(env));
  }

  if (request.method === "POST" && path === "/api/rotate") {
    await rotate(env);
    return json(await state(env));
  }

  return json({ error: "not found" }, 404);
}

export default {
  async scheduled(event, env, ctx) {
    const minute = Math.floor(event.scheduledTime / 60000);
    if (minute % INTERVAL_MIN !== 0) return;
    ctx.waitUntil(rotate(env));
  },

  async fetch(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (path === "/" || path === "/admin") {
      return new Response(ADMIN_HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
      });
    }
    if (path.startsWith("/api/")) {
      try {
        return await api(request, env, path);
      } catch (e) {
        return json({ error: e.message }, 500);
      }
    }
    return new Response("Not found", { status: 404 });
  },
};
