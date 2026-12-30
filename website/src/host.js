// The host's PC (server/tools/host-online.mjs): only the game servers run there.
// It registers its Cloudflare tunnel here, and this Worker forwards the game
// itself to it: the join (/v1/join-game, with the signed-in player and their
// outfit), the game's WebSocket (/rna, /api/rna/token). Everything else is
// answered here, so the site stays up while the PC is off.
//
// The PC proves itself with its host key (cloudflare-host-key.txt): the
// Worker keeps only sha256("register:" + key) (secret HOST_KEY_HASH). Calls
// from the PC carry X-Reggie-Key; calls to it carry X-Reggie-Proxy, a token
// derived from the key, which server.mjs checks.
import VPS_INSTALL from "../app/vps-install.client.sh"; // as text (website/tools/build.mjs)
import { batch, casState, first, getState, run, setState } from "./db.js";
import { MODEL_TYPES, blobBytes, blobKey, forgetAdultAssets, idsInModel, importAssets, measureAssets, parseModel, xmlModel } from "./assets.js";
import { ADMIN_USERNAME, accountFor, banMessage, canPlaytest, displayNameOf, idOfName, insertUser, renumberAccounts, updateUser, userById } from "./accounts.js";
import * as chatLog from "./chatlog.js";
import * as fpsLog from "./fpslog.js";
import { addFlag } from "./flags.js";
import { banIfListed, linkNeeded as discordLinkNeeded } from "./discord.js";
import * as hostLog from "./hostlog.js";
import { audit, changePlace, playtestPlaces, renamePlace, robloxCookie, sitePlaces, storePlace } from "./admin.js";
import { avatarOf, outfitSpec, saveItem, scene, specOf } from "./portal.js";
import { seal } from "./crypto.js";
import { adultPlaces, canFreeUse, isAdult } from "./age.js";
import { joinBlock } from "./comingsoon.js";
import { MINUTES_PLACES, creditStatement, minutesOf } from "./minutes.js";
import { access as privateAccess } from "./private.js";
import { hasAge, isMinor, tagOf } from "../../server/gameserver/profile-rules.mjs";
import { check, ipOf, soft } from "./ratelimit.js";
import { ISOLATION, bodyJson, cookieOf, json, sameText, sha256hex } from "./http.js";

let cachedHost = null;
export async function currentHost(env) {
  if (cachedHost && cachedHost.until > Date.now()) return cachedHost.value;
  const value = await env.HOST.get("host", { type: "json", cacheTtl: 30 });
  cachedHost = { value, until: Date.now() + 10_000 };
  return value;
}

async function keyOk(env, key) {
  return Boolean(env.HOST_KEY_HASH && key && sameText(await sha256hex(`register:${key}`), env.HOST_KEY_HASH));
}
/** True for a request from the host's PC (its host key). */
export const fromHostPC = (c) => keyOk(c.env, c.request.headers.get("X-Reggie-Key") ?? "");

/** Things other modules hang on host events (friends.js: what a player who joins is told about the friends already in the game). */
export const hooks = { presence: null };

/** POST to the host's PC (friend events); quietly nothing while it is offline. */
export async function tellHost(env, path, body) {
  const host = await currentHost(env);
  if (!host) return;
  await fetch(new URL(path, host.origin), { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Proxy": host.proxyToken }, body: JSON.stringify(body) }).catch(() => {});
}

/** Forwards the request to the host's PC; `extra` headers are added; `body`: the body already read. */
export async function forward(c, extra = {}, body = undefined) {
  const host = await currentHost(c.env);
  if (!host) return offline(c);
  const headers = new Headers();
  for (const [name, value] of c.request.headers) if (!/^(host$|cf-|x-forwarded-|x-real-ip|x-reggie-)/i.test(name)) headers.set(name, value);
  headers.set("X-Reggie-Proxy", host.proxyToken);
  headers.set("X-Forwarded-Host", c.url.host);
  headers.set("X-Forwarded-Proto", c.url.protocol.replace(":", ""));
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  if (body !== undefined) headers.delete("content-length");
  let response;
  try {
    response = await fetch(new URL(c.url.pathname + c.url.search, host.origin), {
      method: c.method, headers, redirect: "manual", body: c.method === "GET" || c.method === "HEAD" ? null : body !== undefined ? body : c.request.body
    });
  } catch {
    return offline(c);
  }
  return response.status === 530 ? offline(c) : response;
}

function offline(c) {
  return json(503, { error: "The game server is offline. Try again when the host's PC is on." }, { "Retry-After": "30" });
}

const b64url = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The join: the PC builds it, for the signed-in player (or a guest). */
async function join(c) {
  const me = await accountFor(c);
  if (c.banned) return json(403, { error: banMessage(c.banned) });
  // The coming soon screen (comingsoon.js): only the admin and early testers join.
  const closed = await joinBlock(c.env, me);
  if (closed) return json(403, { error: closed });
  // The place: the engine sends it in the body, which the PC reads too, so
  // the body is read here and forwarded as it is.
  const body = c.method === "POST" ? await c.request.text() : undefined;
  if (body && body.length > 64 * 1024) return json(413, { error: "Too large." });
  // A game id is a whole number. Anything else ("1234:2" read as no id at all) would skip the
  // 18+ check and the server limits below, so it is refused here.
  let placeId = null, rawPlace;
  try { rawPlace = JSON.parse(body || "{}").placeId; } catch {}
  rawPlace ??= c.url.searchParams.get("placeId");
  if (rawPlace !== undefined && rawPlace !== null && rawPlace !== "") {
    placeId = Number(rawPlace);
    if (!Number.isSafeInteger(placeId) || placeId <= 0) return json(400, { error: "That is not a game id." });
  }
  // Each join can start a game server on the host's PC: a few a minute per address.
  const fast = await check(c, "joining", [["soft", `join:${ipOf(c)}`, 30, 60]], { me });
  if (fast) return fast;
  // No guests: a game is joined signed in (the play page says so before the engine loads: client/web/boot.js).
  if (!me) return json(401, { error: "Sign in to play." });
  // Every account says its age first (the site holds it on Settings until it does).
  if (me && !hasAge(me)) return json(403, { error: "Set your age in Settings before you play." });
  // Discord (discord.js): an account linked to a Discord account on the ban list is banned now; one without a link can't play.
  const discordBan = await banIfListed(c.env, me);
  if (discordBan) return json(403, { error: banMessage(discordBan) });
  if (await discordLinkNeeded(c.env, me)) return json(403, { error: "Connect your Discord account in Settings before you play." });
  // How many players one server of this place takes (admin panel, 5.18), and whether it has name tags.
  const place = (await sitePlaces(c.env)).find((p) => p.placeId === placeId);
  // 18+ games (age.js): only accounts that passed the age check. The PC checks the claim again.
  const adult = placeId !== null && (await adultPlaces(c.env)).includes(placeId);
  // 18+ games: never an account whose profile says under 18, and never a guest. A refused under-18 account
  // is named in the admin log (once in 10 minutes each), so it can be banned. (A game with name tags used to
  // be closed to them too, also while its 18+ switch was off for testing: not since 2026-12-08.)
  if (adult) {
    if (!me) return json(403, { error: "Sign in to play this game." });
    if (isMinor(me)) {
      if (soft(`minor-log:${me.id}`, 1, 600).ok) await audit(c.env, me, "under-18 join refused", `@${me.name} (id ${me.id}, profile age ${me.age}) tried to join ${place?.name ?? "game"} (${placeId})`);
      return json(403, { error: "This game is for adults (18+)." });
    }
  }
  if (adult && !isAdult(me)) {
    return json(403, { error: me ? "This game is for verified adults (18+). Verify your age in Settings to play it." : "This game is for verified adults (18+). Sign in and verify your age to play it." });
  }
  // Games in playtesting (admin panel): the admins and playtesters only.
  if (placeId !== null && (await playtestPlaces(c.env)).includes(placeId) && !canPlaytest(me)) return json(403, { error: "This game is in playtesting: only playtesters can join it for now." });
  const maxPlayers = place?.maxPlayers ?? null;
  const player = me
    // tag: what a game's name tag shows (its age, under 18 too, and its gender), for games with tags on.
    ? { userId: me.id, userName: me.name, displayName: displayNameOf(me), avatar: await outfitSpec(c.env, me.id), verified: Boolean(me.verified), tag: { ...tagOf(me), freeUse: me.freeUse === true && canFreeUse(me), minutes: await minutesOf(c.env, me.id) } }
    : { guest: true }; // (not reached: a join without an account is refused above)
  if (adult) { player.adultOk = true; player.placeId = placeId; }
  if (maxPlayers) { player.maxPlayers = maxPlayers; player.maxServers = place.maxServers ?? 1; }
  // A server picked on the game's page (Servers tab: Join): "<placeId>|<server>", for this game only. The PC checks it again and falls back to any server with room.
  // (with the server's random id when the page knows it: "<placeId>|<server>|<id>", so a server that has restarted since is not joined by its old name)
  const wanted = /^(\d+)\|(\d+(?::\d{1,2})?)(?:\|([0-9a-f]{4}(?:-[0-9a-f]{4}){2}))?$/.exec(cookieOf(c.request, "reggie_server") ?? "");
  if (wanted && placeId !== null && Number(wanted[1]) === placeId && (wanted[2] === String(placeId) || wanted[2].startsWith(`${placeId}:`))) {
    player.server = wanted[2];
    if (wanted[3]) player.job = wanted[3];
  }
  // A private server (private.js), picked on the game's page: "<placeId>|p<id>". Only its owner, the players on its list and (when the
  // owner allows it) the owner's friends; it doesn't count against the game's server limit (server.mjs: player.private).
  const privatePick = /^(\d+)\|p(\d{1,12})$/.exec(cookieOf(c.request, "reggie_server") ?? "");
  if (privatePick && placeId !== null && Number(privatePick[1]) === placeId) {
    const allowed = await privateAccess(c.env, me, placeId, Number(privatePick[2]));
    if (allowed.error) return json(403, { error: allowed.error });
    player.server = allowed.server;
    player.private = true;
    player.privateUntil = allowed.until;
    delete player.job;
  }
  // Every join counts as a visit on the game's page.
  if (placeId !== null) c.ctx.waitUntil(run(c.env, "INSERT INTO place_stats (place_id, visits) VALUES (?, 1) ON CONFLICT(place_id) DO UPDATE SET visits = visits + 1", placeId).catch(() => {}));
  return forward(c, { "X-Reggie-Player": b64url(JSON.stringify(player)) }, body);
}

export async function handle(c) {
  const { path, method, env } = c;
  if (path === "/v1/join-game") return join(c);
  // The loading screen asks whether the game server it joined has started (server.mjs).
  if (path === "/api/server-ready" && method === "GET") {
    const fast = await check(c, "that", [["soft", `server-ready:${ipOf(c)}`, 150, 60]]);
    return fast ?? forward(c);
  }
  if (path === "/rna" || path === "/api/rna/token") {
    const fast = await check(c, "connecting", [["soft", `rna:${ipOf(c)}`, 60, 60]]);
    return fast ?? forward(c);
  }
  // A server's one-line install (tools/linux/README.md): GET /install/<one-time code> answers the bash script, holding the host
  // key encrypted under the code (POST /__host/install-code); this Worker can't read it.
  const install = /^\/install\/([A-Za-z0-9]{24,64})$/.exec(path);
  if (install && method === "GET") {
    const id = await sha256Hex(`install-id:${install[1]}`);
    const sealed = await env.HOST.get(`install:${id}`, { type: "json" });
    const text = sealed
      ? VPS_INSTALL.replace("__SITE__", new URL(c.request.url).origin).replace("__CODE__", install[1]).replace("__IV__", sealed.iv).replace("__DATA__", sealed.data)
      : "#!/bin/bash\necho 'This install link has expired or was already used. Ask for a new one.' >&2\nexit 1\n";
    return new Response(text, { status: sealed ? 200 : 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (path === "/join") {
    const places = (await getState(env, "places", [])).value;
    return new Response(null, { status: 302, headers: { ...ISOLATION, Location: `/play/${Number(c.url.searchParams.get("placeId")) || places[0]?.placeId || 1818}` } });
  }
  if (!path.startsWith("/__host")) return null;

  // The named tunnel the host runs (server/tools/host-online.mjs): { token, hostname, id }, kept in KV "tunnel", for the host key only.
  if (path === "/__host/tunnel" && method === "POST") {
    const body = await bodyJson(c.request, 4096);
    if (!(await keyOk(env, String(body.key ?? "")))) return json(403, { error: "Wrong host key." });
    const raw = await env.HOST.get("tunnel");
    return json(200, raw ? JSON.parse(raw) : { token: null });
  }
  // A restart the host's PC announced (server/tools/host-online.mjs: a 5-minute countdown), for the play page's bar (client/web/boot.js):
  // { at } in ms, or null. Kept a minute past its time, so a page that asks while the servers restart still says so.
  if (path === "/__host/restart" && method === "GET") {
    const at = Number(await env.HOST.get("restart", { cacheTtl: 30 })) || 0;
    return json(200, { at: at > Date.now() - 60_000 ? at : null }, { "Cache-Control": "no-store" });
  }
  if (path === "/__host/status") {
    const host = await currentHost(env);
    return json(200, { online: Boolean(host), since: host?.at ?? null });
  }
  // Registration: { key, origin | null, places?, defaultOutfit? }.
  if (path === "/__host" && method === "POST") {
    const body = await bodyJson(c.request, 1024 * 1024);
    const key = String(body.key ?? "");
    if (!(await keyOk(env, key))) return json(403, { error: "Wrong host key." });
    if (body.origin === null) {
      await env.HOST.delete("host");
      cachedHost = null;
      await run(env, "DELETE FROM online");
      return json(200, { ok: true, online: false });
    }
    let origin;
    try { origin = new URL(String(body.origin)).origin; } catch { return json(400, { error: "origin must be a URL." }); }
    if (!origin.startsWith("https://") && env.DEV_ALLOW_HTTP !== "1") return json(400, { error: "origin must be https." });
    const proxyToken = await sha256hex(`proxy:${key}`);
    const check = await fetch(`${origin}/api/state`, { headers: { "X-Reggie-Proxy": proxyToken } }).catch((error) => ({ ok: false, status: String(error) }));
    if (!check.ok) return json(502, { error: `The site can't reach ${origin} yet (${check.status}).` });
    const host = { origin, proxyToken, at: Date.now() };
    await env.HOST.put("host", JSON.stringify(host));
    cachedHost = { value: host, until: Date.now() + 10_000 };
    if (Array.isArray(body.places)) await setState(env, "places", body.places.filter((p) => Number(p?.placeId)).map((p) => ({ placeId: Number(p.placeId), name: String(p.name ?? p.placeId), genre: String(p.genre ?? "Game") })));
    if (body.defaultOutfit && typeof body.defaultOutfit === "object") await setState(env, "default-outfit", body.defaultOutfit);
    return json(200, { ok: true, online: true, site: c.url.origin });
  }

  // Everything below is the PC talking: X-Reggie-Key.
  if (!(await keyOk(env, c.request.headers.get("X-Reggie-Key") ?? ""))) return json(403, { error: "Wrong host key." });

  // The restart countdown (above): POST { at } (ms, up to an hour away) starts it, { at: null } ends it.
  if (path === "/__host/restart" && method === "POST") {
    const at = Number((await bodyJson(c.request, 1024)).at) || 0;
    if (at > Date.now() && at < Date.now() + 3.6e6) await env.HOST.put("restart", String(Math.round(at)), { expirationTtl: 7200 });
    else await env.HOST.delete("restart");
    return json(200, { ok: true });
  }

  // ---- a server's install code (GET /install/<code> above): { id: sha256("install-id:" + code), iv, data } for 24 hours ----
  if (path === "/__host/install-code" && method === "POST") {
    const body = await bodyJson(c.request, 64 * 1024);
    if (!/^[0-9a-f]{64}$/.test(body?.id ?? "") || typeof body.iv !== "string" || typeof body.data !== "string" || body.data.length > 4096) return json(400, { error: "Send { id, iv, data }." });
    await env.HOST.put(`install:${body.id}`, JSON.stringify({ iv: body.iv, data: body.data }), { expirationTtl: 24 * 3600 });
    return json(200, { ok: true });
  }
  if (path === "/__host/install-done" && method === "POST") {
    const body = await bodyJson(c.request, 4096);
    if (/^[0-9a-f]{64}$/.test(body?.id ?? "")) await env.HOST.delete(`install:${body.id}`);
    return json(200, { ok: true });
  }
  // ---- the game saves (data/datastores) handed from one host to the next: { at, files: { name: base64 } } ----
  if (path === "/__host/saves" && method === "PUT") {
    const text = await c.request.text();
    if (text.length > 50 * 1024 * 1024) return json(413, { error: "Too large." });
    try { JSON.parse(text); } catch { return json(400, { error: "Not JSON." }); }
    await env.FILES.put("host/saves.json", text, { httpMetadata: { contentType: "application/json" } });
    return json(200, { ok: true });
  }
  if (path === "/__host/saves" && method === "GET") {
    const object = await env.FILES.get("host/saves.json");
    return object ? new Response(object.body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }) : json(404, { error: "No saves stored." });
  }

  // ---- updates for the host's PC (website/tools/publish-update.mjs, server/tools/host-update.mjs) ----
  // The program files of a release, each stored once in R2 under its SHA-256, and the release's manifest. The manifest is signed
  // with a key made from the host key (HMAC), which this Worker never has: the PC only installs what the key's owner published.
  if (path === "/__host/update" && method === "GET") {
    const object = await env.FILES.get("updates/manifest.json");
    return object ? new Response(object.body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }) : json(404, { error: "No update published." });
  }
  if (path === "/__host/update" && method === "POST") {
    const text = await c.request.text();
    if (text.length > 4 * 1024 * 1024) return json(413, { error: "Too large." });
    let body;
    try { body = JSON.parse(text); } catch { return json(400, { error: "Not JSON." }); }
    if (typeof body?.manifest !== "string" || !/^[0-9a-f]{64}$/.test(body?.signature ?? "")) return json(400, { error: "Send { manifest, signature }." });
    const files = JSON.parse(body.manifest).files ?? {};
    // What R2 holds, listed 1,000 at a time (a release has thousands of files: one lookup each would run out of time).
    const stored = new Set();
    let cursor;
    do {
      const page = await env.FILES.list({ prefix: "updates/files/", cursor, limit: 1000 });
      for (const object of page.objects) stored.add(object.key.slice("updates/files/".length));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    const missing = [...new Set(Object.values(files).map((entry) => entry.sha256))].filter((hash) => !stored.has(hash));
    if (missing.length) return json(409, { error: "Upload these files first.", missing });
    await env.FILES.put("updates/manifest.json", text, { httpMetadata: { contentType: "application/json" } });
    return json(200, { ok: true, files: Object.keys(files).length });
  }
  const updateFile = /^\/__host\/update-file\/([0-9a-f]{64})$/.exec(path);
  if (updateFile && method === "GET") {
    const object = await env.FILES.get(`updates/files/${updateFile[1]}`);
    return object ? new Response(object.body, { headers: { "Content-Type": "application/octet-stream" } }) : json(404, { error: "No such file." });
  }
  if (updateFile && method === "HEAD") return new Response(null, { status: (await env.FILES.head(`updates/files/${updateFile[1]}`)) ? 200 : 404 });
  if (updateFile && method === "PUT") {
    const bytes = await c.request.arrayBuffer();
    if (bytes.byteLength > 90 * 1024 * 1024) return json(413, { error: "Too large." });
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hash !== updateFile[1]) return json(400, { error: "The bytes don't match the hash." });
    await env.FILES.put(`updates/files/${hash}`, bytes);
    return json(200, { ok: true });
  }

  // The games' chat for the admin's chat monitor (chatlog.js): { entries: [{ at, place, server, uid, name, dn, kind, to, scope, room, text }] }.
  if (path === "/__host/chatlog" && method === "POST") {
    const body = await bodyJson(c.request, 512 * 1024);
    return json(200, { stored: await chatLog.store(env, body.entries) });
  }

  // The host PC's log (hostlog.js): POST { lines: [{ at, line }] } from server.mjs; GET ?after=&before=&limit=&q=&since= to read it
  // with the host key (server/tools/host-log.mjs).
  if (path === "/__host/log" && method === "POST") {
    const body = await bodyJson(c.request, 2 * 1024 * 1024);
    return json(200, { stored: await hostLog.store(env, body.lines) });
  }
  if (path === "/__host/log" && method === "GET") {
    const q = c.url.searchParams;
    return json(200, { rows: await hostLog.list(env, { after: Number(q.get("after")) || 0, before: Number(q.get("before")) || 0, limit: Number(q.get("limit")) || 500, q: q.get("q") ?? "", since: Number(q.get("since")) || 0 }) });
  }

  // The Discord ban list from the host's side (discord.js; the same as the admin panel's "Add to the list"): { text } adds the
  // pasted ids and usernames, and bans accounts already linked to them.
  if (path === "/__host/discord-bans" && method === "POST") {
    const body = await bodyJson(c.request, 512 * 1024);
    const { parseList, setBans } = await import("./discord.js");
    const parsed = parseList(body.text);
    if (!parsed.length) return json(400, { error: "No Discord ids or usernames found." });
    const result = await setBans(env, parsed, { replace: false, by: "host" });
    await audit(env, null, "Discord ban list added to (host)", `${result.added} added, ${result.total} in all${result.banned.length ? `; banned ${result.banned.join(", ")}` : ""}`);
    return json(200, result);
  }

  // The players' FPS reports for the admin panel (fpslog.js): { entries: [{ at, place, server, uid, fps, low, worst, ... }] }.
  // A player's lag report (server/tools/client-scripts/lag-report): { uid, place, at, text }; the newest one of each player is kept (fpslog.js).
  if (path === "/__host/lagreport" && method === "POST") {
    const body = await bodyJson(c.request, 64 * 1024);
    return json(200, { stored: await fpsLog.storeLag(env, body) });
  }
  if (path === "/__host/fpslog" && method === "POST") {
    const body = await bodyJson(c.request, 512 * 1024);
    return json(200, { stored: await fpsLog.store(env, body.entries) });
  }

  // Two synced players the game server took out for an age gap (server/tools/server-scripts/age-gap): { players: [{ userId, name, age }, ...], place }.
  // Both accounts are flagged for the admin panel (flags.js).
  if (path === "/__host/flag" && method === "POST") {
    const body = await bodyJson(c.request, 8 * 1024);
    const people = Array.isArray(body.players) ? body.players.slice(0, 4) : [];
    // A flag only (kind "age-request" or "unsynced-pair", the game servers' age-gap and anim-groups scripts; "remote-abuse", GOATED refusing
    // remotes a real client never sends, server/tools/places/goatedech-remote-security.json): one entry per account, nobody was kicked.
    if (body.kind === "age-request" || body.kind === "unsynced-pair" || body.kind === "remote-abuse") {
      for (const p of people) await addFlag(env, { kind: body.kind, userId: p.userId, name: p.name, detail: body.detail });
      return json(200, { flagged: people.length });
    }
    for (const p of people) {
      const others = people.filter((o) => o !== p).map((o) => `${String(o.name ?? "").slice(0, 30)} (${Number(o.age) || "?"})`).join(", ");
      await addFlag(env, { kind: "age-gap", userId: p.userId, name: p.name, detail: `${Number(p.age) || "?"}, synced with ${others}: kicked` });
    }
    return json(200, { flagged: people.length });
  }

  // Who is in a game: { userId, online, placeId, gameId, name, displayName }.
  if (path === "/__host/presence" && method === "POST") {
    const p = await bodyJson(c.request);
    if (!Number(p.userId)) return json(400, { error: "userId" });
    if (p.online) await run(env, "INSERT OR REPLACE INTO online (user_id, place_id, game_id, data, updated) VALUES (?, ?, ?, ?, ?)",
      Number(p.userId), Number(p.placeId) || null, String(p.gameId ?? ""), await seal(env, `online:${Number(p.userId)}`, { name: String(p.name ?? ""), displayName: String(p.displayName ?? "") }), Date.now());
    else await run(env, "DELETE FROM online WHERE user_id = ?", Number(p.userId));
    if (p.online) hooks.presence?.(c, Number(p.userId), String(p.gameId ?? ""));
    if (p.online && /^[0-9a-f]{4}(-[0-9a-f]{4}){2}$/.test(String(p.jobId ?? ""))) await run(env, "INSERT OR REPLACE INTO server_jobs (game_id, job, updated) VALUES (?, ?, ?)", String(p.gameId ?? ""), String(p.jobId), Date.now());
    return json(200, { ok: true });
  }
  // Everyone in a game right now, sent every 20 s by the host (server.mjs syncPresence): { at, players: [{ userId, placeId, gameId, name, displayName }] }.
  // The join and leave calls above can be lost (a failed request, a restart, a connection that dropped), and a row older than the
  // 15 minutes the pages look back over made a player who stayed longer disappear, so this makes the table what the host says:
  // every player listed gets a fresh row, and a row older than this call (a leave that never arrived) is removed.
  if (path === "/__host/presence-sync" && method === "POST") {
    const body = await bodyJson(c.request, 512 * 1024);
    const at = Number(body.at) || Date.now();
    const players = (Array.isArray(body.players) ? body.players : []).filter((p) => Number(p?.userId)).slice(0, 2000);
    const statements = [];
    for (const p of players) {
      statements.push(env.DB.prepare("INSERT OR REPLACE INTO online (user_id, place_id, game_id, data, updated) VALUES (?, ?, ?, ?, ?)").bind(
        Number(p.userId), Number(p.placeId) || null, String(p.gameId ?? ""), await seal(env, `online:${Number(p.userId)}`, { name: String(p.name ?? ""), displayName: String(p.displayName ?? "") }), Date.now()));
    }
    // (a row written after this list was made, a join that arrived meanwhile, is kept)
    statements.push(env.DB.prepare("DELETE FROM online WHERE updated < ?").bind(at - 3000));
    // Minutes: time in a game that counts (minutes.js), credited as the time since the last list that had the player (90 s at most).
    for (const p of players) if (MINUTES_PLACES.includes(Number(p.placeId))) statements.push(creditStatement(env, Number(p.userId), Date.now()));
    // The servers' random ids: the ones in the list now, and the ones of servers that are gone removed.
    for (const [gameId, job] of Object.entries(body.jobs ?? {}).slice(0, 200)) {
      if (/^[0-9a-f]{4}(-[0-9a-f]{4}){2}$/.test(String(job))) statements.push(env.DB.prepare("INSERT OR REPLACE INTO server_jobs (game_id, job, updated) VALUES (?, ?, ?)").bind(String(gameId), String(job), Date.now()));
    }
    statements.push(env.DB.prepare("DELETE FROM server_jobs WHERE updated < ?").bind(at - 3000));
    await batch(env, statements);
    return json(200, { ok: true, players: players.length });
  }
  // The PC's asset store index (assets/index.json): rows added here; the answer
  // lists the blobs R2 doesn't have yet, for PUT /__host/blob/<hash>.
  if (path === "/__host/assets" && method === "POST") {
    const index = await bodyJson(c.request, 32 * 1024 * 1024);
    const statements = [];
    const blobs = new Set();
    // Ids taken off the site on purpose (POST /__host/purge) are not taken back.
    const removed = new Set(((await env.DB.prepare("SELECT id FROM assets_removed").all()).results ?? []).map((r) => Number(r.id)));
    for (const [id, e] of Object.entries(index.ids ?? {})) {
      if (!Number(id) || removed.has(Number(id)) || !/^[0-9a-f]{16,64}$/i.test(e?.hash ?? "")) continue;
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO assets (id, hash, type, size) VALUES (?, ?, ?, ?)").bind(Number(id), e.hash, Number(e.assetTypeId ?? 0), Number(e.size ?? 0)));
      blobs.add(e.hash);
    }
    for (const [hash, e] of Object.entries(index.hashes ?? {})) {
      if (!/^[0-9a-f]{16,64}$/i.test(e?.hash ?? "")) continue;
      statements.push(env.DB.prepare("INSERT OR REPLACE INTO asset_hashes (hash, blob, type, specifier) VALUES (?, ?, ?, ?)").bind(hash, e.hash, Number(e.assetTypeId ?? 0), e.specifier ? JSON.stringify(e.specifier) : null));
      blobs.add(e.hash);
    }
    for (const [id, reps] of Object.entries(index.reps ?? {})) {
      if (removed.has(Number(id))) continue;
      for (const [rep, e] of Object.entries(reps ?? {})) {
        if (!/^[0-9a-f]{16,64}$/i.test(e?.hash ?? "")) continue;
        statements.push(env.DB.prepare("INSERT OR REPLACE INTO asset_reps (id, rep, blob, specifier) VALUES (?, ?, ?, ?)").bind(Number(id), rep, e.hash, e.specifier ? JSON.stringify(e.specifier) : null));
        blobs.add(e.hash);
      }
    }
    await batch(env, statements);
    const have = new Set();
    const list = [...blobs];
    for (let i = 0; i < list.length; i += 90) {
      const part = list.slice(i, i + 90);
      for (const r of (await env.DB.prepare(`SELECT hash FROM blobs WHERE hash IN (${part.map(() => "?").join(",")})`).bind(...part).all()).results ?? []) have.add(r.hash);
    }
    return json(200, { rows: statements.length, missing: list.filter((h) => !have.has(h)) });
  }
  // A co-admin: { username, coadmin: true | false } (everything of the admin's but games; see accounts.js isCoAdmin).
  if (path === "/__host/coadmin" && method === "POST") {
    const body = await bodyJson(c.request);
    const id = await idOfName(env, String(body.username ?? ""));
    if (!id) return json(404, { error: "No account with that username on the site." });
    const current = await userById(env, id);
    if (current.role === "admin") return json(400, { error: "That account is the admin." });
    const user = await updateUser(env, id, { role: body.coadmin === false ? null : "coadmin" });
    await audit(env, null, body.coadmin === false ? "co-admin role taken" : "co-admin role given", `@${user.name}`);
    return json(200, { ok: true, name: user.name, coadmin: user.role === "coadmin" });
  }
  // Reggie Coins as a prize, the same as the panel's Give coins: { text, coins, gift } (shop.js giftCoins).
  if (path === "/__host/give-coins" && method === "POST") {
    const body = await bodyJson(c.request);
    const { giftCoins } = await import("./shop.js");
    let result;
    try { result = await giftCoins(env, body.text, body.coins, body.gift); } catch (error) { return json(400, { error: error.message }); }
    await audit(env, null, "coins given", `${result.coins} (${result.gift}) to ${result.given.join(", ") || "nobody"}${result.notLinked.length ? `; ${result.notLinked.length} not linked` : ""}`);
    return json(200, result);
  }
  // The first admin (5.11): { username, admin: true | false }.
  if (path === "/__host/admin" && method === "POST") {
    const body = await bodyJson(c.request);
    const id = await idOfName(env, String(body.username ?? ""));
    if (!id) return json(404, { error: "No account with that username on the site." });
    // Only @reggie can hold the role; taking it away works for anyone.
    if (body.admin !== false && String(body.username ?? "").trim().toLowerCase() !== ADMIN_USERNAME) return json(400, { error: `Only @${ADMIN_USERNAME} can be the admin.` });
    const user = await updateUser(env, id, { role: body.admin === false ? null : "admin" });
    await audit(env, null, body.admin === false ? "admin role taken" : "admin role given", `@${user.name}`);
    return json(200, { ok: true, name: user.name, admin: user.role === "admin" });
  }
  // Places uploaded on the site (5.17): the list, and each file.
  // adult: the 18+ games (age.js), which the PC lets in only with the site's word for the account.
  if (path === "/__host/places" && method === "GET") return json(200, { places: await sitePlaces(env), adult: await adultPlaces(env) });
  // Account ids 1, 2, 3, ... (accounts.js renumberAccounts): { dryRun = true, first: [usernames] }.
  if (path === "/__host/renumber" && method === "POST") {
    const body = await bodyJson(c.request);
    const result = await renumberAccounts(env, { dryRun: body.dryRun !== false, first: Array.isArray(body.first) ? body.first : [] });
    if (result.applied) await audit(env, null, "account ids renumbered", result.moved.map((m) => `@${m.name} ${m.old}->${m.id}`).join(", "));
    return json(200, result);
  }
  // A game's id changed (admin.js renamePlace): { from, to, dryRun = true }.
  if (path === "/__host/place-id" && method === "POST") {
    const body = await bodyJson(c.request);
    const result = await renamePlace(env, { from: body.from, to: body.to, dryRun: body.dryRun !== false });
    return json(result.error ? 400 : 200, result);
  }
  // Old game id -> new one: the PC renames its copy and the game's saves (server/tools/host-online.mjs).
  if (path === "/__host/renamed-places" && method === "GET") return json(200, (await getState(env, "renamed-places", { map: {}, at: 0 })).value);
  // Old account id -> new one: the PC renames its game saves (server/tools/host-online.mjs).
  if (path === "/__host/renumbered" && method === "GET") return json(200, (await getState(env, "renumbered", { map: {}, at: 0 })).value);
  // What the site has saved for an account's avatar, to find out why
  // something isn't drawn: GET /__host/outfit?username=<name>[&repair=1].
  if (path === "/__host/outfit" && method === "GET") {
    const id = await idOfName(env, c.url.searchParams.get("username") ?? "");
    if (!id) return json(404, { error: "No account with that username on the site." });
    const avatar = await avatarOf(env, id);
    // ?repair=1: fetch again what the outfit's items need and the site lacks
    // (a shirt's image, a mesh), with the login cookie set in the panel.
    let repaired = null;
    if (c.url.searchParams.get("repair") === "1") {
      const { stored, failed } = await importAssets(env, avatar.assets);
      repaired = { stored: stored.size, failed: Object.fromEntries(failed) };
    }
    const spec = await specOf(env, avatar);
    let drawn = null;
    try {
      const made = await scene(env, avatar);
      drawn = { shirt: made.shirt, pants: made.pants, tshirt: made.tshirt, face: made.face, accessories: made.accessories.map((a) => a.name),
        parts: made.parts.map((p) => ({ name: p.name, color: p.color, characterMesh: p.characterMesh, headMesh: p.headMesh?.meshId ?? null })) };
    } catch (error) { drawn = { error: String(error?.message ?? error) }; }
    return json(200, { id, saved: Boolean(avatar.saved), repaired, bodyColors: avatar.bodyColors, assets: avatar.assets,
      worn: spec.assets.map((a) => ({ id: a.id, name: a.name, assetTypeId: a.assetTypeId, adjusted: Boolean(a.meta), meta: a.meta ?? null })), adjust: avatar.adjust, dropped: avatar.assets.filter((x) => !spec.assets.some((a) => a.id === x)), scene: drawn });
  }
  // Catalog items imported again: what they need and the site lacks is
  // fetched (e.g. a bundle part's textures, fetched since 2026-12-06).
  // POST /__host/import { ids: [assetId, ...] }.
  if (path === "/__host/import" && method === "POST") {
    const ids = ((await bodyJson(c.request)).ids ?? []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 50);
    const { stored, failed } = await importAssets(env, ids);
    return json(200, { stored: [...stored.keys()], failed: Object.fromEntries(failed) });
  }
  // Which of the PC's own games the Games page leaves out (add-place.mjs --site --only; the panel's Hide / List).
  if (path === "/__host/hidden" && method === "POST") {
    const ids = [...new Set(((await bodyJson(c.request)).placeIds ?? []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 200);
    await setState(env, "hidden-places", ids);
    await audit(env, null, "games hidden", ids.join(", ") || "none");
    return json(200, { hidden: ids });
  }
  // What a place's assets weigh, before importing it: POST /__host/measure { ids } (stores nothing).
  if (path === "/__host/measure" && method === "POST") return json(200, await measureAssets(env, (await bodyJson(c.request, 1024 * 1024)).ids ?? []));
  // A game's asset ids (18+ games' assets go only to verified adults and this PC). POST /__host/place-assets { placeId, ids, dryRun }.
  if (path === "/__host/place-assets" && method === "POST") {
    const result = await setPlaceAssets(env, await bodyJson(c.request, 8 * 1024 * 1024));
    return result.error ? json(result.status, { error: result.error }) : json(200, result);
  }
  // Taking a game's assets off the site: POST /__host/purge { ids, dryRun }.
  if (path === "/__host/purge" && method === "POST") return json(200, await purgeAssets(env, await bodyJson(c.request, 8 * 1024 * 1024)));
  // A site place's settings from the host PC: { placeId, maxPlayers?, maxServers?, name?, genre?, listed? }.
  if (path === "/__host/place" && method === "POST") return changePlace(env, null, await bodyJson(c.request));
  if (path.startsWith("/__host/place/") && method === "PUT") return storePlace(c, Number(path.slice("/__host/place/".length)), null);
  if (path.startsWith("/__host/place/") && method === "GET") {
    const object = await env.FILES.get(`places/${Number(path.slice("/__host/place/".length))}`);
    return object ? new Response(object.body, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(object.size) } }) : json(404, { error: "No such place." });
  }
  // The alt's cookie, for the PC's own asset downloads (server/tools/assets/extract.mjs).
  if (path === "/__host/cookie" && method === "GET") return json(200, { cookie: await robloxCookie(env) });
  // The assets a game server reads itself (union geometry, models, clothing,
  // accessories: everything but images, meshes, audio and texture packs,
  // which only browsers load): a PC that hosts a place pulls the ones it
  // lacks (site-sync.mjs pullAssets), so it needs no Roblox login.
  // The same files in a few big parts (website/tools/server-pack.mjs):
  // a host's first run downloads 3 files instead of 1,400 (one home network
  // stopped answering after about 420 quick requests in a row).
  // { parts: [{ hash, size }], files, bytes, made }; the parts are served by /local-asset/<hash>.
  if (path === "/__host/pack" && method === "GET") return json(200, { pack: (await getState(env, "server-pack", null)).value });
  if (path === "/__host/pack" && method === "POST") {
    const pack = await bodyJson(c.request);
    const parts = (pack.parts ?? []).filter((p) => /^[0-9a-f]{16,64}$/i.test(p?.hash ?? "") && Number(p.size) > 0).map((p) => ({ hash: p.hash, size: Number(p.size) }));
    if (!parts.length) return json(400, { error: "A pack needs its parts." });
    const value = { parts, files: Number(pack.files) || 0, bytes: Number(pack.bytes) || 0, made: Date.now() };
    await setState(env, "server-pack", value);
    return json(200, { pack: value });
  }
  if (path === "/__host/index" && method === "GET") {
    // ?type=N: the assets of that type only (images for server/tools/assets/ktx2-images.py);
    // else what a PC's game servers read (no images, sounds or texture packs).
    const type = Number(c.url.searchParams.get("type"));
    const rows = (await (Number.isInteger(type) && type > 0
      ? env.DB.prepare("SELECT id, hash, type, size FROM assets WHERE type = ?").bind(type)
      : env.DB.prepare("SELECT id, hash, type, size FROM assets WHERE type NOT IN (1, 3, 4, 63)")).all()).results ?? [];
    return json(200, { ids: Object.fromEntries(rows.map((r) => [r.id, { hash: r.hash, assetTypeId: r.type, size: r.size }])) });
  }
  let m;
  if ((m = /^\/__host\/blob\/([0-9a-f]{16,64})$/i.exec(path)) && method === "PUT") {
    const size = Number(c.request.headers.get("Content-Length") ?? 0);
    await env.FILES.put(blobKey(m[1]), c.request.body);
    await run(env, "INSERT OR REPLACE INTO blobs (hash, size) VALUES (?, ?)", m[1], size || null);
    return json(200, { ok: true });
  }
  // Moving the PC's portal data here (website/tools/migrate.mjs).
  if ((m = /^\/__host\/file\/(thumbs|headshots)\/([\w-]+\.png)$/.exec(path)) && method === "PUT") {
    await env.FILES.put(`${m[1]}/${m[2]}`, c.request.body, { httpMetadata: { contentType: "image/png" } });
    if (m[1] === "thumbs") await saveItem(env, Number(m[2].replace(".png", "")), { set: { has_thumb: 1 } });
    return json(200, { ok: true });
  }
  if (path === "/__host/import" && method === "POST") {
    const data = await bodyJson(c.request, 32 * 1024 * 1024);
    // Accounts keep their ids and password hashes; the site keeps what it already has.
    let rows = 0;
    for (const u of Object.values(data.accounts?.users ?? {})) {
      if (!Number(u.id) || !u.name || !u.salt || !u.hash) continue;
      if (await insertUser(env, { id: Number(u.id), name: u.name, display_name: u.displayName ?? null, salt: u.salt, hash: u.hash,
        created: u.created ?? new Date().toISOString(), thumbs: data.thumbs?.[u.id] ?? null })) rows++;
    }
    for (const [id, avatar] of Object.entries(data.avatars ?? {})) {
      if (!Number(id) || !avatar) continue;
      const result = await run(env, "INSERT OR IGNORE INTO outfits (user_id, data) VALUES (?, ?)", Number(id), await seal(env, `outfits:${Number(id)}`, avatar));
      rows += result.meta.changes;
    }
    for (const item of Object.values(data.catalog?.items ?? {})) {
      if (!Number(item.id)) continue;
      await saveItem(env, item.id, { fill: { name: item.name ?? null, creator: item.creator ?? null, description: item.description ?? null, template: item.template ?? null, asset_type: item.assetTypeId ?? null } });
      rows++;
    }
    // Friends: merged into whatever the site has.
    if (data.friends) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { value, version } = await getState(env, "friends", { friends: {}, requests: [] });
        for (const [id, list] of Object.entries(data.friends.friends ?? {})) value.friends[id] = [...new Set([...(value.friends[id] ?? []), ...list.map(Number)])];
        for (const r of data.friends.requests ?? []) if (!value.requests.some((x) => x.from === r.from && x.to === r.to)) value.requests.push(r);
        if (await casState(env, "friends", value, version)) break;
      }
    }
    return json(200, { ok: true, rows });
  }
  return json(404, { error: "unknown host call" });
}

/**
 * Takes asset ids off the site (a game that is no longer used). Ids the
 * catalog or a saved outfit uses, and what those items use, stay. Each id's
 * rows go, and a file in R2 goes only when no remaining asset refers to it.
 * The ids are remembered (assets_removed) so a host PC that still has them
 * doesn't send them again. With dryRun nothing changes; the answer says what
 * would go. Send a few thousand ids per call.
 *   { ids: [...], dryRun = true, protect = [], place?: id, dropPack?: true }
 */
const chunks = (list, n = 90) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
const marks = (n) => Array(n).fill("?").join(",");
/**
 * Asset ids the site itself uses: the catalog, every saved outfit, the ids
 * given, and what those models refer to (two levels).
 */
async function usedBySite(env, protect = []) {
  const rowsOf = async (sql, params) => (await env.DB.prepare(sql).bind(...params).all()).results ?? [];
  const keep = new Set(protect.map(Number).filter(Boolean));
  for (const r of await rowsOf("SELECT id FROM items", [])) keep.add(Number(r.id));
  for (const r of await rowsOf("SELECT user_id FROM outfits", [])) {
    try { for (const id of (await avatarOf(env, r.user_id)).assets ?? []) keep.add(Number(id)); } catch {}
  }
  let level = [...keep];
  for (let depth = 0; depth < 2 && level.length; depth++) {
    const next = [];
    for (const part of chunks(level)) {
      for (const row of await rowsOf(`SELECT id, hash, type FROM assets WHERE id IN (${marks(part.length)})`, part)) {
        if (!MODEL_TYPES.has(Number(row.type)) && row.type) continue;
        const data = await blobBytes(env, row.hash);
        if (!data) continue;
        let found = [];
        try { const xml = xmlModel(data); found = xml ? xml.ids : idsInModel(parseModel(data) ?? []); } catch {}
        for (const id of found.map(Number)) if (id && !keep.has(id)) { keep.add(id); next.push(id); }
      }
    }
    level = next;
  }
  return keep;
}

/**
 * Which assets are 18+ only (age.js), worked out from the games. Each game's
 * asset ids are registered by the host's PC (place_assets, POST
 * /__host/place-assets). An asset id is 18+ only while some 18+ game uses it,
 * no open game does, and the site doesn't use it itself (catalog, outfits);
 * a file is while only such ids point at it. The result is kept in
 * assets_adult and blobs_adult, and worked out again whenever a game is
 * marked 18+ or not, or a game's asset list changes: taking the mark off a
 * game (Crossroads marked by mistake) opens its assets again. Rows are added
 * and removed, never cleared, so nothing is open in between. Other copies of
 * the site keep the old answer for up to a minute (assets.js).
 */
export async function rebuildAdultAssets(env, { dryRun = false } = {}) {
  const rowsOf = async (sql, params = []) => (await env.DB.prepare(sql).bind(...params).all()).results ?? [];
  const adultPlaceIds = new Set(await adultPlaces(env));
  const inAdult = new Set(), inOpen = new Set();
  for (const r of await rowsOf("SELECT place_id, asset_id FROM place_assets")) (adultPlaceIds.has(Number(r.place_id)) ? inAdult : inOpen).add(Number(r.asset_id));
  const keep = inAdult.size ? await usedBySite(env) : new Set();
  const ids = [...inAdult].filter((id) => !inOpen.has(id) && !keep.has(id));
  const idSet = new Set(ids);
  const candidates = new Set();
  for (const part of chunks(ids)) {
    for (const r of await rowsOf(`SELECT hash FROM assets WHERE id IN (${marks(part.length)})`, part)) candidates.add(r.hash);
    for (const r of await rowsOf(`SELECT blob FROM asset_reps WHERE id IN (${marks(part.length)})`, part)) candidates.add(r.blob);
  }
  // A file another (open) asset also points at stays open.
  const files = [];
  for (const part of chunks([...candidates])) {
    const shared = new Set();
    for (const r of await rowsOf(`SELECT id, hash FROM assets WHERE hash IN (${marks(part.length)})`, part)) if (!idSet.has(Number(r.id))) shared.add(r.hash);
    for (const r of await rowsOf(`SELECT id, blob FROM asset_reps WHERE blob IN (${marks(part.length)})`, part)) if (!idSet.has(Number(r.id))) shared.add(r.blob);
    files.push(...part.filter((h) => !shared.has(h)));
  }
  const fileSet = new Set(files);
  const haveIds = new Set((await rowsOf("SELECT id FROM assets_adult")).map((r) => Number(r.id)));
  const haveFiles = new Set((await rowsOf("SELECT hash FROM blobs_adult")).map((r) => r.hash));
  const addIds = ids.filter((id) => !haveIds.has(id)), openIds = [...haveIds].filter((id) => !idSet.has(id));
  const addFiles = files.filter((h) => !haveFiles.has(h)), openFiles = [...haveFiles].filter((h) => !fileSet.has(h));
  if (!dryRun) {
    // Closed first, then opened.
    await batch(env, [...addIds.map((id) => env.DB.prepare("INSERT OR IGNORE INTO assets_adult (id) VALUES (?)").bind(id)),
      ...addFiles.map((hash) => env.DB.prepare("INSERT OR IGNORE INTO blobs_adult (hash) VALUES (?)").bind(hash))]);
    await batch(env, [...chunks(openIds).map((part) => env.DB.prepare(`DELETE FROM assets_adult WHERE id IN (${marks(part.length)})`).bind(...part)),
      ...chunks(openFiles).map((part) => env.DB.prepare(`DELETE FROM blobs_adult WHERE hash IN (${marks(part.length)})`).bind(...part))]);
    forgetAdultAssets();
  }
  return { ids: ids.length, files: files.length, closed: addIds.length + addFiles.length, opened: openIds.length + openFiles.length,
    sharedWithOpenGames: [...inAdult].filter((id) => inOpen.has(id)).length, usedBySite: [...inAdult].filter((id) => !inOpen.has(id) && keep.has(id)).length };
}

/**
 * A game's asset ids, from the host's PC (server/tools/places/place-assets.mjs):
 * replaces what was registered for it, lets back ids an earlier purge took
 * off the site (the game needs them), and works out the 18+ assets again.
 *   { placeId, ids: [...], dryRun = true }
 */
async function setPlaceAssets(env, { placeId, ids = [], dryRun = true } = {}) {
  const rowsOf = async (sql, params = []) => (await env.DB.prepare(sql).bind(...params).all()).results ?? [];
  placeId = Number(placeId);
  if (!Number.isSafeInteger(placeId) || placeId <= 0) return { status: 400, error: "placeId" };
  const wanted = [...new Set(ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  const before = new Set((await rowsOf("SELECT asset_id FROM place_assets WHERE place_id = ?", [placeId])).map((r) => Number(r.asset_id)));
  let removedBefore = 0;
  for (const part of chunks(wanted)) removedBefore += Number((await rowsOf(`SELECT COUNT(*) AS n FROM assets_removed WHERE id IN (${marks(part.length)})`, part))[0]?.n ?? 0);
  const adult = (await adultPlaces(env)).includes(placeId);
  const summary = { dryRun, placeId, adult, ids: wanted.length, registeredBefore: before.size, removedBefore };
  if (dryRun) return summary;
  const wantedSet = new Set(wanted);
  // New ids first (an 18+ game's assets close before anything else happens), then the old ones go.
  await batch(env, [...wanted.filter((id) => !before.has(id)).map((id) => env.DB.prepare("INSERT OR IGNORE INTO place_assets (place_id, asset_id) VALUES (?, ?)").bind(placeId, id)),
    ...chunks(wanted).map((part) => env.DB.prepare(`DELETE FROM assets_removed WHERE id IN (${marks(part.length)})`).bind(...part))]);
  const gate = await rebuildAdultAssets(env);
  const gone = [...before].filter((id) => !wantedSet.has(id));
  if (gone.length) {
    await batch(env, chunks(gone).map((part) => env.DB.prepare(`DELETE FROM place_assets WHERE place_id = ? AND asset_id IN (${marks(part.length)})`).bind(placeId, ...part)));
    Object.assign(gate, await rebuildAdultAssets(env));
  }
  await audit(env, null, "game's assets registered", `${placeId}: ${wanted.length} ids${removedBefore ? `, ${removedBefore} let back after a purge` : ""}${adult ? " (18+)" : ""}`);
  return { ...summary, gate };
}

async function purgeAssets(env, { ids = [], dryRun = true, protect = [], place = null, dropPack = false } = {}) {
  const rowsOf = async (sql, params) => (await env.DB.prepare(sql).bind(...params).all()).results ?? [];
  const keep = await usedBySite(env, protect);
  const wanted = [...new Set(ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  const purge = wanted.filter((id) => !keep.has(id));
  const purgeSet = new Set(purge);
  const pack = (await getState(env, "server-pack", null)).value;
  const packParts = new Set((pack?.parts ?? []).map((p) => p.hash));
  // The rows, and the files they point at.
  const candidates = new Set();
  let assetRows = 0, repRows = 0;
  for (const part of chunks(purge)) {
    for (const r of await rowsOf(`SELECT hash FROM assets WHERE id IN (${marks(part.length)})`, part)) { candidates.add(r.hash); assetRows++; }
    for (const r of await rowsOf(`SELECT blob FROM asset_reps WHERE id IN (${marks(part.length)})`, part)) { candidates.add(r.blob); repRows++; }
    if (!dryRun) {
      await batch(env, [
        env.DB.prepare(`DELETE FROM assets WHERE id IN (${marks(part.length)})`).bind(...part),
        env.DB.prepare(`DELETE FROM asset_reps WHERE id IN (${marks(part.length)})`).bind(...part),
        env.DB.prepare(`DELETE FROM asset_failed WHERE id IN (${marks(part.length)})`).bind(...part),
        ...part.map((id) => env.DB.prepare("INSERT OR IGNORE INTO assets_removed (id) VALUES (?)").bind(id))
      ]);
    }
  }
  if (dropPack) for (const hash of packParts) candidates.add(hash);
  // A file stays while anything else refers to it.
  let files = 0, bytes = 0;
  for (const part of chunks([...candidates])) {
    const used = new Set();
    for (const r of await rowsOf(`SELECT id, hash FROM assets WHERE hash IN (${marks(part.length)})`, part)) if (!purgeSet.has(Number(r.id))) used.add(r.hash);
    for (const r of await rowsOf(`SELECT id, blob FROM asset_reps WHERE blob IN (${marks(part.length)})`, part)) if (!purgeSet.has(Number(r.id))) used.add(r.blob);
    for (const r of await rowsOf(`SELECT blob FROM asset_hashes WHERE blob IN (${marks(part.length)})`, part)) used.add(r.blob);
    if (!dropPack) for (const h of part) if (packParts.has(h)) used.add(h);
    const gone = part.filter((h) => !used.has(h));
    if (!gone.length) continue;
    for (const r of await rowsOf(`SELECT size FROM blobs WHERE hash IN (${marks(gone.length)})`, gone)) bytes += Number(r.size) || 0;
    files += gone.length;
    if (!dryRun) {
      await env.FILES.delete(gone.map(blobKey));
      await env.DB.prepare(`DELETE FROM blobs WHERE hash IN (${marks(gone.length)})`).bind(...gone).run();
    }
  }
  let placeBytes = 0;
  if (place) {
    const head = await env.FILES.head(`places/${Number(place)}`);
    placeBytes = head?.size ?? 0;
    if (!dryRun && head) await env.FILES.delete(`places/${Number(place)}`);
    // Off the Games page too (the admin panel's List / Hide switch it back).
    if (!dryRun) {
      const hidden = (await getState(env, "hidden-places", [])).value ?? [];
      if (!hidden.includes(Number(place))) await setState(env, "hidden-places", [...hidden, Number(place)]);
      try { await changePlace(env, null, { placeId: Number(place), listed: false }); } catch {}
    }
  }
  if (!dryRun && dropPack && pack) await env.DB.prepare("DELETE FROM state WHERE key = 'server-pack'").run();
  if (!dryRun) await audit(env, null, "assets removed", `${purge.length} ids, ${files} files${place ? `, place ${place}` : ""}${dropPack ? ", server pack" : ""}`);
  return { dryRun, ids: purge.length, kept: wanted.length - purge.length, assetRows, repRows, files, mb: Math.round(bytes / 1e6), placeMb: Math.round(placeBytes / 1e6), pack: dropPack ? packParts.size : 0 };
}

async function sha256Hex(text) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
