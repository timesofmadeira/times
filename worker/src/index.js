// tom-rotate: every 97 minutes, unfeature the posts it featured last time and
// feature 1-2 random posts from the rotation list. The list lives in KV (key
// "list") and is managed on the admin page at /admin, so changes apply at the
// next rotation with no redeploy.
//
// It also counts clicks on the article Summary and share buttons: the theme
// (assets/script.js in the website repo) sends a beacon to POST /t, counts go
// to the D1 database tom-stats, and the admin page shows them on its Stats tab.
// Article reads work the same way through POST /v (readers and views).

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

// --- click stats -------------------------------------------------------------

const TRACK_ORIGINS = ["https://www.timesofmadeira.com", "https://timesofmadeira.com"];
const BUTTONS = ["summary", "whatsapp", "facebook", "x", "copy"];
const POSITIONS = ["top", "end"];

// YYYY-MM-DD in Madeira time, so a day matches the newsroom's day.
function madeiraDay(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Atlantic/Madeira" }).format(new Date(ms));
}

// POST /t from navigator.sendBeacon (text/plain, so no CORS preflight):
// {b: button, p: position, u: article path, t: article title}.
// Always answers 204 so a bad beacon never shows up as an error on the site.
async function track(request, env) {
  const done = new Response(null, { status: 204 });
  if (!TRACK_ORIGINS.includes(request.headers.get("Origin") || "")) return done;
  const body = await request.text().then((t) => JSON.parse(t.slice(0, 2000))).catch(() => null);
  if (!body) return done;
  const button = String(body.b || "");
  const position = String(body.p || "");
  const path = String(body.u || "").replace(/\/+$/, "");
  if (!BUTTONS.includes(button) || !POSITIONS.includes(position) || !/^\/[a-z0-9-]{1,200}$/.test(path)) return done;
  const title = String(body.t || "").trim().slice(0, 300);

  const stmts = [
    env.STATS.prepare(
      "INSERT INTO clicks (day, path, button, position, n) VALUES (?, ?, ?, ?, 1) " +
        "ON CONFLICT (day, path, button, position) DO UPDATE SET n = n + 1"
    ).bind(madeiraDay(Date.now()), path, button, position),
  ];
  if (title) stmts.push(titleStmt(env, path, title));
  await env.STATS.batch(stmts).catch((e) => console.error(`track: ${e.message}`));
  return done;
}

// Latest title per path. The WHERE skips the write when nothing changed, so
// the per-view beacon does not cost a D1 row write for the title each time.
function titleStmt(env, path, title) {
  return env.STATS.prepare(
    "INSERT INTO pages (path, title) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET title = excluded.title WHERE title IS NOT excluded.title"
  ).bind(path, title);
}

const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|bingpreview/i;

// POST /v from navigator.sendBeacon on every article page load:
// {u: article path, t: title, n: 1 if this browser has not read it before}.
async function trackView(request, env) {
  const done = new Response(null, { status: 204 });
  if (!TRACK_ORIGINS.includes(request.headers.get("Origin") || "")) return done;
  if (BOT_UA.test(request.headers.get("User-Agent") || "")) return done;
  const body = await request.text().then((t) => JSON.parse(t.slice(0, 2000))).catch(() => null);
  if (!body) return done;
  const path = String(body.u || "").replace(/\/+$/, "");
  if (!/^\/[a-z0-9-]{1,200}$/.test(path)) return done;
  const title = String(body.t || "").trim().slice(0, 300);
  const reader = body.n ? 1 : 0;

  const stmts = [
    env.STATS.prepare(
      "INSERT INTO views (day, path, readers, views) VALUES (?, ?, ?, 1) " +
        "ON CONFLICT (day, path) DO UPDATE SET readers = readers + excluded.readers, views = views + 1"
    ).bind(madeiraDay(Date.now()), path, reader),
  ];
  if (title) stmts.push(titleStmt(env, path, title));
  await env.STATS.batch(stmts).catch((e) => console.error(`view: ${e.message}`));
  return done;
}

// Counts for the last `days` days including today (0 = all time).
async function stats(env, days) {
  const since = days > 0 ? madeiraDay(Date.now() - (days - 1) * 864e5) : "0000-00-00";
  const db = env.STATS;
  const [totals, daily, readTotals, readDaily, top] = await db.batch([
    db.prepare("SELECT button, position, SUM(n) AS n FROM clicks WHERE day >= ? GROUP BY button, position").bind(since),
    db.prepare("SELECT day, button, SUM(n) AS n FROM clicks WHERE day >= ? GROUP BY day, button ORDER BY day").bind(since),
    db.prepare("SELECT COALESCE(SUM(readers), 0) AS readers, COALESCE(SUM(views), 0) AS views, COUNT(DISTINCT path) AS articles FROM views WHERE day >= ?").bind(since),
    db.prepare("SELECT day, SUM(readers) AS readers, SUM(views) AS views FROM views WHERE day >= ? GROUP BY day ORDER BY day").bind(since),
    // Every article with reads or clicks in the period, most readers first.
    db.prepare(
      "WITH v AS (SELECT path, SUM(readers) AS readers, SUM(views) AS views FROM views WHERE day >= ?1 GROUP BY path), " +
        "c AS (SELECT path, SUM(n) AS total, " +
        BUTTONS.map((b) => `SUM(CASE WHEN button = '${b}' THEN n ELSE 0 END) AS ${b}`).join(", ") +
        " FROM clicks WHERE day >= ?1 GROUP BY path), " +
        "a AS (SELECT path FROM v UNION SELECT path FROM c) " +
        "SELECT a.path, p.title, COALESCE(v.readers, 0) AS readers, COALESCE(v.views, 0) AS views, COALESCE(c.total, 0) AS total, " +
        BUTTONS.map((b) => `COALESCE(c.${b}, 0) AS ${b}`).join(", ") +
        " FROM a LEFT JOIN v ON v.path = a.path LEFT JOIN c ON c.path = a.path LEFT JOIN pages p ON p.path = a.path" +
        " ORDER BY readers DESC, total DESC LIMIT 100"
    ).bind(since),
  ]);
  return {
    days,
    since: days > 0 ? since : null,
    today: madeiraDay(Date.now()),
    totals: totals.results,
    daily: daily.results,
    reads: readTotals.results[0],
    reads_daily: readDaily.results,
    top: top.results,
  };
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

  if (request.method === "GET" && path === "/api/stats") {
    const days = parseInt(new URL(request.url).searchParams.get("days"), 10);
    return json(await stats(env, Number.isFinite(days) ? Math.max(0, Math.min(3650, days)) : 30));
  }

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
    if (path === "/t" && request.method === "POST") return track(request, env);
    if (path === "/v" && request.method === "POST") return trackView(request, env);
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
