// The admin panel's API. It answers only the account
// @reggie (accounts.js ADMIN_USERNAME) holding the admin role (set from the
// host's PC: POST /__host/admin with the host key); everyone else gets 403.
//
//   GET  /api/admin/panel.js              the panel's page and code (admin-panel.client.js), for the admin only
//   GET  /api/admin                       everything the panel shows
//   GET  /api/admin/chat                  ?after=<id> | ?before=<id> [&limit=]: the chat monitor's messages (chatlog.js)
//   GET  /api/admin/sitechat              ?q=: every chat on the site (sitechat.js); /api/admin/sitechat/<id>?before=: its messages
//   POST /api/admin/verify                { userId, verified }
//   POST /api/admin/badge                 { action: "create" | "delete" | "give" | "take", ... }
//   POST /api/admin/ban                   { userId, reason, days? }   /api/admin/unban { userId }
//   POST /api/admin/reset-password        { userId } -> { password } (shown once)
//   POST /api/admin/cookie                { cookie } | { remove: true }   the alt's .ROBLOSECURITY
//   PUT  /api/admin/place/<placeId>?name=&genre=&max=   the .rbxl / .rbxlx bytes
//   POST /api/admin/place                 { placeId, name?, genre?, maxPlayers?, maxServers?, listed?, adult?, remove? }
//                                         ({ placeId, listed } and { placeId, adult } work for the host PC's games too)
//   POST /api/admin/stripe                { key, webhookSecret } | { remove: true }   Stripe Identity (age.js)
//   POST /api/admin/age-revoke            { userId }   takes an account's 18+ verification away
//   POST /api/admin/coming-soon           { enabled, date? }   the coming soon screen (comingsoon.js); date: ISO text or ms, empty for none
//   POST /api/admin/tester                { userId, tester }   the early tester role: past the coming soon screen, can play
//   POST /api/admin/no-discord            { userId, exempt }   the account plays without linking Discord
//   POST /api/admin/give-coins            { text, coins, gift }   Reggie Coins to the accounts linked to the Discord ids in text (owner)
//
// Everything here is in D1's encrypted state (db.js setState) or in the
// encrypted account records; place files are in R2 (places/<id>). Every
// action is written to the audit log (who, what, when), newest first.
import * as accounts from "./accounts.js";
import { all, first, getState, setState } from "./db.js";
import { rebuildAdultAssets, tellHost } from "./host.js";
import { bodyJson, json } from "./http.js";
import { adultPlaces, isAdult, setStripe, stripeSummary } from "./age.js";
import { giftCoins, setShop, shopSummary } from "./shop.js";
import * as comingSoon from "./comingsoon.js";
import * as chatLog from "./chatlog.js";
import * as siteChat from "./sitechat.js";
import * as fpsLog from "./fpslog.js";
import { addFlag, clearFlags, listFlags } from "./flags.js";
import { bioAgeHits } from "../../server/gameserver/profile-rules.mjs";
import * as hostLog from "./hostlog.js";
import * as discord from "./discord.js";
import * as forget from "./forget.js";
import PANEL from "./admin-panel.client.js"; // the panel's page and code, as text (website/tools/build.mjs)

const AUDIT_MAX = 300;
export async function audit(env, admin, action, detail = "") {
  const { value } = await getState(env, "audit", []);
  value.unshift({ at: Date.now(), by: admin?.name ?? "host", action, detail: String(detail).slice(0, 200) });
  await setState(env, "audit", value.slice(0, AUDIT_MAX));
}

// ---- badges ---------------------------------------------------------------------------
export const badgeList = async (env) => (await getState(env, "badges", [])).value;

// ---- the alt's Roblox cookie -------------------------------------------------------------
/** The cookie for downloads that need a Roblox login: the one set in the panel, else the old Worker secret. */
export async function robloxCookie(env) {
  const stored = (await getState(env, "roblox-cookie", null)).value;
  return stored?.value || env.ROBLOX_COOKIE || null;
}
async function checkCookie(cookie) {
  const response = await fetch("https://users.roblox.com/v1/users/authenticated", { headers: { Cookie: `.ROBLOSECURITY=${cookie}`, "User-Agent": "Roblox/WinInet" } });
  if (!response.ok) return null;
  const who = await response.json().catch(() => null);
  return who?.id ? { id: who.id, name: who.name } : null;
}

// ---- places uploaded to the site ------------------------------------------------------------
/** [{ placeId, name, genre, maxPlayers, listed, size, updated, file }] */
export const sitePlaces = async (env) => (await getState(env, "site-places", [])).value;
const placeKey = (id) => `places/${Number(id)}`;

/**
 * Stores an uploaded place file (the request's body) in R2 and lists it:
 * PUT /api/admin/place/<id> from the panel, PUT /__host/place/<id> from the
 * host's PC (server/tools/places/add-place.mjs --site). ?name=&genre=&max=&adult=1
 * (adult=1: an 18+ game from the start, marked before it is listed).
 */
export async function storePlace(c, placeId, admin) {
  const { env } = c;
  if (!(Number.isSafeInteger(placeId) && placeId >= 1 && placeId < 10000000) || placeId === 1818) return json(400, { error: "Place ids are 1-9999999 (not 1818, Crossroads)." });
  const data = await c.request.arrayBuffer();
  const head = new TextDecoder("latin1").decode(new Uint8Array(data, 0, Math.min(8, data.byteLength)));
  if (data.byteLength < 100 || !head.startsWith("<roblox")) return json(400, { error: "That is not a Roblox place file (.rbxl or .rbxlx)." });
  if (data.byteLength > 95 * 1024 * 1024) return json(413, { error: "Place files can be up to 95 MB." });
  await env.FILES.put(placeKey(placeId), data);
  const adult = c.url.searchParams.get("adult") === "1";
  // playtest=1: in playtesting from the start (admins and playtesters only), set before it is listed.
  if (c.url.searchParams.get("playtest") === "1") await setState(env, "playtest-places", [...(await playtestPlaces(env)).filter((id) => id !== placeId), placeId]);
  if (adult) {
    const ids = (await adultPlaces(env)).filter((id) => id !== placeId);
    await setState(env, "adult-places", [...ids, placeId]);
    await rebuildAdultAssets(env);
    await tellHost(env, "/__game/adult", { placeIds: [...ids, placeId] });
  }
  const places = (await sitePlaces(env)).filter((p) => p.placeId !== placeId);
  const name = cleanText(c.url.searchParams.get("name"), 50) || `Place ${placeId}`;
  places.push({ placeId, name, genre: cleanText(c.url.searchParams.get("genre"), 30) || "Game",
    maxPlayers: Math.min(50, Math.max(1, Number(c.url.searchParams.get("max")) || 12)),
    maxServers: Math.min(10, Math.max(1, Number(c.url.searchParams.get("servers")) || 1)), listed: true,
    size: data.byteLength, updated: Date.now(), file: `${name.replace(/[^\w .-]+/g, "_")}${head.startsWith("<roblox!") ? ".rbxl" : ".rbxlx"}` });
  await setState(env, "site-places", places.sort((a, b) => a.placeId - b.placeId));
  await audit(env, admin, "place uploaded", `${name} (${placeId}, ${(data.byteLength / 1e6).toFixed(1)} MB)${adult ? ", 18+" : ""}`);
  return json(200, { places, adult: await adultPlaces(env) });
}

/**
 * Gives a game another id (GOATED(ECH): 9000020 -> 1): the site's place
 * and its file, its asset list (place_assets), the 18+ and hidden lists, the
 * host PC's listed games and who is in it. The old id is remembered (state
 * "renamed-places"): /play/<old> goes to /play/<new>, and Host Online renames
 * the PC's copy and the game's saves (website/tools/site-sync.mjs).
 *   { from, to, dryRun = true } -> { from, to, sitePlace, assets, applied }
 */
export async function renamePlace(env, { from, to, dryRun = true } = {}) {
  from = Number(from); to = Number(to);
  if (!(Number.isSafeInteger(from) && from > 0 && Number.isSafeInteger(to) && to > 0 && to < 10000000) || from === to || to === 1818) return { error: "from and to: two different place ids (to: 1-9999999, not 1818)" };
  const site = await sitePlaces(env);
  const hostPlaces = (await getState(env, "places", [])).value;
  if (site.some((p) => p.placeId === to) || hostPlaces.some((p) => p.placeId === to)) return { error: `Place id ${to} is taken.` };
  const sitePlace = site.find((p) => p.placeId === from) ?? null;
  if (!sitePlace && !hostPlaces.some((p) => p.placeId === from)) return { error: `No game with id ${from}.` };
  const assets = (await env.DB.prepare("SELECT count(*) AS n FROM place_assets WHERE place_id = ?").bind(from).first())?.n ?? 0;
  const result = { from, to, sitePlace: sitePlace?.name ?? null, assets, applied: false };
  if (dryRun) return result;
  // The file first: the list names it only once it is there.
  if (sitePlace) {
    const object = await env.FILES.get(placeKey(from));
    if (object) {
      await env.FILES.put(placeKey(to), object.body, { httpMetadata: object.httpMetadata });
      if (!(await env.FILES.head(placeKey(to)))) return { error: "The place file could not be copied; nothing changed." };
    }
  }
  const swap = (id) => (Number(id) === from ? to : Number(id));
  await setState(env, "site-places", site.map((p) => (p.placeId === from ? { ...p, placeId: to, changed: Date.now() } : p)).sort((a, b) => a.placeId - b.placeId));
  await setState(env, "places", hostPlaces.map((p) => (p.placeId === from ? { ...p, placeId: to } : p)));
  await setState(env, "adult-places", (await adultPlaces(env)).map(swap));
  await setState(env, "hidden-places", (await hiddenPlaces(env)).map(swap));
  await env.DB.batch([
    env.DB.prepare("UPDATE OR IGNORE place_assets SET place_id = ? WHERE place_id = ?").bind(to, from),
    env.DB.prepare("DELETE FROM place_assets WHERE place_id = ?").bind(from),
    env.DB.prepare("UPDATE online SET place_id = ? WHERE place_id = ?").bind(to, from)
  ]);
  const renamed = (await getState(env, "renamed-places", { map: {} })).value;
  const map = Object.fromEntries(Object.entries(renamed.map ?? {}).map(([o, n]) => [o, swap(n)]));
  map[from] = to;
  await setState(env, "renamed-places", { map, at: Date.now() });
  if (sitePlace) await env.FILES.delete(placeKey(from));
  await rebuildAdultAssets(env);
  await tellHost(env, "/__game/adult", { placeIds: await adultPlaces(env) });
  await audit(env, null, "game id changed", `${sitePlace?.name ?? from}: ${from} -> ${to}`);
  result.applied = true;
  return result;
}

/** Ids of the games in playtesting: listed for and joined by the admins and playtesters only (accounts.canPlaytest). */
export const playtestPlaces = async (env) => (await getState(env, "playtest-places", [])).value ?? [];
async function setPlaytest(env, me, placeId, on) {
  if (!(Number.isSafeInteger(placeId) && placeId > 0)) return json(400, { error: "placeId" });
  const ids = (await playtestPlaces(env)).filter((id) => id !== placeId);
  if (on) ids.push(placeId);
  await setState(env, "playtest-places", ids);
  await audit(env, me, on ? "game in playtesting" : "game out of playtesting", String(placeId));
  return json(200, { playtest: ids });
}

/** Ids of the host PC's own games that the panel hides from the Games page. */
export const hiddenPlaces = async (env) => (await getState(env, "hidden-places", [])).value;

/**
 * Marks a game 18+ or not (age.js), for the site's places and the host PC's
 * alike. The host's PC hears at once; players in the game who aren't
 * verified adults are taken out of it; its assets close to everyone else,
 * or open again (host.js rebuildAdultAssets). The host's PC may mark a game
 * the site doesn't list yet (before its file and assets go up).
 */
async function setAdult(env, me, placeId, adult) {
  const known = (await sitePlaces(env)).some((p) => p.placeId === placeId) || (await getState(env, "places", [])).value.some((p) => p.placeId === placeId);
  if (!known && me) return json(404, { error: "No such game." });
  if (!(Number.isSafeInteger(placeId) && placeId > 0)) return json(400, { error: "placeId" });
  const ids = (await adultPlaces(env)).filter((id) => id !== placeId);
  if (adult) ids.push(placeId);
  await setState(env, "adult-places", ids);
  const assets = await rebuildAdultAssets(env);
  await tellHost(env, "/__game/adult", { placeIds: ids });
  await audit(env, me, adult ? "game marked 18+" : "game no longer 18+", `${placeId}; assets 18+ only: ${assets.ids}`);
  return json(200, { adult: ids, assets });
}

/** Changes a site place's settings, shows or hides it, or removes it (the panel; the host PC with its key). */
export async function changePlace(env, me, body) {
  const placeId = Number(body.placeId);
  if (body.adult !== undefined && Object.keys(body).every((k) => k === "placeId" || k === "adult")) return setAdult(env, me, placeId, Boolean(body.adult));
  if (body.playtest !== undefined && Object.keys(body).every((k) => k === "placeId" || k === "playtest")) return setPlaytest(env, me, placeId, Boolean(body.playtest));
  let places = await sitePlaces(env);
  const place = places.find((p) => p.placeId === placeId);
  if (!place && body.listed !== undefined && (await getState(env, "places", [])).value.some((p) => p.placeId === placeId)) {
    // One of the host PC's own games: shown or hidden.
    const hidden = (await hiddenPlaces(env)).filter((id) => id !== placeId);
    if (!body.listed) hidden.push(placeId);
    await setState(env, "hidden-places", hidden);
    await audit(env, me, body.listed ? "game listed" : "game hidden", String(placeId));
    return json(200, { hidden });
  }
  if (!place) return json(404, { error: "No such place on the site." });
  if (body.remove) {
    places = places.filter((p) => p !== place);
    await env.FILES.delete(placeKey(placeId));
    await audit(env, me, "place removed", `${place.name} (${placeId})`);
  } else {
    if (body.name !== undefined) place.name = cleanText(body.name, 50) || place.name;
    if (body.genre !== undefined) place.genre = cleanText(body.genre, 30) || place.genre;
    if (body.maxPlayers !== undefined) place.maxPlayers = Math.min(50, Math.max(1, Number(body.maxPlayers) || place.maxPlayers));
    // How many servers the place may have at once; a full place makes new players wait.
    if (body.maxServers !== undefined) place.maxServers = Math.min(10, Math.max(1, Number(body.maxServers) || place.maxServers || 1));
    if (body.listed !== undefined) place.listed = Boolean(body.listed);
    // Name tags (display name, age, gender) over every player in this game (the PC's player-tags script).
    if (body.nameTags !== undefined) place.nameTags = Boolean(body.nameTags);
    place.changed = Date.now();
    await audit(env, me, "place changed", `${place.name} (${placeId}): ${place.maxPlayers} players x ${place.maxServers ?? 1} server(s), ${place.listed ? "listed" : "hidden"}${place.nameTags ? ", name tags" : ""}`);
  }
  await setState(env, "site-places", places);
  return json(200, { places });
}

const cleanText = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max);

export async function handle(c) {
  const { path, method, env } = c;
  if (!path.startsWith("/api/admin")) return null;
  const me = await accounts.accountFor(c);
  if (!accounts.isStaff(me)) return json(me ? 403 : 401, { error: "Admins only." });
  const owner = accounts.isAdmin(me); // (a co-admin has everything but games, and no power over other admins)
  if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });

  // The panel itself: its markup and code go to the admin only, never into the site's own files.
  if (path === "/api/admin/panel.js" && method === "GET") {
    return new Response(PANEL, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin" } });
  }
  if (path === "/api/admin" && method === "GET") {
    const users = await accounts.allUsers(env);
    // Reggie Coins of every account (minutes.js coinsOf: the minutes played plus the coins bought or given, not refunded).
    const coins = new Map();
    for (const r of await all(env, "SELECT user_id, seconds FROM minutes")) coins.set(r.user_id, Math.floor(r.seconds / 60));
    for (const r of await all(env, "SELECT user_id, SUM(coins) AS n FROM coin_purchases WHERE refunded = 0 GROUP BY user_id")) coins.set(r.user_id, (coins.get(r.user_id) ?? 0) + Number(r.n ?? 0));
    const cookie = (await getState(env, "roblox-cookie", null)).value;
    return json(200, {
      limited: !owner,
      accounts: users.map((u) => ({ ...accounts.publicUser(u), admin: accounts.isStaff(u), banned: accounts.banOf(u), mustChange: u.mustChange,
        coins: coins.get(u.id) ?? 0, ageVerified: isAdult(u), ageAt: u.adult?.at ?? null, tester: Boolean(u.tester), playtester: Boolean(u.playtester), discordExempt: Boolean(u.discordExempt), age: u.age ?? null, gender: u.gender ?? null,
        // The Discord account linked to it (discord.js): its username and id, for matching people on the Discord server.
        discord: u.discord?.id ? { id: String(u.discord.id), username: String(u.discord.username ?? "") } : null })),
      comingSoon: await comingSoon.settings(env),
      badges: await badgeList(env),
      cookie: cookie ? { name: cookie.name, id: cookie.id, at: cookie.at } : env.ROBLOX_COOKIE ? { name: "(set as a Worker secret)" } : null,
      places: owner ? await sitePlaces(env) : [],
      adult: owner ? await adultPlaces(env) : [],
      playtest: await playtestPlaces(env),
      stripe: await stripeSummary(env),
      shop: await shopSummary(env),
      discord: await discord.summary(env),
      // The games on the host's PC itself (Crossroads, places in its folder): only shown or hidden here.
      hostPlaces: !owner ? [] : await (async () => {
        const hidden = await hiddenPlaces(env), uploaded = new Set((await sitePlaces(env)).map((p) => p.placeId));
        return (await getState(env, "places", [])).value.filter((p) => !uploaded.has(p.placeId)).map((p) => ({ placeId: p.placeId, name: p.name, genre: p.genre, listed: !hidden.includes(p.placeId) }));
      })(),
      flags: await listFlags(env),
      audit: (await getState(env, "audit", [])).value.slice(0, 100)
    });
  }

  // The chat monitor: GET /api/admin/chat?after=<id> | ?before=<id> [&from=<ms>&to=<ms>] [&limit=] -> { rows } (chatlog.js).
  if (path === "/api/admin/chat" && method === "GET") {
    const q = c.url.searchParams;
    return json(200, { rows: await chatLog.list(env, { after: Number(q.get("after")) || 0, before: Number(q.get("before")) || 0, from: Number(q.get("from")) || 0, to: Number(q.get("to")) || 0, limit: Number(q.get("limit")) || 300 }) });
  }

  // Chat logs of the site's own chat (sitechat.js): every chat, then one chat's messages.
  if (path === "/api/admin/sitechat" && method === "GET") return json(200, { chats: await siteChat.adminList(env, { q: c.url.searchParams.get("q") ?? "" }) });
  {
    const sc = /^\/api\/admin\/sitechat\/(\d+)$/.exec(path);
    if (sc && method === "GET") {
      const answer = await siteChat.adminMessages(env, Number(sc[1]), { before: Number(c.url.searchParams.get("before")) || 0, after: Number(c.url.searchParams.get("after")) || 0 });
      return answer ? json(200, answer) : json(404, { error: "No such chat." });
    }
  }

  // The host PC's log: GET /api/admin/hostlog?after=&before=&limit=&q= -> { rows } (hostlog.js).
  if (path === "/api/admin/hostlog" && method === "GET") {
    const q = c.url.searchParams;
    return json(200, { rows: await hostLog.list(env, { after: Number(q.get("after")) || 0, before: Number(q.get("before")) || 0, limit: Number(q.get("limit")) || 500, q: q.get("q") ?? "" }) });
  }

  // A player's newest lag report: GET /api/admin/lag?uid= -> { at, place, text } (fpslog.js).
  if (path === "/api/admin/lag" && method === "GET") {
    const report = await fpsLog.lagOf(env, Number(c.url.searchParams.get("uid")) || 0);
    return report ? json(200, report) : json(404, { error: "No lag report for that player yet." });
  }

  // The FPS reports: GET /api/admin/fps?hours=24&place=<id or 0> -> the summary (fpslog.js report).
  if (path === "/api/admin/fps" && method === "GET") {
    const q = c.url.searchParams;
    return json(200, await fpsLog.report(env, { hours: Number(q.get("hours")) || 24, place: Number(q.get("place")) || 0 }));
  }

  // A place file: the body is the file itself (up to 95 MB).
  let m;
  if ((m = /^\/api\/admin\/place\/(\d+)$/.exec(path)) && method === "PUT") return owner ? storePlace(c, Number(m[1]), me) : json(403, { error: "Games are managed by the owner only." });
  if (method !== "POST") return json(404, { error: "Unknown admin action." });
  const body = await bodyJson(c.request);

  if (path === "/api/admin/place") return owner ? changePlace(env, me, body) : json(403, { error: "Games are managed by the owner only." });

  // Flags (flags.js): { id } takes one off, { userId } every flag of an account.
  if (path === "/api/admin/flag-clear") {
    const flags = await clearFlags(env, { id: body.id, userId: body.userId });
    await audit(env, me, "flag cleared", body.id ? `flag ${body.id}` : `account ${Number(body.userId)}`);
    return json(200, { flags });
  }

  // Every bio on the site looked at once (new ones are looked at when they are saved: profiles.js).
  if (path === "/api/admin/flag-scan") {
    let found = 0;
    for (const u of await accounts.allUsers(env)) {
      const hits = u.bio ? bioAgeHits(u.bio) : [];
      if (!hits.length) continue;
      found++;
      await addFlag(env, { kind: "bio-age", userId: u.id, name: u.name, detail: `${hits.map((h) => h.reversed ? `"${h.text}" (read backwards: ${h.age})` : `"${h.text}"`).join(", ")} in the bio: ${u.bio.slice(0, 160)}` });
    }
    await audit(env, me, "bios scanned", `${found} flagged`);
    return json(200, { found, flags: await listFlags(env) });
  }

  // The coming soon screen: on or off, and the date it opens (none: it stays until turned off).
  if (path === "/api/admin/coming-soon") {
    const date = comingSoon.parseDate(body.date);
    if (date === undefined) return json(400, { error: "Pick a date from yesterday to five years ahead, or leave it empty." });
    const next = await comingSoon.save(env, { enabled: body.enabled, date });
    await audit(env, me, next.enabled ? "coming soon on" : "coming soon off", next.date ? `opens ${new Date(next.date).toISOString()}` : "no date");
    return json(200, { comingSoon: next });
  }

  // Discord (discord.js): the application's Client ID and Secret (the secret never shown again) and whether linking is required to
  // play: the owner only. { clientId, clientSecret (blank: keep), required } or { remove: true }.
  if (path === "/api/admin/discord") {
    if (!owner) return json(403, { error: "Only the owner sets up Discord." });
    const result = await discord.setConfig(env, body);
    if (result.error) return json(result.status, { error: result.error });
    await audit(env, me, body.remove ? "Discord setup removed" : "Discord set up", body.remove ? "" : `linking ${body.required ? "required" : "not required"} to play${body.guildId ? ", new sign-ups join the server" : ""}`);
    return json(200, { discord: await discord.summary(env) });
  }
  // The Discord ban list: { text, replace } (a pasted list: ids and usernames) or { remove: "<id or username>" }. Accounts already
  // linked to a listed Discord account are banned at once.
  if (path === "/api/admin/discord-bans") {
    if (body.remove !== undefined) {
      const what = String(body.remove).trim().toLowerCase();
      const list = (await discord.bans(env)).filter((b) => b.id !== what && b.name.toLowerCase() !== what);
      await setState(env, "discord-bans", list);
      await audit(env, me, "Discord ban lifted", what);
      return json(200, { discord: await discord.summary(env) });
    }
    const parsed = discord.parseList(body.text);
    if (!parsed.length) return json(400, { error: "No Discord ids or usernames found (write them as UID: <id> and User: <name>)." });
    const result = await discord.setBans(env, parsed, { replace: Boolean(body.replace), by: me.name });
    await audit(env, me, "Discord ban list " + (body.replace ? "replaced" : "added to"), `${result.added} added, ${result.total} in all${result.banned.length ? `; banned ${result.banned.join(", ")}` : ""}`);
    return json(200, { discord: await discord.summary(env), result });
  }

  // Reggie Coins as a prize (shop.js giftCoins), to the accounts linked to the pasted Discord ids; once per account per gift name.
  if (path === "/api/admin/give-coins") {
    if (!owner) return json(403, { error: "Only the owner gives coins." });
    let result;
    try { result = await giftCoins(env, body.text, body.coins, body.gift); } catch (error) { return json(400, { error: error.message }); }
    await audit(env, me, "coins given", `${result.coins} (${result.gift}) to ${result.given.join(", ") || "nobody"}${result.notLinked.length ? `; ${result.notLinked.length} not linked` : ""}`);
    return json(200, { result });
  }

  // Stripe Identity's keys (age.js): never shown again, only whether they are live or test keys.
  if (path === "/api/admin/stripe") {
    if (body.remove) {
      await setState(env, "stripe-identity", null);
      await audit(env, me, "Stripe keys removed");
      return json(200, { stripe: await stripeSummary(env) });
    }
    const result = await setStripe(env, body);
    if (result.error) return json(result.status, { error: result.error });
    await audit(env, me, "Stripe keys set", result.stripe.live ? "live" : "test mode");
    return json(200, result);
  }

  // The shop's Stripe keys (shop.js): never shown again.
  if (path === "/api/admin/shop") {
    if (body.remove) {
      await setState(env, "sellauth-shop", null);
      await audit(env, me, "Shop keys removed");
      return json(200, { shop: null });
    }
    const result = await setShop(env, body);
    if (result.error) return json(result.status, { error: result.error });
    await audit(env, me, "Shop keys set", result.shop.live ? "live" : "test mode");
    return json(200, result);
  }

  if (path === "/api/admin/cookie") {
    if (body.remove) {
      await setState(env, "roblox-cookie", null);
      await audit(env, me, "alt cookie removed");
      return json(200, { cookie: null });
    }
    const cookie = String(body.cookie ?? "").trim().replace(/^\.ROBLOSECURITY=/i, "").replace(/;\s*$/, "");
    if (cookie.length < 100) return json(400, { error: "Paste the whole .ROBLOSECURITY value." });
    const who = await checkCookie(cookie).catch(() => null);
    if (!who) return json(422, { error: "Roblox did not accept that cookie." });
    const stored = { value: cookie, name: who.name, id: who.id, at: Date.now() };
    await setState(env, "roblox-cookie", stored);
    await audit(env, me, "alt cookie set", `as ${who.name}`);
    return json(200, { cookie: { name: who.name, id: who.id, at: stored.at } });
  }

  if (path === "/api/admin/badge" && body.action === "create") {
    const badges = await badgeList(env);
    if (badges.length >= 40) return json(400, { error: "40 badges at most." });
    const name = cleanText(body.name, 24);
    const icon = [...cleanText(body.icon, 8)].slice(0, 2).join("");
    const color = /^#[0-9a-f]{6}$/i.test(String(body.color ?? "")) ? String(body.color).toLowerCase() : "#e85d9c";
    if (name.length < 2 || !icon) return json(400, { error: "A badge needs a name and an icon (an emoji or a letter)." });
    const badge = { id: (badges.reduce((max, b) => Math.max(max, b.id), 0) || 0) + 1, name, icon, color };
    badges.push(badge);
    await setState(env, "badges", badges);
    await audit(env, me, "badge created", `${icon} ${name}`);
    return json(200, { badges });
  }
  if (path === "/api/admin/badge" && body.action === "delete") {
    const id = Number(body.badgeId);
    const badges = await badgeList(env);
    const badge = badges.find((b) => b.id === id);
    if (!badge) return json(404, { error: "No such badge." });
    await setState(env, "badges", badges.filter((b) => b.id !== id));
    for (const user of await accounts.allUsers(env)) if (user.badges.includes(id)) await accounts.updateUser(env, user.id, { badges: user.badges.filter((b) => b !== id) });
    await audit(env, me, "badge deleted", badge.name);
    return json(200, { badges: await badgeList(env) });
  }

  if (path === "/api/admin/delete-account-chat") {
    // After /api/admin/delete-account: its in-game chat messages, a page of the log at a time (the panel calls until next is null).
    if (!owner) return json(403, { error: "Only the owner deletes accounts." });
    const uid = Number(body.uid);
    if (!(uid > 0) || await first(env, "SELECT id FROM accounts WHERE id = ?", uid)) return json(400, { error: "Delete the account first." });
    return json(200, await forget.deleteChatPage(env, uid, Number(body.after) || 0));
  }

  // The rest act on one account.
  const target = await accounts.userById(env, Number(body.userId));
  if (!target) return json(404, { error: "No such account." });
  // Only the owner changes an admin's account (a password reset of one would be taking it over).
  if (!owner && accounts.isStaff(target)) return json(403, { error: "Admin accounts can only be changed by the owner." });
  const done = async () => json(200, { account: { ...accounts.publicUser(await accounts.userById(env, target.id)), banned: accounts.banOf(await accounts.userById(env, target.id)) } });

  if (path === "/api/admin/delete-account") {
    // The right to be forgotten (/delete-my-data): the owner only, never an admin's account, and only with the name typed again.
    if (!owner) return json(403, { error: "Only the owner deletes accounts." });
    if (accounts.isStaff(target)) return json(400, { error: "Admin accounts can't be deleted." });
    if (String(body.confirm ?? "").trim().replace(/^@/, "").toLowerCase() !== String(target.name).toLowerCase()) return json(400, { error: "Type the account's username to confirm." });
    await accounts.endSessions(env, target.id);
    c.ctx.waitUntil(tellHost(env, "/__game/kick", { userId: target.id, reason: "This account was deleted." }));
    const removed = await forget.deleteAccount(env, target);
    // No name in the audit log: only the id the account had.
    await audit(env, me, "account deleted", `#${target.id}`);
    return json(200, { deleted: target.id, removed });
  }
  if (path === "/api/admin/badge" && (body.action === "give" || body.action === "take")) {
    const id = Number(body.badgeId);
    const badge = (await badgeList(env)).find((b) => b.id === id);
    if (!badge) return json(404, { error: "No such badge." });
    const badges = target.badges.filter((b) => b !== id);
    if (body.action === "give") badges.push(id);
    await accounts.updateUser(env, target.id, { badges });
    await audit(env, me, body.action === "give" ? "badge given" : "badge taken", `${badge.name}: @${target.name}`);
    return done();
  }
  if (path === "/api/admin/playtester") {
    await accounts.updateUser(env, target.id, { playtester: Boolean(body.playtester) });
    await audit(env, me, body.playtester ? "playtester given" : "playtester taken", `@${target.name}`);
    return done();
  }
  if (path === "/api/admin/tester") {
    await accounts.updateUser(env, target.id, { tester: Boolean(body.tester) });
    await audit(env, me, body.tester ? "early tester given" : "early tester taken", `@${target.name}`);
    return done();
  }
  if (path === "/api/admin/no-discord") {
    // The account plays without linking Discord (the link is still allowed; the ban list only reaches accounts that linked one).
    await accounts.updateUser(env, target.id, { discordExempt: Boolean(body.exempt) });
    await audit(env, me, body.exempt ? "Discord not needed" : "Discord needed again", `@${target.name}`);
    return done();
  }
  if (path === "/api/admin/verify") {
    await accounts.updateUser(env, target.id, { verified: Boolean(body.verified) });
    await audit(env, me, body.verified ? "verified" : "verification taken", `@${target.name}`);
    return done();
  }
  if (path === "/api/admin/ban") {
    if (accounts.isStaff(target)) return json(400, { error: "Admins can't be banned." });
    const days = Number(body.days);
    const ban = { reason: cleanText(body.reason, 120), until: days > 0 ? Date.now() + Math.min(days, 3650) * 864e5 : null, at: Date.now(), by: me.name };
    await accounts.updateUser(env, target.id, { banned: ban });
    await accounts.endSessions(env, target.id);
    // In a game right now: the host's PC removes them.
    c.ctx.waitUntil(tellHost(env, "/__game/kick", { userId: target.id, reason: accounts.banMessage(ban) }));
    await audit(env, me, "banned", `@${target.name}${days > 0 ? ` for ${days} days` : ""}${ban.reason ? `: ${ban.reason}` : ""}`);
    return done();
  }
  if (path === "/api/admin/age-revoke") {
    await accounts.updateUser(env, target.id, { adult: null });
    // In an 18+ game right now: the host's PC takes them out.
    c.ctx.waitUntil(tellHost(env, "/__game/adult", { placeIds: await adultPlaces(env), revoked: target.id }));
    await audit(env, me, "18+ verification taken", `@${target.name}`);
    return done();
  }
  if (path === "/api/admin/unban") {
    await accounts.updateUser(env, target.id, { banned: null });
    await audit(env, me, "unbanned", `@${target.name}`);
    return done();
  }
  if (path === "/api/admin/reset-password") {
    const result = await accounts.resetPassword(env, target.id);
    await audit(env, me, "password reset", `@${target.name}`);
    return json(200, { password: result.password });
  }
  return json(404, { error: "Unknown admin action." });
}
