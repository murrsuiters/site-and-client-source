// The portal's API on the public site (/api/auth, /api/account, /api/catalog,
// /api/avatar, /api/thumb, /api/games), as server/gameserver/portal.mjs answers it
// on the host's PC, with the data in D1 and R2.
import { avatarScene } from "../../server/gameserver/avatar.mjs";
import { fromJson } from "./instances.js";
import RIG from "../dist/cloudflare/rig.json";
import * as accounts from "./accounts.js";
import { blobBytes, failureOf, importAssets, templateIn } from "./assets.js";
import { check, ipOf } from "./ratelimit.js";
import { all, first, getState, run } from "./db.js";
import { open, seal } from "./crypto.js";
import { bodyJson, bytes, json } from "./http.js";
import { badgeList, hiddenPlaces, playtestPlaces, sitePlaces } from "./admin.js";
import { profileOf } from "../../server/gameserver/profile-rules.mjs";
import { adultPlaces, canFreeUse, isAdult } from "./age.js";
import { hatPictureUrl, searchHats } from "../../server/gameserver/hat-search.mjs";

export const WEARABLE = new Map([
  [2, "T-Shirt"], [8, "Hat"], [11, "Shirt"], [12, "Pants"], [17, "Head"], [18, "Face"],
  [27, "Torso"], [28, "Right Arm"], [29, "Left Arm"], [30, "Left Leg"], [31, "Right Leg"],
  [41, "Hair"], [42, "Face Accessory"], [43, "Neck"], [44, "Shoulder"], [45, "Front"], [46, "Back"], [47, "Waist"], [79, "Dynamic Head"]
]);
const SINGLE = new Set([2, 11, 12, 17, 18, 27, 28, 29, 30, 31, 79]);
const DEFAULT_COLORS = { head: "f8f8f8", torso: "f8f8f8", leftArm: "f8f8f8", rightArm: "f8f8f8", leftLeg: "f8f8f8", rightLeg: "f8f8f8" };
const THUMB_KINDS = ["headshot", "avatar"];

// ---- items on the site (items: names and the rest encrypted) ---------------------------------------
const itemPlace = (id) => `items:${Number(id)}`;
async function itemOf(env, row) {
  if (!row) return null;
  const r = row.data ? await open(env, itemPlace(row.id), row.data) : {};
  return { id: row.id, asset_type: row.asset_type ?? null, has_thumb: row.has_thumb ?? 0, checked: row.checked ?? 0,
    name: r.name ?? null, creator: r.creator ?? null, description: r.description ?? null, template: r.template ?? null };
}
export const itemById = async (env, id) => itemOf(env, await first(env, "SELECT * FROM items WHERE id = ?", Number(id)));
/** Many catalog items: Map(id -> item), decrypted. */
export async function itemsByIds(env, ids) {
  const wanted = [...new Set(ids.map(Number).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < wanted.length; i += 90) {
    const part = wanted.slice(i, i + 90);
    for (const row of await all(env, `SELECT * FROM items WHERE id IN (${part.map(() => "?").join(",")})`, ...part)) out.set(row.id, await itemOf(env, row));
  }
  return out;
}
/**
 * Changes an item. `fill`: values kept if the item already has one (names
 * from imports); `set`: values always written (details from Roblox).
 */
export async function saveItem(env, id, { fill = {}, set = {} } = {}) {
  const item = (await itemById(env, id)) ?? { id: Number(id), asset_type: null, has_thumb: 0, checked: 0, name: null, creator: null, description: null, template: null };
  for (const [k, v] of Object.entries(fill)) if (item[k] == null && v != null) item[k] = v;
  for (const [k, v] of Object.entries(set)) if (v !== undefined) item[k] = v;
  const data = await seal(env, itemPlace(id), { name: item.name, creator: item.creator, description: item.description, template: item.template });
  await run(env, `INSERT INTO items (id, asset_type, has_thumb, checked, data) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET asset_type = excluded.asset_type, has_thumb = excluded.has_thumb, checked = excluded.checked, data = excluded.data`,
    Number(id), item.asset_type, item.has_thumb ? 1 : 0, item.checked ?? 0, data);
  return item;
}

async function fillDetails(env, id) {
  const item = await itemById(env, id);
  if (item?.checked && Date.now() - item.checked < 6 * 3600e3) return;
  await saveItem(env, id, { set: { checked: Date.now() } });
  try {
    if (!item?.name || !item?.creator) {
      const r = await fetch(`https://economy.roblox.com/v2/assets/${id}/details`);
      if (r.ok) {
        const d = await r.json();
        await saveItem(env, id, { fill: { name: d.Name ?? null }, set: { creator: d.Creator?.Name ?? item?.creator ?? null, description: String(d.Description ?? "").slice(0, 300) } });
      }
    }
    if (!item?.has_thumb) {
      const r = await fetch(`https://thumbnails.roblox.com/v1/assets?assetIds=${id}&size=420x420&format=Png`);
      const url = r.ok ? (await r.json()).data?.[0]?.imageUrl : null;
      const img = url ? await fetch(url) : null;
      if (img?.ok) {
        await env.FILES.put(`thumbs/${Number(id)}.png`, await img.arrayBuffer(), { httpMetadata: { contentType: "image/png" } });
        await saveItem(env, id, { set: { has_thumb: 1 } });
      }
    }
  } catch {}
}

export async function listCatalog(c) {
  const types = [...WEARABLE.keys()];
  const rows = await all(c.env, `SELECT id, type FROM assets WHERE type IN (${types.map(() => "?").join(",")})`, ...types);
  const known = await itemsByIds(c.env, rows.map((r) => r.id));
  const items = rows.map((r) => {
    const item = known.get(r.id);
    if (!item?.name || !item?.has_thumb) c.ctx.waitUntil(fillDetails(c.env, r.id));
    return { id: r.id, name: item?.name ?? `Item ${r.id}`, creator: item?.creator ?? "", type: WEARABLE.get(r.type), assetTypeId: r.type,
      template: item?.template ?? null, thumb: item?.has_thumb ? `/api/thumb/${r.id}` : null, price: 0 };
  });
  return items.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

async function importItem(c, id) {
  const { stored } = await importAssets(c.env, [id]);
  const main = stored.get(Number(id));
  if (!main) {
    const reason = (await failureOf(c.env, id)) ?? "unknown";
    return { error: /AUTH|401|403/.test(reason)
      ? "This item needs a Roblox login to download, and the site has none set up."
      : `Roblox did not give this asset: ${reason}` };
  }
  if (!WEARABLE.has(main.type)) return { error: `That is not an avatar item (asset type ${main.type}).` };
  const template = main.roots ? templateIn(main.roots) : main.template ?? null;
  await saveItem(c.env, id, { set: { asset_type: main.type, ...(template ? { template } : {}) } });
  await fillDetails(c.env, id);
  return { item: (await listCatalog(c)).find((i) => i.id === Number(id)) };
}

/**
 * A Roblox bundle (a link like roblox.com/bundles/123/Name: dynamic heads, body bundles): its avatar items, each imported like an
 * asset id. Items that are not avatar items (animations, shoes' extras) are left out.
 */
async function importBundle(c, bundleId) {
  let details;
  try {
    const r = await fetch(`https://catalog.roblox.com/v1/bundles/${Number(bundleId)}/details`, { headers: { "User-Agent": "Roblox/WinInet" } });
    if (!r.ok) return { error: r.status === 404 ? "Roblox has no bundle with that id." : `Roblox did not give that bundle (${r.status}).` };
    details = await r.json();
  } catch { return { error: "Could not reach Roblox to read that bundle. Try again in a moment." }; }
  const ids = [...new Set((details.items ?? []).filter((i) => i.type === "Asset").map((i) => Number(i.id)).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 20);
  if (!ids.length) return { error: "That bundle has no avatar items to import." };
  const items = [];
  let problem = null;
  for (const id of ids) {
    const result = await importItem(c, id);
    if (result.item) items.push(result.item); else problem ??= result.error;
  }
  if (!items.length) return { error: problem ?? "Nothing in that bundle could be imported." };
  return { items, item: items.find((i) => i.type === "Dynamic Head") ?? items[0], bundle: String(details.name ?? "").slice(0, 80) };
}
/** What was typed in the import box: an asset id, a catalog / library link, or a bundle link. */
function importTarget(text) {
  const raw = String(text ?? "").trim();
  const bundle = /\/bundles\/(\d+)/i.exec(raw);
  if (bundle) return { bundle: Number(bundle[1]) };
  const link = /\/(?:catalog|library|asset)\/(\d+)/i.exec(raw) ?? /[?&]id=(\d+)/i.exec(raw);
  return { asset: Number(link ? link[1] : raw) };
}

// ---- avatars ---------------------------------------------------------------------
// An account's items (owned): the catalog items it added, the only ones its
// avatar page lists and it can wear. Kept in the outfit record; an outfit
// saved before there were added items counts what it wears as added.
export async function avatarOf(env, userId) {
  const row = await first(env, "SELECT data FROM outfits WHERE user_id = ?", Number(userId));
  const saved = row ? await open(env, `outfits:${Number(userId)}`, row.data) : null;
  const assets = (saved?.assets ?? []).map(Number).filter(Boolean);
  const owned = [...new Set([...(Array.isArray(saved?.owned) ? saved.owned : assets).map(Number).filter(Boolean), ...assets])];
  return { bodyColors: { ...DEFAULT_COLORS, ...(saved?.bodyColors ?? {}) }, assets, adjust: saved?.adjust ?? {}, owned, saved: Boolean(row) };
}
const LIMITS = { position: 1, rotation: 180, scale: [0.5, 1.5] };
function cleanAdjust(adjust, keep) {
  const out = {};
  for (const [id, a] of Object.entries(adjust ?? {})) {
    if (!keep.has(Number(id)) || !a || typeof a !== "object") continue;
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) ? Number(v) : 0));
    const position = [0, 1, 2].map((i) => clamp(a.position?.[i], -LIMITS.position, LIMITS.position));
    const rotation = [0, 1, 2].map((i) => clamp(a.rotation?.[i], -LIMITS.rotation, LIMITS.rotation));
    const raw = Array.isArray(a.scale) ? a.scale : [a.scale ?? 1, a.scale ?? 1, a.scale ?? 1];
    const scale = [0, 1, 2].map((i) => clamp(raw[i] ?? 1, ...LIMITS.scale));
    if (position.some(Boolean) || rotation.some(Boolean) || scale.some((v) => v !== 1)) out[id] = { position, rotation, scale };
  }
  return out;
}
async function typesOf(env, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    if (!part.length) continue;
    for (const r of await all(env, `SELECT id, type, hash FROM assets WHERE id IN (${part.map(() => "?").join(",")})`, ...part)) out.set(r.id, r);
  }
  return out;
}
function cleanColors(input) {
  const colors = {};
  for (const key of Object.keys(DEFAULT_COLORS)) {
    const v = String(input?.[key] ?? DEFAULT_COLORS[key]).replace(/^#/, "").toLowerCase();
    colors[key] = /^[0-9a-f]{6}$/.test(v) ? v : DEFAULT_COLORS[key];
  }
  return colors;
}
async function cleanOutfit(env, body) {
  const ids = (Array.isArray(body?.assets) ? body.assets : []).map(Number).filter(Boolean);
  const types = await typesOf(env, ids);
  const kept = new Map();
  let accessories = 0;
  for (const id of ids) {
    const type = types.get(id)?.type;
    if (!WEARABLE.has(type)) continue;
    if (SINGLE.has(type)) kept.set(`slot${type}`, id);
    else if (accessories++ < 20) kept.set(`acc${id}`, id);
  }
  const assets = [...kept.values()];
  return { bodyColors: cleanColors(body?.bodyColors), assets, adjust: cleanAdjust(body?.adjust, new Set(assets)) };
}
/**
 * Saves an outfit: only items the account has added are worn. add: ids it
 * adds now (an import, a copied Roblox avatar); remove: ids it gives back
 * (taken off too).
 */
export async function saveAvatar(env, userId, body, { add = [], remove = [] } = {}) {
  const current = await avatarOf(env, userId);
  const gone = new Set(remove.map(Number));
  const owned = [...new Set([...current.owned, ...add.map(Number).filter(Boolean)])].filter((id) => !gone.has(id));
  const mine = new Set(owned);
  const outfit = await cleanOutfit(env, { ...body, assets: (Array.isArray(body?.assets) ? body.assets : []).map(Number).filter((id) => mine.has(id)) });
  const avatar = { ...outfit, owned };
  const looks = await looksOf(env, userId); // (the saved, named outfits live in the same record: kept)
  await run(env, "INSERT INTO outfits (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data", Number(userId), await seal(env, `outfits:${Number(userId)}`, looks.length ? { ...avatar, looks } : avatar));
  return avatar;
}

// ---- saved outfits: named looks ---------------------------------------------------
// An account keeps up to MAX_LOOKS looks, each { id, name, bodyColors, assets, adjust, saved }: the colours, worn items and
// accessory adjustments of the avatar at the time. They are kept in the account's outfit record (so they are encrypted with it
// and follow it), and wearing one is the avatar page copying it into the avatar (items the account no longer has are left off).
export const MAX_LOOKS = 30;
async function looksOf(env, userId) {
  const row = await first(env, "SELECT data FROM outfits WHERE user_id = ?", Number(userId));
  const saved = row ? await open(env, `outfits:${Number(userId)}`, row.data) : null;
  return Array.isArray(saved?.looks) ? saved.looks : [];
}
async function writeLooks(env, userId, looks) {
  const row = await first(env, "SELECT data FROM outfits WHERE user_id = ?", Number(userId));
  const saved = row ? await open(env, `outfits:${Number(userId)}`, row.data) : null;
  const { saved: _, ...fresh } = await avatarOf(env, userId); // (no record yet: what the account sees now)
  const record = { ...(saved ?? fresh), looks };
  if (!looks.length) delete record.looks;
  await run(env, "INSERT INTO outfits (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data", Number(userId), await seal(env, `outfits:${Number(userId)}`, record));
}
const cleanName = (name) => String(name ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 30);
export async function listLooks(env, userId) { return looksOf(env, userId); }
/**
 * op "save": { name, avatar } keeps the posted avatar (only items the account has) under the name (the same name, any case, is
 * written over); "rename": { id, name }; "delete": { id }. Returns { looks } or { error, status }.
 */
export async function changeLooks(env, userId, op, body) {
  const looks = await looksOf(env, userId);
  if (op === "save") {
    const name = cleanName(body?.name);
    if (!name) return { error: "Give the outfit a name.", status: 400 };
    const current = await avatarOf(env, userId);
    const mine = new Set(current.owned);
    const outfit = await cleanOutfit(env, { ...(body?.avatar ?? {}), assets: (Array.isArray(body?.avatar?.assets) ? body.avatar.assets : []).map(Number).filter((id) => mine.has(id)) });
    const look = { name, ...outfit, saved: new Date().toISOString() };
    const same = looks.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
    if (same >= 0) looks[same] = { ...look, id: looks[same].id };
    else {
      if (looks.length >= MAX_LOOKS) return { error: `You can keep ${MAX_LOOKS} outfits. Delete one first.`, status: 400 };
      looks.push({ ...look, id: crypto.randomUUID().slice(0, 8) });
    }
  } else {
    const i = looks.findIndex((l) => l.id === String(body?.id));
    if (i < 0) return { error: "That outfit isn't there any more.", status: 404 };
    if (op === "delete") looks.splice(i, 1);
    else if (op === "rename") {
      const name = cleanName(body?.name);
      if (!name) return { error: "Give the outfit a name.", status: 400 };
      if (looks.some((l, j) => j !== i && l.name.toLowerCase() === name.toLowerCase())) return { error: "You already have an outfit with that name.", status: 400 };
      looks[i] = { ...looks[i], name };
    } else return { error: "Unknown change.", status: 400 };
  }
  await writeLooks(env, userId, looks);
  return { looks };
}
/** An outfit as server/gameserver/avatar.mjs takes it (with each item's blob hash, for the host's PC). */
export async function specOf(env, avatar) {
  const types = await typesOf(env, avatar.assets);
  const names = new Map();
  for (const [id, item] of await itemsByIds(env, avatar.assets)) names.set(id, item.name);
  const meta = (a) => a && { position: { X: a.position[0], Y: a.position[1], Z: a.position[2] }, rotation: { X: a.rotation[0], Y: a.rotation[1], Z: a.rotation[2] },
    scale: Array.isArray(a.scale) ? { X: a.scale[0], Y: a.scale[1], Z: a.scale[2] } : { X: a.scale, Y: a.scale, Z: a.scale } };
  return {
    bodyColor3s: Object.fromEntries(Object.entries(avatar.bodyColors).map(([k, v]) => [`${k}Color3`, v])),
    assets: avatar.assets.filter((id) => types.get(id)).map((id) => ({ id, name: names.get(id) ?? String(id), assetTypeId: types.get(id).type, hash: types.get(id).hash, meta: meta(avatar.adjust?.[id]) }))
  };
}
/** A player's outfit for the game: the account's saved one, else the host's default avatar. */
export async function outfitSpec(env, userId) {
  const avatar = await avatarOf(env, userId);
  if (avatar.saved) return specOf(env, avatar);
  return (await getState(env, "default-outfit", null)).value ?? { bodyColor3s: {}, assets: [] };
}
export async function scene(env, avatar) {
  const spec = await specOf(env, avatar);
  const models = [];
  for (const asset of spec.assets) {
    const data = await blobBytes(env, asset.hash);
    if (data) models.push({ asset, bytes: Buffer.from(data) });
  }
  return avatarScene({ ...spec, models }, { rig: fromJson(RIG) });
}

/**
 * The copy box takes a Roblox user id, a profile link (roblox.com/users/<id>/profile) or a username; a username is looked up on
 * Roblox here. Returns the id, or { error } with the sentence to show.
 */
async function robloxIdFor(text) {
  const raw = String(text ?? "").trim();
  if (/^\d+$/.test(raw)) return { id: Number(raw) };
  const link = /roblox\.com\/(?:[a-z-]+\/)?users\/(\d+)/i.exec(raw);
  if (link) return { id: Number(link[1]) };
  const name = raw.replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return { error: "Type a Roblox username or user id." };
  const r = await fetch("https://users.roblox.com/v1/usernames/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ usernames: [name], excludeBannedUsers: false }) });
  if (!r.ok) throw new Error(`looking up ${name}: HTTP ${r.status}`);
  const user = (await r.json()).data?.[0];
  return user?.id ? { id: Number(user.id), name: user.name } : { error: `Roblox has no user named ${name}.` };
}

async function copyRoblox(c, me, robloxId) {
  const r = await fetch(`https://avatar.roblox.com/v2/avatar/users/${robloxId}/avatar`);
  if (!r.ok) return json(404, { error: `Roblox has no avatar for user ${robloxId} (HTTP ${r.status}).` });
  const roblox = await r.json();
  const wanted = (roblox.assets ?? []).filter((a) => WEARABLE.has(a.assetType?.id));
  const { stored } = await importAssets(c.env, wanted.map((a) => a.id));
  const missing = [];
  for (const a of wanted) {
    const got = stored.get(Number(a.id));
    if (!got) { missing.push(a.name); continue; }
    await saveItem(c.env, a.id, { fill: { name: a.name ?? null, template: got.roots ? templateIn(got.roots) : got.template ?? null }, set: { asset_type: a.assetType.id } });
    c.ctx.waitUntil(fillDetails(c.env, a.id));
  }
  const colors = Object.fromEntries(Object.entries(roblox.bodyColor3s ?? {}).map(([k, v]) => [k.replace(/Color3$/, ""), String(v).toLowerCase()]));
  const adjust = {};
  for (const a of wanted) {
    const m = a.meta;
    if (!m?.position && !m?.rotation && !m?.scale) continue;
    adjust[a.id] = { position: [m.position?.X ?? 0, m.position?.Y ?? 0, m.position?.Z ?? 0], rotation: [m.rotation?.X ?? 0, m.rotation?.Y ?? 0, m.rotation?.Z ?? 0], scale: [m.scale?.X ?? 1, m.scale?.Y ?? 1, m.scale?.Z ?? 1] };
  }
  const avatar = await saveAvatar(c.env, me.id, { bodyColors: colors, assets: wanted.map((a) => a.id), adjust }, { add: wanted.map((a) => a.id) });
  return json(200, { avatar, missing });
}

async function savePlayerThumbs(env, userId, body) {
  const images = {};
  for (const kind of THUMB_KINDS) {
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(body[kind] ?? ""));
    const data = match && Uint8Array.from(atob(match[1]), (ch) => ch.charCodeAt(0));
    if (!data || data.length > 512 * 1024 || data[0] !== 0x89 || data[1] !== 0x50) return false;
    images[kind] = data;
  }
  for (const [kind, data] of Object.entries(images)) await env.FILES.put(`headshots/${Number(userId)}-${kind}.png`, data, { httpMetadata: { contentType: "image/png" } });
  await accounts.updateUser(env, userId, { thumbs: Date.now().toString(36) });
  return true;
}

// ---- games (the host's PC says which; kept while it is offline) -------------------------
/** The Games page. 18+ games (age.js) are listed only for accounts that passed the age check. */
export async function gamesList(env, viewer = null) {
  const hostPlaces = (await getState(env, "places", [])).value;
  const uploaded = await sitePlaces(env);
  const host = await env.HOST.get("host", { type: "json" });
  const online = Boolean(host);
  // Places uploaded on the site (admin panel) carry their name, genre and
  // player limit; the host's PC says which places it has ready.
  const byId = new Map();
  const hidden = new Set(await hiddenPlaces(env));
  for (const g of hostPlaces) byId.set(g.placeId, { ...g, ready: true });
  for (const p of uploaded) {
    if (!p.listed) { byId.delete(p.placeId); continue; }
    byId.set(p.placeId, { ...(byId.get(p.placeId) ?? {}), placeId: p.placeId, name: p.name, genre: p.genre, maxPlayers: p.maxPlayers, ready: byId.has(p.placeId) });
  }
  // Games of the host's PC hidden in the panel (uploaded places have their own switch).
  for (const g of hostPlaces) if (hidden.has(g.placeId) && !uploaded.some((p) => p.placeId === g.placeId)) byId.delete(g.placeId);
  const games = byId.size ? [...byId.values()] : hidden.has(1818) ? [] : [{ placeId: 1818, name: "Crossroads", genre: "Classic", ready: true }];
  // Who is playing: per place, per server (game id).
  const playing = new Map();
  for (const row of await all(env, "SELECT place_id, game_id FROM online WHERE updated > ?", Date.now() - 15 * 60e3)) {
    const servers = playing.get(row.place_id) ?? playing.set(row.place_id, new Map()).get(row.place_id);
    servers.set(row.game_id, (servers.get(row.game_id) ?? 0) + 1);
  }
  const adult = new Set(await adultPlaces(env));
  // Games in playtesting: only the admins and playtesters see them (accounts.canPlaytest).
  const playtest = new Set(await playtestPlaces(env));
  const tester = accounts.canPlaytest(viewer);
  const pages = (await getState(env, "game-info", {})).value;
  return games.filter((g) => (!adult.has(g.placeId) || isAdult(viewer)) && (!playtest.has(g.placeId) || tester)).map((g) => {
    const servers = [...(playing.get(g.placeId) ?? new Map())].map(([id, players]) => ({ id, players }));
    return { ...g, online: online && g.ready !== false, players: servers.reduce((n, s) => n + s.players, 0), servers, ...(adult.has(g.placeId) ? { adult: true } : {}), ...(playtest.has(g.placeId) ? { playtest: true } : {}), ...(pages[g.placeId]?.thumbs?.[0] ? { thumb: `/api/game-thumb/${g.placeId}/${pages[g.placeId].thumbs[0]}` } : {}) };
  });
}

/** Cloudflare Turnstile (5.19): true when no secret is set (local runs), else the token must check out. */
export async function humanCheck(c, token) {
  if (!c.env.TURNSTILE_SECRET) return true;
  if (typeof token !== "string" || !token) return false;
  const form = new FormData();
  form.append("secret", c.env.TURNSTILE_SECRET);
  form.append("response", token);
  const ip = c.request.headers.get("CF-Connecting-IP");
  if (ip) form.append("remoteip", ip);
  const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form }).then((r) => r.json()).catch(() => null);
  return Boolean(result?.success);
}

// ---- routes ----------------------------------------------------------------------------
export async function handle(c) {
  const { path, method, env } = c;
  if (path.startsWith("/api/thumb/")) {
    const object = await env.FILES.get(`thumbs/${Number(path.slice("/api/thumb/".length))}.png`);
    return object ? bytes(object.body, "image/png", { "Cache-Control": "max-age=86400" }) : json(404, { error: "no thumbnail" });
  }
  if (!/^\/api\/(auth|account|catalog|avatar|inventory|games|config)(\/|$)/.test(path)) return null;
  const picture = method === "GET" && hatPictureUrl(path);
  if (picture) {
    const slowed = await check(c, "loading pictures", [["soft", `hat-picture:${ipOf(c)}`, 600, 60]]);
    if (slowed) return slowed;
    const image = await fetch(picture, { cf: { cacheEverything: true, cacheTtl: 86400 } }).catch(() => null);
    return image?.ok ? bytes(image.body, "image/png", { "Cache-Control": "public, max-age=86400" }) : json(404, { error: "no picture" });
  }
  // What every page needs first: the Turnstile site key (if any) and the badges.
  if (path === "/api/config") return json(200, { turnstile: env.TURNSTILE_SITEKEY || null, badges: await badgeList(env), ...(await (await import("./discord.js")).publicConfig(env)) }, { "Cache-Control": "max-age=60" });
  const me = await accounts.accountFor(c);
  if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  const pub = accounts.publicUser;
  if (path === "/api/auth/me") {
    const { saved, ...avatar } = me ? await avatarOf(env, me.id) : {};
    const { linkNeeded, config: discordConfig } = await import("./discord.js");
    const setup = me ? await discordConfig(env) : {};
    // Discord (discord.js): whether it is set up, linked, and needed before this account plays.
    const discord = me ? { available: Boolean(setup.clientId && setup.clientSecret), linked: me.discord ? { username: me.discord.username } : null, required: await linkNeeded(env, me) } : null;
    return json(200, { user: me ? { ...pub(me), renameAt: accounts.nextRenameAt(me), ageVerified: isAdult(me), freeUseOk: canFreeUse(me), lite: accounts.liteOn(me) } : null, avatar: me ? avatar : null, profile: me ? profileOf(me) : null, discord });
  }
  if ((path === "/api/auth/register" || path === "/api/auth/login") && method === "POST") {
    const body = await bodyJson(c.request);
    // Guessing passwords and making accounts in bulk: a few tries per address and name, and a ceiling per name from all addresses together.
    const ip = ipOf(c), who = String(body.username ?? "").toLowerCase().slice(0, 20);
    const slowed = path.endsWith("register")
      ? await check(c, "signing up", [["strict", `register:${ip}`, 6, 3600]])
      : await check(c, "signing in", [["strict", `login:${ip}`, 40, 600], ["strict", `login:${ip}:${who}`, 8, 600], ["strict", `login-name:${who}`, 40, 600]]);
    if (slowed) return slowed;
    // Signing up needs a Discord account connected first (discord.js: the one-time cookie its sign-in left).
    const discord = path.endsWith("register") ? await import("./discord.js") : null;
    let connected = null;
    if (discord && (await discord.signupNeeded(env))) {
      connected = await discord.takeSignup(env, c.request);
      if (!connected) return json(403, { error: "Connect your Discord account to sign up.", discord: "required" });
    }
    if (!(await humanCheck(c, body.turnstile))) return json(403, { error: "The check that you're human didn't pass. Try again." });
    const result = await (path.endsWith("register") ? accounts.register(env, body) : accounts.login(env, body));
    if (result.error) return json(result.status, { error: result.error });
    const answer = json(200, { user: pub(result.user) }, { "Set-Cookie": result.cookie });
    if (connected) {
      await discord.finishSignup(env, connected, result.user);
      answer.headers.append("Set-Cookie", discord.clearSignupCookie);
    }
    return answer;
  }
  if (path === "/api/auth/logout" && method === "POST") return json(200, { ok: true }, { "Set-Cookie": await accounts.logout(c) });
  if (path === "/api/games") return json(200, { games: await gamesList(env, me) });
  if (path === "/api/catalog" && method === "GET") {
    const slowed = await check(c, "that", [["soft", `catalog:${ipOf(c)}`, 120, 60]]);
    return slowed ?? json(200, { items: await listCatalog(c) });
  }
  if (!me) return json(401, { error: path === "/api/catalog/import" ? "Sign in to import items." : "Sign in first." });
  if (path === "/api/account/password" && method === "POST") {
    const slowed = await check(c, "that", [["strict", `password:${me.id}`, 10, 3600]], { me, adminFree: false });
    if (slowed) return slowed;
    const result = await accounts.changePassword(c, me, await bodyJson(c.request));
    return result.error ? json(result.status, { error: result.error }) : json(200, { user: pub(result.user) }, { "Set-Cookie": result.cookie });
  }
  if (path === "/api/account/settings" && method === "POST") {
    const result = await accounts.setDisplayName(env, me, (await bodyJson(c.request)).displayName);
    return result.error ? json(result.status, { error: result.error }) : json(200, { user: pub(result.user) });
  }
  // A new username, once a day (accounts.changeUsername).
  if (path === "/api/account/username" && method === "POST") {
    const result = await accounts.changeUsername(env, me, (await bodyJson(c.request)).username);
    if (result.error) return json(result.status, { error: result.error, ...(result.nextAt ? { renameAt: result.nextAt } : {}) });
    const { audit } = await import("./admin.js");
    await audit(env, null, "username changed", `@${result.old} -> @${result.user.name} (#${me.id})`).catch(() => {});
    return json(200, { user: { ...pub(result.user), renameAt: accounts.nextRenameAt(result.user) } });
  }
  // The experimental client (accounts.liteOn): which client Play opens. On unless turned off.
  if (path === "/api/account/lite" && method === "POST") {
    return json(200, { lite: accounts.liteOn(await accounts.updateUser(env, me.id, { lite: (await bodyJson(c.request)).on === true })) });
  }
  if (path === "/api/catalog/import" && method === "POST") {
    // Each import downloads from Roblox and stores files: a handful a minute, a few dozen an hour.
    const slowed = await check(c, "importing items", [["soft", `import:${me.id}`, 6, 60], ["strict", `import:${me.id}`, 30, 3600], ["strict", `import-ip:${ipOf(c)}`, 60, 3600]], { me });
    if (slowed) return slowed;
    const target = importTarget((await bodyJson(c.request)).assetId);
    const id = target.asset;
    if (!target.bundle && (!Number.isSafeInteger(id) || id <= 0)) return json(400, { error: "Type an asset id, or paste a link to an item or a bundle." });
    let result = target.bundle ? await importBundle(c, target.bundle) : await importItem(c, id);
    // A bundle's number pasted as an item id (a catalog link of a bundle, or just the number): it is no asset, so it is tried as a bundle.
    if (result.error && !target.bundle) {
      const asBundle = await importBundle(c, id);
      if (asBundle.item) result = asBundle;
    }
    // Imported: added to the importer's items.
    if (result.item) { const now = await avatarOf(env, me.id); result.avatar = await saveAvatar(env, me.id, now, { add: (result.items ?? [result.item]).map((i) => i.id) }); }
    return json(result.error ? 422 : 200, result);
  }
  // The avatar page's hat search (hat-search.mjs): Roblox's own search. A result is imported when it is added.
  if (path === "/api/avatar/hats" && method === "GET") {
    const slowed = await check(c, "searching", [["soft", `hats:${me.id}`, 30, 60]], { me });
    if (slowed) return slowed;
    const { status = 200, ...found } = await searchHats(c.url.searchParams.get("q"), c.url.searchParams.get("cursor") ?? "");
    return json(status, found);
  }
  // Adding an item the site has to the account's items, or giving it back (taken off too).
  if ((path === "/api/inventory/add" || path === "/api/inventory/remove") && method === "POST") {
    const slowed = await check(c, "that", [["soft", `inventory:${me.id}`, 90, 60]], { me });
    if (slowed) return slowed;
    const id = Number((await bodyJson(c.request)).assetId);
    const now = await avatarOf(env, me.id);
    if (path.endsWith("add")) {
      if (!(await listCatalog(c)).some((i) => i.id === id)) return json(404, { error: "The site does not have that item." });
      return json(200, { avatar: await saveAvatar(env, me.id, now, { add: [id] }) });
    }
    return json(200, { avatar: await saveAvatar(env, me.id, now, { remove: [id] }) });
  }
  // Saved, named outfits (see changeLooks).
  if (path === "/api/avatar/outfits" && method === "GET") return json(200, { outfits: await listLooks(env, me.id) });
  if (/^\/api\/avatar\/outfits\/(save|rename|delete)$/.test(path) && method === "POST") {
    const slowed = await check(c, "that", [["soft", `looks:${me.id}`, 60, 60]], { me });
    if (slowed) return slowed;
    const result = await changeLooks(env, me.id, path.split("/").pop(), await bodyJson(c.request));
    return result.error ? json(result.status, { error: result.error }) : json(200, { outfits: result.looks });
  }
  if (path === "/api/avatar/thumbnails" && method === "POST") {
    const slowed = await check(c, "that", [["soft", `thumbs:${me.id}`, 30, 60]], { me });
    if (slowed) return slowed;
    const ok = await savePlayerThumbs(env, me.id, await bodyJson(c.request, 2 * 1024 * 1024));
    return ok ? json(200, { ok: true }) : json(400, { error: "Expected two PNG images." });
  }
  // Staff redraw another player's picture (their browser draws it when they open the avatar page; this is for when the picture is stale).
  const redraw = /^\/api\/avatar\/thumbnails\/(\d+)$/.exec(path);
  if (redraw && method === "POST") {
    if (!accounts.isStaff(me)) return json(403, { error: "Staff only." });
    const slowed = await check(c, "that", [["soft", `thumbs-admin:${me.id}`, 30, 60]], { me });
    if (slowed) return slowed;
    const target = await accounts.userById(env, Number(redraw[1]));
    if (!target) return json(404, { error: "No such account." });
    const ok = await savePlayerThumbs(env, target.id, await bodyJson(c.request, 2 * 1024 * 1024));
    return ok ? json(200, { ok: true, thumbs: (await accounts.userById(env, target.id)).thumbs }) : json(400, { error: "Expected two PNG images." });
  }
  if (path === "/api/avatar/scene") {
    const slowed = await check(c, "loading your avatar", [["soft", `scene:${me.id}`, 240, 60]], { me });
    if (slowed) return slowed;
    let avatar = await avatarOf(env, me.id);
    if (method === "POST") avatar = await cleanOutfit(env, await bodyJson(c.request));
    try { return json(200, await scene(env, avatar)); } catch (error) { return json(500, { error: error.message }); }
  }
  if (path === "/api/avatar/copy-roblox" && method === "POST") {
    // Copying a character downloads all of its items from Roblox: a few an hour.
    const slowed = await check(c, "copying characters", [["soft", `copy:${me.id}`, 2, 60], ["strict", `copy:${me.id}`, 6, 3600], ["strict", `copy-ip:${ipOf(c)}`, 12, 3600]], { me });
    if (slowed) return slowed;
    try {
      const who = await robloxIdFor((await bodyJson(c.request)).userId);
      if (who.error) return json(400, { error: who.error });
      if (!Number.isSafeInteger(who.id) || who.id <= 0) return json(400, { error: "Type a Roblox username or user id." });
      return await copyRoblox(c, me, who.id);
    } catch (error) { return json(502, { error: `Could not reach Roblox: ${error.message}` }); }
  }
  if (path === "/api/avatar") {
    if (method === "POST") {
      const slowed = await check(c, "saving", [["soft", `save:${me.id}`, 120, 60]], { me });
      if (slowed) return slowed;
    }
    if (method === "POST") return json(200, { avatar: await saveAvatar(env, me.id, await bodyJson(c.request)) });
    const { saved, ...avatar } = await avatarOf(env, me.id);
    return json(200, { avatar });
  }
  return null;
}
