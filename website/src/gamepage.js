// A game's own page: what the site shows when a game is clicked.
//
//   GET  /api/game/<placeId>                          the game, its picture(s), description, figures and servers
//   GET  /api/game-thumb/<placeId>/<n>                one of its pictures
//   POST /api/admin/game-info    { placeId, description?, removeThumb? }   (admin)
//   PUT  /api/admin/game-thumb/<placeId>              a .png / .jpg / .webp, up to 3 MB (admin)
//
// The text and the picture list are in the state store ("game-info"), the
// pictures in R2 (game-thumbs/<placeId>/<n>). Who is in which server comes
// from the presence table the host's PC fills (db.js, `online`); the visit
// count is bumped by every join (host.js).
import * as accounts from "./accounts.js";
import { all, first, getState, setState } from "./db.js";
import { audit } from "./admin.js";
import { bodyJson, bytes, json } from "./http.js";
import { gamesList } from "./portal.js";
import { check, ipOf } from "./ratelimit.js";

const MAX_THUMBS = 8, MAX_PICTURE = 3 * 1024 * 1024;
const info = async (env) => (await getState(env, "game-info", {})).value;
const thumbKey = (placeId, n) => `game-thumbs/${placeId}/${n}`;

/** The picture's type from its first bytes (a name or a header the sender made up is not trusted), or null. */
function pictureType(b) {
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP") return "image/webp";
  return null;
}
const clean = (text, max) => String(text ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max).trim();

/** A short, stable id for a server ("1818:2" -> "4c35-43a6"), like the ones Roblox shows. */
async function shortId(key) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`server:${key}`)));
  const hex = [...digest.subarray(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

export async function handle(c) {
  const { path, method, env } = c;
  let m;
  if ((m = /^\/api\/game-thumb\/(\d+)\/(\d+)$/.exec(path)) && method === "GET") {
    const object = await env.FILES.get(thumbKey(Number(m[1]), Number(m[2])));
    if (!object) return json(404, { error: "no picture" });
    return bytes(object.body, object.httpMetadata?.contentType ?? "image/png", { "Cache-Control": "max-age=3600", "X-Content-Type-Options": "nosniff" });
  }

  if ((m = /^\/api\/game\/(\d+)$/.exec(path)) && method === "GET") {
    const placeId = Number(m[1]);
    if (!Number.isSafeInteger(placeId)) return json(400, { error: "That is not a game id." });
    const slowed = await check(c, "that", [["soft", `gamepage:${ipOf(c)}`, 90, 60]]);
    if (slowed) return slowed;
    const me = await accounts.accountFor(c);
    const game = (await gamesList(env, me)).find((g) => g.placeId === placeId);
    if (!game) return json(404, { error: "No such game." });
    const extra = (await info(env))[placeId] ?? {};
    // Who is where: the presence rows of this place, grouped by server ("local-1818:2" is server 1818:2).
    const rows = await all(env, "SELECT user_id, game_id FROM online WHERE place_id = ? AND updated > ?", placeId, Date.now() - 15 * 60e3);
    const groups = new Map();
    for (const row of rows) {
      const key = String(row.game_id ?? "").replace(/^local-/, "") || String(placeId);
      (groups.get(key) ?? groups.set(key, []).get(key)).push(row.user_id);
    }
    // Each server's random id, from the host (a server of an older host has none yet: the old number-derived one).
    const jobs = new Map((await all(env, "SELECT game_id, job FROM server_jobs")).map((r) => [String(r.game_id), r.job]));
    const servers = [];
    for (const [key, users] of groups) {
      const n = Number(key.split(":")[1] ?? 1) || 1;
      if (n >= 50) continue; // a private server (private.js): not listed
      const job = jobs.get(`local-${key}`) ?? jobs.get(key) ?? null;
      servers.push({ id: key, n, tag: job ?? await shortId(key), job, players: users.length, users: users.slice(0, 40) });
    }
    servers.sort((a, b) => b.players - a.players || a.n - b.n);
    const visits = (await first(env, "SELECT visits FROM place_stats WHERE place_id = ?", placeId))?.visits ?? 0;
    return json(200, {
      game: { placeId, name: game.name, genre: game.genre, adult: Boolean(game.adult), playtest: Boolean(game.playtest), online: game.online !== false, players: game.players ?? 0,
        maxPlayers: game.maxPlayers ?? null, maxServers: game.maxServers ?? null, visits, description: extra.description ?? "",
        thumbs: (extra.thumbs ?? []).map((n) => `/api/game-thumb/${placeId}/${n}`), updated: extra.updated ?? null },
      servers
    }, { "Cache-Control": "no-store" });
  }

  // ---- the admin's side ----
  if (!path.startsWith("/api/admin/game-")) return null;
  const me = await accounts.accountFor(c);
  if (!accounts.isAdmin(me)) return json(me ? 403 : 401, { error: accounts.isCoAdmin(me) ? "Game pages are managed by the owner only." : "Admins only." });
  if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  const known = async (placeId) => (await gamesList(env, me)).some((g) => g.placeId === placeId);

  if ((m = /^\/api\/admin\/game-thumb\/(\d+)$/.exec(path)) && method === "PUT") {
    const placeId = Number(m[1]);
    if (!(await known(placeId))) return json(404, { error: "No such game." });
    const declared = Number(c.request.headers.get("Content-Length") ?? 0);
    if (declared > MAX_PICTURE) return json(413, { error: "Pictures are up to 3 MB." });
    const data = new Uint8Array(await c.request.arrayBuffer());
    if (data.byteLength > MAX_PICTURE) return json(413, { error: "Pictures are up to 3 MB." });
    if (!pictureType(data)) return json(400, { error: "That is not a PNG, JPEG or WebP picture." });
    const store = await info(env);
    const entry = store[placeId] ?? { description: "", thumbs: [], next: 1 };
    if ((entry.thumbs ?? []).length >= MAX_THUMBS) return json(400, { error: `A game has up to ${MAX_THUMBS} pictures. Remove one first.` });
    const n = entry.next ?? ((entry.thumbs ?? []).reduce((a, b) => Math.max(a, b), 0) + 1);
    await env.FILES.put(thumbKey(placeId, n), data, { httpMetadata: { contentType: pictureType(data) } });
    store[placeId] = { ...entry, thumbs: [...(entry.thumbs ?? []), n], next: n + 1, updated: Date.now() };
    await setState(env, "game-info", store);
    await audit(env, me, "game picture added", `${placeId}`);
    return json(200, { thumbs: store[placeId].thumbs.map((t) => `/api/game-thumb/${placeId}/${t}`) });
  }

  if (path === "/api/admin/game-info" && method === "POST") {
    const body = await bodyJson(c.request, 64 * 1024);
    const placeId = Number(body.placeId);
    if (!Number.isSafeInteger(placeId) || !(await known(placeId))) return json(404, { error: "No such game." });
    const store = await info(env);
    const entry = store[placeId] ?? { description: "", thumbs: [], next: 1 };
    if (body.description !== undefined) entry.description = clean(body.description, 2000);
    if (body.removeThumb !== undefined) {
      const n = Number(body.removeThumb);
      if ((entry.thumbs ?? []).includes(n)) { entry.thumbs = entry.thumbs.filter((t) => t !== n); await env.FILES.delete(thumbKey(placeId, n)); }
    }
    if (Array.isArray(body.order) && body.order.every((n) => (entry.thumbs ?? []).includes(Number(n)))) {
      const picked = body.order.map(Number);
      entry.thumbs = [...new Set([...picked, ...entry.thumbs])];
    }
    entry.updated = Date.now();
    store[placeId] = entry;
    await setState(env, "game-info", store);
    await audit(env, me, "game page changed", String(placeId));
    return json(200, { description: entry.description, thumbs: (entry.thumbs ?? []).map((n) => ({ n, url: `/api/game-thumb/${placeId}/${n}` })) });
  }
  return json(404, { error: "Unknown admin action." });
}
