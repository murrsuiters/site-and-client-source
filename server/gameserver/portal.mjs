// The site around the game (Reggie's Client): accounts, catalog, avatar
// editor and games list. Everything is local to this server:
//   data/accounts.json        users (scrypt password hashes)
//   data/sessions.json        login sessions (cookie "rps")
//   data/catalog.json         names/types/templates of catalog items
//   data/thumbs/<id>.png      item thumbnails (fetched once from Roblox)
//   data/avatars/<userId>.json  each account's outfit
// Items are every wearable asset in the local asset store (assets/); typing
// an asset id imports it with tools/assets/extract.mjs (ROBLOX_COOKIE, if
// the server has one, is passed on for items that need a login). All free.
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { parse } from "./rbx-binary.mjs";
import { avatarScene } from "./avatar.mjs";
import { checkProfile, profileOf, searchPeople } from "./profile-rules.mjs";
import { adultPlaces } from "./adult-places.mjs";
import { hatPictureUrl, searchHats } from "./hat-search.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA = join(ROOT, "data");
const THUMBS = join(DATA, "thumbs");
// Player icons (4.4): PNGs the portal renders of each saved avatar.
const PLAYER_THUMBS = join(DATA, "headshots");
const PLAYER_THUMB_KINDS = ["headshot", "avatar"];
const AVATARS = join(DATA, "avatars");
for (const dir of [DATA, THUMBS, AVATARS]) mkdirSync(dir, { recursive: true });

export const WEARABLE = new Map([
  [2, "T-Shirt"], [8, "Hat"], [11, "Shirt"], [12, "Pants"], [17, "Head"], [18, "Face"],
  [27, "Torso"], [28, "Right Arm"], [29, "Left Arm"], [30, "Left Leg"], [31, "Right Leg"],
  [41, "Hair"], [42, "Face Accessory"], [43, "Neck"], [44, "Shoulder"], [45, "Front"], [46, "Back"], [47, "Waist"], [79, "Dynamic Head"]
]);
// Slots that hold one item: wearing another replaces it.
const SINGLE = new Set([2, 11, 12, 17, 18, 27, 28, 29, 30, 31, 79]);
const DEFAULT_COLORS = { head: "f8f8f8", torso: "f8f8f8", leftArm: "f8f8f8", rightArm: "f8f8f8", leftLeg: "f8f8f8", rightLeg: "f8f8f8" };

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };
const writeJson = (file, value) => { writeFileSync(file + ".tmp", JSON.stringify(value, null, 1)); renameSync(file + ".tmp", file); };

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => { size += chunk.length; if (size > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(chunk); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); } });
    req.on("error", reject);
  });
}
const cookieOf = (req, name) => {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
};

/** The games this server runs (also sent to the public site, tools/host-online.mjs). */
/** Every place this PC can run (listed on the site or not): the ids a join may ask for. */
export function knownPlaceIds() {
  const ids = new Set([1818, 9000100]);
  for (const file of ["places.json", "site-places.json"]) for (const id of Object.keys(readJson(join(ROOT, "places", file), {}))) if (Number(id) > 0) ids.add(Number(id));
  return ids;
}
export function listGames() {
  const games = [{ placeId: 1818, name: "Crossroads", genre: "Classic" }];
  const registry = readJson(join(ROOT, "places", "places.json"), {});
  const names = { 9000001: ["Mansion Tycoon", "Tycoon"], 9000002: ["Run Fast To Win", "Obby"], 9000003: ["Retail Tycoon", "Tycoon"], 9000004: ["Murder Mystery 2", "Mystery"] };
  // Places that came from the site (website/tools/site-sync.mjs pullPlaces) have their names there.
  const fromSite = readJson(join(ROOT, "places", "site-places.json"), {});
  for (const [id, file] of Object.entries(registry)) {
    games.push({ placeId: Number(id), name: fromSite[id]?.name ?? names[id]?.[0] ?? String(file).replace(/\.rbxlx?$/i, ""), genre: fromSite[id]?.genre ?? names[id]?.[1] ?? "Game" });
  }
  games.push({ placeId: 9000100, name: "Material Test", genre: "Test place" });
  // places/public.json ([placeId, ...]): only these are listed on the site
  // (e.g. [9000010]: NepGame only). Without it, every installed game is.
  const listed = readJson(join(ROOT, "places", "public.json"), null);
  if (Array.isArray(listed) && listed.length) return games.filter((g) => listed.map(Number).includes(g.placeId));
  return games;
}

// social(meId, userId) -> { relation, count, friends } comes from the friends
// store and who is in a game (server.mjs), for profiles.
export function createPortal({ send, sendJson, serveFile, siteOrigin = (req) => `http://${req.headers.host}`, log = console.log, social = null }) {
  // ---- accounts ----------------------------------------------------------
  const accountsFile = join(DATA, "accounts.json");
  const sessionsFile = join(DATA, "sessions.json");
  const accounts = readJson(accountsFile, { nextId: 1001, users: {} });
  const sessions = readJson(sessionsFile, {});
  const SESSION_DAYS = 30;
  const hash = (password, salt) => scryptSync(password, salt, 32).toString("hex");
  const userById = (id) => Object.values(accounts.users).find((u) => u.id === Number(id)) ?? null;
  function newSession(res, user) {
    const token = randomBytes(24).toString("base64url");
    sessions[token] = { userId: user.id, expires: Date.now() + SESSION_DAYS * 864e5 };
    writeJson(sessionsFile, sessions);
    res.setHeader("Set-Cookie", `rps=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`);
  }
  /** The signed-in account of a request, or null. */
  function accountFor(req) {
    const token = cookieOf(req, "rps");
    const session = token && sessions[token];
    if (!session || session.expires < Date.now()) return null;
    return userById(session.userId);
  }
  const displayNameOf = (u) => (u && u.displayName) || (u && u.name) || null;
  const publicUser = (u) => u && { id: u.id, name: u.name, displayName: displayNameOf(u), created: u.created };
  /** The account id of a username (any case), or null. */
  const idOfName = (name) => accounts.users[String(name).trim().toLowerCase()]?.id ?? null;
  /** Names of an account id (in-game names, profiles), or null. */
  function namesOf(id) {
    const u = userById(id);
    return u ? { name: u.name, displayName: displayNameOf(u) } : null;
  }
  // Display names (4.7): what players see in game; the username stays the
  // login and the @handle. Same rules as Roblox's: 3-20 letters, numbers,
  // underscores or single spaces between words.
  function checkDisplayName(value) {
    const name = String(value ?? "").trim();
    if (name.length < 3 || name.length > 20) return { error: "Display names are 3-20 characters." };
    if (!/^[A-Za-z0-9_]+( [A-Za-z0-9_]+)*$/.test(name)) return { error: "Use letters, numbers, _ and single spaces." };
    return { name };
  }

  // ---- catalog -------------------------------------------------------------
  const catalogFile = join(DATA, "catalog.json");
  const catalog = readJson(catalogFile, { items: {} });
  const storeIndex = () => readJson(join(ROOT, "assets", "index.json"), { ids: {}, failed: {} });
  // Names from imported Roblox avatars (tools/avatar) seed the catalog.
  function seedNames() {
    try {
      for (const dir of readJson(join(ROOT, "avatars", "active.json"), null) ? [String(readJson(join(ROOT, "avatars", "active.json"), {}).userId)] : []) {
        const avatar = readJson(join(ROOT, "avatars", dir, "avatar.json"), null);
        for (const a of avatar?.assets ?? []) catalog.items[a.id] ??= { id: a.id, name: a.name, assetTypeId: a.assetTypeId };
      }
    } catch {}
  }
  seedNames();
  /** The template image id of clothing (Shirt/Pants/T-shirt) or a face, from its model. */
  function templateOf(id, entry) {
    if (![2, 11, 12, 18].includes(entry.assetTypeId)) return null;
    try {
      const { result } = parse(readFileSync(join(ROOT, "assets", "blobs", entry.hash)));
      for (const e of result) {
        const v = e.Properties?.ShirtTemplate?.value ?? e.Properties?.PantsTemplate?.value ?? e.Properties?.Graphic?.value ?? e.Properties?.Texture?.value;
        const m = /(\d{3,})/.exec(String(v ?? ""));
        if (m) return m[1];
      }
    } catch {}
    return null;
  }
  const pending = new Set();
  async function fillDetails(id) {
    if (pending.has(id)) return;
    pending.add(id);
    try {
      const item = catalog.items[id] ??= { id: Number(id) };
      if (!item.name || !item.creator) {
        const r = await fetch(`https://economy.roblox.com/v2/assets/${id}/details`, { signal: AbortSignal.timeout(8000) });
        if (r.ok) { const d = await r.json(); item.name ??= d.Name; item.creator = d.Creator?.Name ?? item.creator; item.description = String(d.Description ?? "").slice(0, 300); }
      }
      const thumb = join(THUMBS, `${id}.png`);
      if (!existsSync(thumb)) {
        const r = await fetch(`https://thumbnails.roblox.com/v1/assets?assetIds=${id}&size=420x420&format=Png`, { signal: AbortSignal.timeout(8000) });
        const url = r.ok ? (await r.json()).data?.[0]?.imageUrl : null;
        if (url) { const img = await fetch(url, { signal: AbortSignal.timeout(10000) }); if (img.ok) writeFileSync(thumb, Buffer.from(await img.arrayBuffer())); }
      }
      writeJson(catalogFile, catalog);
    } catch {} finally { pending.delete(id); }
  }
  function listCatalog() {
    const index = storeIndex();
    const items = [];
    for (const [id, entry] of Object.entries(index.ids)) {
      if (!WEARABLE.has(entry.assetTypeId)) continue;
      const known = catalog.items[id] ??= { id: Number(id) };
      known.assetTypeId = entry.assetTypeId;
      if (known.template === undefined) known.template = templateOf(id, entry);
      if (!known.name || !existsSync(join(THUMBS, `${id}.png`))) fillDetails(id);
      items.push({ id: Number(id), name: known.name ?? `Item ${id}`, creator: known.creator ?? "", type: WEARABLE.get(entry.assetTypeId),
        assetTypeId: entry.assetTypeId, template: known.template, thumb: existsSync(join(THUMBS, `${id}.png`)) ? `/api/thumb/${id}` : null, price: 0 });
    }
    return items.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  }
  // One import at a time (the extractor writes assets/index.json).
  let importing = Promise.resolve();
  function importAsset(id) {
    const run = importing.then(() => new Promise((resolve) => {
      const child = spawn(process.execPath, ["tools/assets/extract.mjs", "--ids", String(id), "--deep", "2", "--retry"], { cwd: ROOT, env: process.env, stdio: "ignore" });
      child.on("exit", resolve);
      child.on("error", resolve);
    }));
    importing = run.catch(() => {});
    return run.then(async () => {
      const index = storeIndex();
      const entry = index.ids[id];
      if (!entry) {
        const reason = index.failed?.[id] ?? "unknown";
        return { error: /AUTH|401/.test(reason)
          ? "This item needs a Roblox login to download. Start the server with ROBLOX_COOKIE set (an alt is fine) and try again."
          : `Roblox did not give this asset: ${reason}` };
      }
      if (!WEARABLE.has(entry.assetTypeId)) return { error: `That is not an avatar item (asset type ${entry.assetTypeId}).` };
      await fillDetails(String(id));
      return { item: listCatalog().find((i) => i.id === Number(id)) };
    });
  }

  // ---- avatars --------------------------------------------------------------
  const avatarFile = (userId) => join(AVATARS, `${Number(userId)}.json`);
  // An account's items (owned): the catalog items it added, the only ones its
  // avatar page lists and it can wear (as the site: website/src/portal.js).
  // An outfit saved before there were added items counts what it wears.
  function avatarOf(userId) {
    const saved = readJson(avatarFile(userId), null);
    const assets = (saved?.assets ?? []).map(Number).filter(Boolean);
    const owned = [...new Set([...(Array.isArray(saved?.owned) ? saved.owned : assets).map(Number).filter(Boolean), ...assets])];
    return { bodyColors: { ...DEFAULT_COLORS, ...(saved?.bodyColors ?? {}) }, assets, adjust: saved?.adjust ?? {}, owned };
  }
  // Accessory adjustments, as the avatar editor allows: position (studs) and
  // rotation (degrees) in the attachment's space, uniform scale.
  const LIMITS = { position: 1, rotation: 180, scale: [0.5, 1.5] };
  function cleanAdjust(adjust, keep) {
    const out = {};
    for (const [id, a] of Object.entries(adjust ?? {})) {
      if (!keep.has(Number(id)) || !a || typeof a !== "object") continue;
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) ? Number(v) : 0));
      const position = [0, 1, 2].map((i) => clamp(a.position?.[i], -LIMITS.position, LIMITS.position));
      const rotation = [0, 1, 2].map((i) => clamp(a.rotation?.[i], -LIMITS.rotation, LIMITS.rotation));
      // Scale: one number, or per axis (Roblox's editor can stretch one axis).
      const raw = Array.isArray(a.scale) ? a.scale : [a.scale ?? 1, a.scale ?? 1, a.scale ?? 1];
      const scale = [0, 1, 2].map((i) => clamp(raw[i] ?? 1, ...LIMITS.scale));
      if (position.some(Boolean) || rotation.some(Boolean) || scale.some((v) => v !== 1)) out[id] = { position, rotation, scale };
    }
    return out;
  }
  /** An outfit as gameserver/avatar.mjs takes it, adjustments as Roblox's accessory "meta". */
  function specOf(avatar) {
    const index = storeIndex();
    const meta = (a) => a && { position: { X: a.position[0], Y: a.position[1], Z: a.position[2] },
      rotation: { X: a.rotation[0], Y: a.rotation[1], Z: a.rotation[2] },
      scale: Array.isArray(a.scale) ? { X: a.scale[0], Y: a.scale[1], Z: a.scale[2] } : { X: a.scale, Y: a.scale, Z: a.scale } };
    return {
      bodyColor3s: Object.fromEntries(Object.entries(avatar.bodyColors).map(([k, v]) => [`${k}Color3`, v])),
      assets: avatar.assets.filter((id) => index.ids[id]).map((id) => ({ id, name: catalog.items[id]?.name ?? String(id),
        assetTypeId: index.ids[id].assetTypeId, meta: meta(avatar.adjust?.[id]) }))
    };
  }
  /** Saves an outfit of added items only; add / remove: ids added now or given back (taken off too). */
  function saveAvatar(userId, body, { add = [], remove = [] } = {}) {
    const index = storeIndex();
    const gone = new Set(remove.map(Number));
    const owned = [...new Set([...avatarOf(userId).owned, ...add.map(Number).filter(Boolean)])].filter((id) => !gone.has(id));
    const mine = new Set(owned);
    const colors = {};
    for (const key of Object.keys(DEFAULT_COLORS)) {
      const v = String(body?.bodyColors?.[key] ?? DEFAULT_COLORS[key]).replace(/^#/, "").toLowerCase();
      colors[key] = /^[0-9a-f]{6}$/.test(v) ? v : DEFAULT_COLORS[key];
    }
    // Only stored wearables; one per single slot (the last one wins).
    const kept = new Map();
    let accessories = 0;
    for (const id of (Array.isArray(body?.assets) ? body.assets : []).map(Number)) {
      const type = index.ids[id]?.assetTypeId;
      if (!WEARABLE.has(type) || !mine.has(id)) continue;
      if (SINGLE.has(type)) kept.set(`slot${type}`, id);
      else if (accessories++ < 20) kept.set(`acc${id}`, id);
    }
    const assets = [...kept.values()];
    const avatar = { bodyColors: colors, assets, adjust: cleanAdjust(body?.adjust, new Set(assets)), owned };
    writeJson(avatarFile(userId), avatar);
    return avatar;
  }
  /** What gameserver/avatar.mjs dresses a character in (null: the default avatar). */
  /** A player's rendered icon (kind: headshot | avatar): { file, version } or null. */
  function playerThumb(userId, kind) {
    if (!PLAYER_THUMB_KINDS.includes(kind)) return null;
    const file = join(PLAYER_THUMBS, `${Number(userId)}-${kind}.png`);
    try { return { file, version: Math.floor(statSync(file).mtimeMs).toString(36) }; } catch { return null; }
  }
  function savePlayerThumbs(userId, body) {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const images = {};
    for (const kind of PLAYER_THUMB_KINDS) {
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(body[kind] ?? ""));
      const bytes = match && Buffer.from(match[1], "base64");
      if (!bytes || bytes.length > 512 * 1024 || !bytes.subarray(0, 8).equals(PNG)) return null;
      images[kind] = bytes;
    }
    mkdirSync(PLAYER_THUMBS, { recursive: true });
    for (const [kind, bytes] of Object.entries(images)) writeFileSync(join(PLAYER_THUMBS, `${Number(userId)}-${kind}.png`), bytes);
    return true;
  }

  function avatarSpec(userId) {
    if (!existsSync(avatarFile(userId))) return null;
    return specOf(avatarOf(userId));
  }

  // ---- HTTP ----------------------------------------------------------------------
  // Rate limits for the costlier calls (as website/src/ratelimit.js, counted in memory here).
  const tries = new Map();
  /** true when `key` has had more than `limit` calls in the last `seconds`. */
  function tooMany(key, limit, seconds) {
    const now = Date.now();
    const recent = (tries.get(key) ?? []).filter((t) => now - t < seconds * 1000);
    recent.push(now);
    tries.set(key, recent);
    if (tries.size > 2000) for (const [k, v] of tries) if (!v.length || now - v.at(-1) > 3600e3) tries.delete(k);
    return recent.length > limit;
  }
  const slowDown = (res) => sendJson(res, 429, { error: "You're doing that too fast. Try again in a minute." }, { "Retry-After": "60" });
  async function handle(req, res, url) {
    const path = url.pathname;
    if (!path.startsWith("/api/auth/") && !path.startsWith("/api/account/") && !path.startsWith("/api/catalog") && !path.startsWith("/api/avatar") && !path.startsWith("/api/inventory/") && path !== "/api/config" && path !== "/api/coming-soon" && !path.startsWith("/api/portal/")
      && path !== "/api/search" && !path.startsWith("/api/profile/")
      && !path.startsWith("/api/thumb/") && path !== "/api/games" && !path.startsWith("/api/game/") && !path.startsWith("/portal/")) return false;
    if (path === "/portal/head.mesh") return (await serveFile(req, res, join(ROOT, "..", "client", "engine", "webclient", "content", "avatar", "heads", "head.mesh"))) || send(res, 404, "not found"), true;
    if (path === "/portal/face.png") return (await serveFile(req, res, join(ROOT, "..", "client", "engine", "webclient", "content", "textures", "face.png"))) || send(res, 404, "not found"), true;
    // Roblox's R6 body meshes and its body texture recipe (portal/avatar-render.js).
    const r6 = /^\/portal\/r6\/([A-Za-z0-9]+)\.mesh$/.exec(path);
    if (r6) {
      const folder = /^Composit/.test(r6[1]) ? "compositing" : "meshes";
      return (await serveFile(req, res, join(ROOT, "..", "client", "engine", "webclient", "content", "avatar", folder, `${r6[1]}.mesh`))) || send(res, 404, "not found"), true;
    }
    if (path.startsWith("/portal/")) {
      const name = path.slice("/portal/".length);
      if (!/^(draco\/)?\w[\w.-]*$/.test(name)) return send(res, 404, "not found"), true;
      return (await serveFile(req, res, join(ROOT, "..", "website", "public", "portal", name))) || send(res, 404, "not found"), true;
    }
    if (path.startsWith("/api/thumb/")) {
      const id = Number(path.slice("/api/thumb/".length));
      const file = join(THUMBS, `${id}.png`);
      if (!id || !existsSync(file)) return send(res, 404, "no thumbnail"), true;
      return send(res, 200, readFileSync(file), { "Content-Type": "image/png", "Cache-Control": "max-age=86400" }), true;
    }
    const picture = req.method === "GET" && hatPictureUrl(path);
    if (picture) {
      const image = await fetch(picture, { signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (!image?.ok) return send(res, 404, "no picture"), true;
      return send(res, 200, Buffer.from(await image.arrayBuffer()), { "Content-Type": "image/png", "Cache-Control": "max-age=86400" }), true;
    }
    const me = accountFor(req);
    // Writes need the page's own origin (no other site can sign people in or out).
    if (req.method !== "GET" && req.headers.origin && req.headers.origin !== siteOrigin(req)) {
      return sendJson(res, 403, { error: "wrong origin" }), true;
    }
    // The public site's extras (captcha, badges, the admin panel) are not on the host's own PC.
    if (path === "/api/config") return sendJson(res, 200, { turnstile: null, badges: [] }), true;
    // The site's pages and code go to a signed-in account only (as website/src/appfiles.js).
    if (path === "/api/portal/app.js" || path === "/api/portal/app.html") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      const file = path.endsWith(".js") ? "app.client.js" : "app.client.html";
      return send(res, 200, readFileSync(join(ROOT, "..", "website", "app", file)), { "Content-Type": path.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8", "Cache-Control": "no-store" }), true;
    }
    // The coming soon screen is the public site's (website/src/comingsoon.js); this PC's own site never shows it.
    if (path === "/api/coming-soon") return sendJson(res, 200, { active: false, date: null, access: true, signedIn: Boolean(me), now: Date.now() }), true;
    if (path === "/api/auth/me") return sendJson(res, 200, { user: publicUser(me), avatar: me ? avatarOf(me.id) : null, profile: me ? profileOf(me) : null }), true;
    // ---- profiles and the people search (as website/src/profiles.js) ---------
    if (path === "/api/search" || path === "/api/account/profile" || path.startsWith("/api/profile/")) {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      if (path === "/api/search") return sendJson(res, 200, { people: searchPeople(Object.values(accounts.users).map(publicUser), url.searchParams.get("q")) }), true;
      if (path === "/api/account/profile" && req.method === "POST") {
        const checked = checkProfile(await readBody(req));
        if (checked.error) return sendJson(res, 400, { error: checked.error }), true;
        Object.assign(me, checked);
        writeJson(accountsFile, accounts);
        return sendJson(res, 200, { user: publicUser(me), profile: profileOf(me) }), true;
      }
      const m = /^\/api\/profile\/([A-Za-z0-9_]{1,20})(\/scene)?$/.exec(path);
      const user = m && ((/^\d+$/.test(m[1]) && userById(Number(m[1]))) || userById(idOfName(m[1]) ?? 0));
      if (!user || req.method !== "GET") return sendJson(res, 404, { error: "No player with that name." }), true;
      const avatar = avatarOf(user.id);
      if (m[2]) {
        try { return sendJson(res, 200, await avatarScene(specOf(avatar))), true; }
        catch (error) { return sendJson(res, 500, { error: error.message }), true; }
      }
      const catalog = new Map(listCatalog().map((item) => [item.id, item]));
      const wearing = avatar.assets.map((id) => catalog.get(id)).filter(Boolean).map((i) => ({ id: i.id, name: i.name, type: i.type, assetTypeId: i.assetTypeId, thumb: i.thumb }));
      const self = me.id === user.id, showFriends = self || user.friendsPublic !== false;
      const info = social?.(me.id, user.id) ?? { relation: "NotFriends", count: 0, friends: [], presence: null };
      return sendJson(res, 200, {
        user: publicUser(user), profile: { ...profileOf(user), created: user.created ?? null }, thumbs: null, wearing,
        presence: { online: Boolean(info.presence), placeId: info.presence?.placeId ?? null },
        relation: self ? "Self" : info.relation, friendCount: showFriends ? info.count : null, friends: showFriends ? info.friends : null
      }), true;
    }
    if (path === "/api/auth/register" && req.method === "POST") {
      const body = await readBody(req);
      const name = String(body.username ?? "").trim();
      const password = String(body.password ?? "");
      if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return sendJson(res, 400, { error: "Usernames are 3-20 letters, numbers or _." }), true;
      if (password.length < 6) return sendJson(res, 400, { error: "Passwords need at least 6 characters." }), true;
      if (accounts.users[name.toLowerCase()]) return sendJson(res, 409, { error: "That username is taken." }), true;
      const salt = randomBytes(16).toString("hex");
      const user = { id: accounts.nextId++, name, salt, hash: hash(password, salt), created: new Date().toISOString() };
      accounts.users[name.toLowerCase()] = user;
      writeJson(accountsFile, accounts);
      newSession(res, user);
      log(`[portal] registered ${name} (${user.id})`);
      return sendJson(res, 200, { user: publicUser(user) }), true;
    }
    if (path === "/api/auth/login" && req.method === "POST") {
      const body = await readBody(req);
      if (tooMany(`login:${req.socket.remoteAddress}:${String(body.username ?? "").toLowerCase().slice(0, 20)}`, 10, 600)) return slowDown(res), true;
      const user = accounts.users[String(body.username ?? "").trim().toLowerCase()];
      const ok = user && timingSafeEqual(Buffer.from(hash(String(body.password ?? ""), user.salt), "hex"), Buffer.from(user.hash, "hex"));
      if (!ok) return sendJson(res, 401, { error: "Wrong username or password." }), true;
      newSession(res, user);
      return sendJson(res, 200, { user: publicUser(user) }), true;
    }
    if (path === "/api/auth/logout" && req.method === "POST") {
      const token = cookieOf(req, "rps");
      if (token) { delete sessions[token]; writeJson(sessionsFile, sessions); }
      res.setHeader("Set-Cookie", "rps=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/avatar/thumbnails" && req.method === "POST") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      const ok = savePlayerThumbs(me.id, await readBody(req, 2 * 1024 * 1024));
      return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 400, { error: "Expected two PNG images." }), true;
    }
    if (path === "/api/account/settings" && req.method === "POST") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      const body = await readBody(req);
      const checked = checkDisplayName(body.displayName);
      if (checked.error) return sendJson(res, 400, { error: checked.error }), true;
      me.displayName = checked.name === me.name ? undefined : checked.name;
      writeJson(accountsFile, accounts);
      log(`[portal] ${me.name} (${me.id}) display name: ${displayNameOf(me)}`);
      return sendJson(res, 200, { user: publicUser(me) }), true;
    }
    if (path === "/api/account/password" && req.method === "POST") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      const body = await readBody(req);
      const password = String(body.password ?? "");
      if (!timingSafeEqual(Buffer.from(hash(String(body.current ?? ""), me.salt), "hex"), Buffer.from(me.hash, "hex"))) return sendJson(res, 403, { error: "The current password is wrong." }), true;
      if (password.length < 6) return sendJson(res, 400, { error: "Passwords need at least 6 characters." }), true;
      me.salt = randomBytes(16).toString("hex");
      me.hash = hash(password, me.salt);
      writeJson(accountsFile, accounts);
      log(`[portal] ${me.name} (${me.id}) changed their password`);
      return sendJson(res, 200, { user: publicUser(me) }), true;
    }
    if (path === "/api/catalog" && req.method === "GET") return sendJson(res, 200, { items: listCatalog() }), true;
    if (path === "/api/catalog/import" && req.method === "POST") {
      if (!me) return sendJson(res, 401, { error: "Sign in to import items." }), true;
      if (tooMany(`import:${me.id}`, 30, 3600) || tooMany(`import-burst:${me.id}`, 6, 60)) return slowDown(res), true;
      const body = await readBody(req);
      const id = Number(body.assetId);
      if (!Number.isSafeInteger(id) || id <= 0) return sendJson(res, 400, { error: "Type an asset id (numbers only)." }), true;
      const result = await importAsset(id);
      if (result.item) {
        log(`[portal] ${me.name} imported ${id} ${result.item.name}`);
        result.avatar = saveAvatar(me.id, avatarOf(me.id), { add: [result.item.id] });
      }
      return sendJson(res, result.error ? 422 : 200, result), true;
    }
    if (path === "/api/avatar/hats" && req.method === "GET") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      if (tooMany(`hats:${me.id}`, 30, 60)) return slowDown(res), true;
      const { status = 200, ...found } = await searchHats(url.searchParams.get("q"), url.searchParams.get("cursor") ?? "");
      return sendJson(res, status, found), true;
    }
    // Adding an item the site has to the account's items, or giving it back (taken off too).
    if ((path === "/api/inventory/add" || path === "/api/inventory/remove") && req.method === "POST") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      const id = Number((await readBody(req)).assetId);
      if (path.endsWith("add")) {
        if (!listCatalog().some((i) => i.id === id)) return sendJson(res, 404, { error: "The site does not have that item." }), true;
        return sendJson(res, 200, { avatar: saveAvatar(me.id, avatarOf(me.id), { add: [id] }) }), true;
      }
      return sendJson(res, 200, { avatar: saveAvatar(me.id, avatarOf(me.id), { remove: [id] }) }), true;
    }
    // The 3D viewer's scene: the posted (unsaved) outfit, or the saved one.
    if (path === "/api/avatar/scene") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      let avatar = avatarOf(me.id);
      if (req.method === "POST") {
        const body = await readBody(req);
        const index = storeIndex();
        const assets = (Array.isArray(body.assets) ? body.assets : []).map(Number).filter((id) => WEARABLE.has(index.ids[id]?.assetTypeId)).slice(0, 24);
        avatar = { bodyColors: { ...DEFAULT_COLORS, ...Object.fromEntries(Object.entries(body.bodyColors ?? {}).filter(([k, v]) => k in DEFAULT_COLORS && /^[0-9a-f]{6}$/i.test(String(v)))) },
          assets, adjust: cleanAdjust(body.adjust, new Set(assets)) };
      }
      try { return sendJson(res, 200, await avatarScene(specOf(avatar))), true; }
      catch (error) { return sendJson(res, 500, { error: error.message }), true; }
    }
    // Copy a Roblox user's avatar: their items (imported when missing), body
    // colours and accessory adjustments, onto this account.
    if (path === "/api/avatar/copy-roblox" && req.method === "POST") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      if (tooMany(`copy:${me.id}`, 6, 3600) || tooMany(`copy-burst:${me.id}`, 2, 60)) return slowDown(res), true;
      const body = await readBody(req);
      let robloxId;
      try {
        // A user id, a profile link or a username (looked up on Roblox), as on the site (website/src/portal.js robloxIdFor).
        const raw = String(body.userId ?? "").trim();
        const link = /roblox\.com\/(?:[a-z-]+\/)?users\/(\d+)/i.exec(raw);
        if (/^\d+$/.test(raw)) robloxId = Number(raw);
        else if (link) robloxId = Number(link[1]);
        else {
          const name = raw.replace(/^@/, "");
          if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return sendJson(res, 400, { error: "Type a Roblox username or user id." }), true;
          const found = await fetch("https://users.roblox.com/v1/usernames/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ usernames: [name], excludeBannedUsers: false }), signal: AbortSignal.timeout(10000) });
          if (!found.ok) return sendJson(res, 502, { error: `Could not look up ${name} on Roblox (HTTP ${found.status}).` }), true;
          const user = (await found.json()).data?.[0];
          if (!user?.id) return sendJson(res, 404, { error: `Roblox has no user named ${name}.` }), true;
          robloxId = Number(user.id);
        }
      } catch (error) { return sendJson(res, 502, { error: `Could not reach Roblox: ${error.message}` }), true; }
      if (!Number.isSafeInteger(robloxId) || robloxId <= 0) return sendJson(res, 400, { error: "Type a Roblox username or user id." }), true;
      try {
        const r = await fetch(`https://avatar.roblox.com/v2/avatar/users/${robloxId}/avatar`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) return sendJson(res, 404, { error: `Roblox has no avatar for user ${robloxId} (HTTP ${r.status}).` }), true;
        const roblox = await r.json();
        const wanted = (roblox.assets ?? []).filter((a) => WEARABLE.has(a.assetType?.id));
        const missing = [];
        for (const a of wanted) {
          if (!storeIndex().ids[a.id]) { const result = await importAsset(a.id); if (result.error) missing.push(a.name); }
          catalog.items[a.id] = { ...(catalog.items[a.id] ?? {}), id: a.id, name: catalog.items[a.id]?.name ?? a.name, assetTypeId: a.assetType.id };
        }
        writeJson(catalogFile, catalog);
        const colors = Object.fromEntries(Object.entries(roblox.bodyColor3s ?? {}).map(([k, v]) => [k.replace(/Color3$/, ""), String(v).toLowerCase()]));
        const adjust = {};
        for (const a of wanted) {
          const m = a.meta;
          if (!m?.position && !m?.rotation && !m?.scale) continue;
          adjust[a.id] = { position: [m.position?.X ?? 0, m.position?.Y ?? 0, m.position?.Z ?? 0],
            rotation: [m.rotation?.X ?? 0, m.rotation?.Y ?? 0, m.rotation?.Z ?? 0], scale: [m.scale?.X ?? 1, m.scale?.Y ?? 1, m.scale?.Z ?? 1] };
        }
        const avatar = saveAvatar(me.id, { bodyColors: colors, assets: wanted.map((a) => a.id), adjust }, { add: wanted.map((a) => a.id) });
        log(`[portal] ${me.name} copied Roblox avatar ${robloxId} (${avatar.assets.length} items${missing.length ? `, ${missing.length} missing` : ""})`);
        return sendJson(res, 200, { avatar, missing }), true;
      } catch (error) { return sendJson(res, 502, { error: `Could not reach Roblox: ${error.message}` }), true; }
    }
    if (path === "/api/avatar") {
      if (!me) return sendJson(res, 401, { error: "Sign in first." }), true;
      if (req.method === "POST") return sendJson(res, 200, { avatar: saveAvatar(me.id, await readBody(req)) }), true;
      return sendJson(res, 200, { avatar: avatarOf(me.id) }), true;
    }
    // 18+ games are joined through the public site only (adult-places.mjs): not listed here.
    // A game's own page (the Worker's gamepage.js has the full one): here, its figures without pictures or server list.
    const one = /^\/api\/game\/(\d+)$/.exec(path);
    if (one) {
      const adult = adultPlaces(), game = listGames().find((g) => g.placeId === Number(one[1]) && !adult.has(g.placeId));
      return game ? sendJson(res, 200, { game: { ...game, description: "", thumbs: [], visits: 0, online: true }, servers: [] }) : sendJson(res, 404, { error: "No such game." }), true;
    }
    if (path === "/api/games") { const adult = adultPlaces(); return sendJson(res, 200, { games: listGames().filter((g) => !adult.has(g.placeId)) }), true; }
    return false;
  }

  /** What the catalog knows about an item (Examine Avatar): { name, creator, description, assetTypeId } or null. */
  function itemInfo(id) {
    const known = catalog.items[Number(id)];
    const assetTypeId = known?.assetTypeId ?? storeIndex().ids[Number(id)]?.assetTypeId;
    if (!known && !assetTypeId) return null;
    return { name: known?.name ?? `Item ${id}`, creator: known?.creator || "Roblox", description: known?.description ?? "", assetTypeId: assetTypeId ?? 0 };
  }
  /** An item's catalog picture (a file), or null. */
  function itemThumb(id) {
    const file = join(THUMBS, `${Number(id)}.png`);
    return existsSync(file) ? file : null;
  }

  return { handle, accountFor, avatarSpec, namesOf, playerThumb, idOfName, itemInfo, itemThumb };
}
