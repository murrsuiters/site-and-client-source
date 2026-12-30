// What the host's PC sends the public site (server/tools/host-online.mjs; also
// runnable alone: node website/tools/site-sync.mjs [migrate|assets]).
//
//   hostInfo()        the games this PC runs and its default avatar (guests
//                     wear it), sent with each registration
//   migratePortal()   once: this PC's portal data (data/: accounts, outfits,
//                     friends, catalog names, item and player pictures) into
//                     the site's D1/R2. Accounts keep their ids and passwords;
//                     the site keeps anything it already has
//   syncAssets()      the asset store (assets/: what places and outfits use)
//                     into R2, only the blobs the site doesn't have yet
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { get as httpsGet } from "node:https";
import { get as httpGet } from "node:http";
import { listGames } from "../../server/gameserver/portal.mjs";
import { defaultOutfit } from "../../server/gameserver/avatar.mjs";
import { setAdultPlaces } from "../../server/gameserver/adult-places.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = join(ROOT, "server", "data");
const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };

/**
 * A download from the site. Each try opens a new connection (no reuse of
 * an earlier one: on one host's network a reused connection stopped
 * delivering after the first downloads), gives up when nothing arrives for
 * 30 seconds or the whole download takes longer than `seconds`, and tries
 * again, up to `tries` times. Returns the bytes, or null.
 */
export async function download(url, { headers = {}, seconds = 60, tries = 4, log = null } = {}) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    const result = await new Promise((resolve) => {
      const target = new URL(url);
      const get = target.protocol === "http:" ? httpGet : httpsGet;
      const chunks = [];
      let received = 0, settled = false;
      const finish = (value) => { if (!settled) { settled = true; clearTimeout(overall); resolve(value); } };
      const request = get(target, { agent: false, headers: { ...headers, Connection: "close", "User-Agent": "reggies-client-host" } }, (response) => {
        if (response.statusCode !== 200) { response.resume(); return finish({ status: response.statusCode }); }
        response.on("data", (chunk) => { chunks.push(chunk); received += chunk.length; });
        response.on("end", () => {
          const expected = Number(response.headers["content-length"]);
          finish(expected && received !== expected ? { error: `${received} of ${expected} bytes` } : { bytes: Buffer.concat(chunks) });
        });
        response.on("error", (error) => finish({ error: error.message }));
      });
      // Nothing for 30 seconds: this connection is stuck.
      request.setTimeout(30_000, () => { request.destroy(new Error(`nothing arrived for 30 s (${(received / 1e6).toFixed(1)} MB in)`)); });
      const overall = setTimeout(() => request.destroy(new Error(`took over ${seconds} s`)), seconds * 1000);
      request.on("error", (error) => finish({ error: error.message }));
    });
    if (result.bytes) return result.bytes;
    if (result.status === 404 || result.status === 403) return null;
    log?.(`    try ${attempt}: ${result.error ?? `HTTP ${result.status}`}${attempt < tries ? ", trying again on a new connection" : ""}`);
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
  return null;
}

/**
 * The site's pack of game server files (website/tools/server-pack.mjs):
 * its parts are downloaded one after another (10 minutes each, three
 * tries) and read. Returns { ids: the wanted ids it has, blob(hash) }, or
 * null when the site has no pack.
 */
async function pullPack(site, key, wanted, log) {
  const { pack } = await call(site, key, "GET", "/__host/pack");
  if (!pack?.parts?.length) return null;
  log(`getting ${pack.files} asset files from the site in ${pack.parts.length} parts (${(pack.bytes / 1e6).toFixed(0)} MB) ...`);
  const parts = [];
  for (const [i, part] of pack.parts.entries()) {
    // With the host key: an 18+ game's files go only to verified adults and to this PC (website/src/age.js).
    const bytes = await download(`${site}/local-asset/${part.hash}`, { headers: { "X-Reggie-Key": key }, seconds: 600, tries: 6, log });
    if (!bytes || bytes.length !== part.size) throw new Error(`part ${i + 1} did not arrive`);
    parts.push(bytes);
    log(`  part ${i + 1} of ${pack.parts.length} received`);
  }
  const all = Buffer.concat(parts);
  if (all.toString("latin1", 0, 4) !== "RPK1") throw new Error("not a pack");
  const length = all.readUInt32LE(4);
  const manifest = JSON.parse(all.toString("utf8", 8, 8 + length));
  const at = new Map();
  let offset = 8 + length;
  for (const blob of manifest.blobs) { at.set(blob.hash, [offset, blob.size]); offset += blob.size; }
  const ids = {};
  for (const [id, e] of Object.entries(manifest.ids)) if (wanted.has(id) && at.has(e.hash)) ids[id] = e;
  return { ids, blob: (hash) => { const [start, size] = at.get(hash); return all.subarray(start, start + size); } };
}

async function call(site, key, method, path, body, type = "application/json") {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(site + path, { signal: AbortSignal.timeout(120_000), method, headers: { "Content-Type": type, "X-Reggie-Key": key }, body: type === "application/json" ? JSON.stringify(body) : body }).catch((error) => ({ ok: false, status: error.message, json: async () => ({}) }));
    if (response.ok) return response.json();
    if (attempt >= 4 || response.status === 403) throw new Error(`${path}: ${response.status} ${JSON.stringify(await response.json().catch(() => ({}))).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

export function hostInfo() {
  const index = readJson(join(ROOT, "server", "assets", "index.json"), { ids: {} });
  const outfit = defaultOutfit();
  return {
    places: listGames(),
    defaultOutfit: outfit && { bodyColor3s: outfit.bodyColor3s, assets: outfit.assets.map((a) => ({ ...a, hash: index.ids[a.id]?.hash })).filter((a) => a.hash) }
  };
}

export async function migratePortal(site, key, log = console.log) {
  const marker = join(DATA, "site-migrated.json");
  if (readJson(marker, {}).site === site) return false;
  const avatars = {};
  for (const file of existsSync(join(DATA, "avatars")) ? readdirSync(join(DATA, "avatars")) : []) {
    if (/^\d+\.json$/.test(file)) avatars[file.replace(".json", "")] = readJson(join(DATA, "avatars", file), null);
  }
  const thumbs = {};
  const pictures = [];
  for (const file of existsSync(join(DATA, "headshots")) ? readdirSync(join(DATA, "headshots")) : []) {
    const m = /^(\d+)-(headshot|avatar)\.png$/.exec(file);
    if (m) { pictures.push(["headshots", file]); thumbs[m[1]] = Date.now().toString(36); }
  }
  for (const file of existsSync(join(DATA, "thumbs")) ? readdirSync(join(DATA, "thumbs")) : []) if (/^\d+\.png$/.test(file)) pictures.push(["thumbs", file]);
  const result = await call(site, key, "POST", "/__host/import", {
    accounts: readJson(join(DATA, "accounts.json"), { users: {} }), avatars, friends: readJson(join(DATA, "friends.json"), null),
    catalog: readJson(join(DATA, "catalog.json"), { items: {} }), thumbs
  });
  for (const [dir, file] of pictures) await call(site, key, "PUT", `/__host/file/${dir}/${file}`, readFileSync(join(DATA, dir, file)), "image/png");
  writeFileSync(marker, JSON.stringify({ site, at: new Date().toISOString() }));
  log(`moved this PC's portal data to the site (${result.rows} rows, ${pictures.length} pictures)`);
  return true;
}

export async function syncAssets(site, key, log = console.log) {
  const index = readJson(join(ROOT, "server", "assets", "index.json"), null);
  if (!index) return 0;
  const { missing } = await call(site, key, "POST", "/__host/assets", { ids: index.ids ?? {}, hashes: index.hashes ?? {}, reps: index.reps ?? {} });
  const todo = missing.filter((hash) => existsSync(join(ROOT, "server", "assets", "blobs", hash)));
  if (!todo.length) return 0;
  log(`sending ${todo.length} asset files to the site ...`);
  let done = 0;
  // SYNC_PARALLEL uploads at a time (8; a big place has tens of thousands of files).
  await Promise.all(Array.from({ length: Number(process.env.SYNC_PARALLEL) || 8 }, async () => {
    while (todo.length) {
      const hash = todo.shift();
      await call(site, key, "PUT", `/__host/blob/${hash}`, readFileSync(join(ROOT, "server", "assets", "blobs", hash)), "application/octet-stream");
      if (++done % 100 === 0) log(`  ${done} sent`);
    }
  }));
  log(`asset files sent: ${done}`);
  return done;
}

/**
 * Games that got another id on the site (website/src/admin.js
 * renamePlace: GOATED(ECH) 9000020 -> 1): this PC's copy follows before the
 * places are pulled (places/places.json and site-places.json, so the file
 * isn't downloaded again) and so do the game's saves
 * (data/datastores/<old id>-<file>.json -> <new id>-<file>.json). Returns
 * how many games moved.
 */
export async function renamePlaces(site, key, log = console.log) {
  let renamed;
  try { renamed = await call(site, key, "GET", "/__host/renamed-places"); } catch { return 0; }
  const map = renamed?.map ?? {};
  if (!Object.keys(map).length) return 0;
  const dir = join(ROOT, "server", "places");
  let moved = 0;
  for (const name of ["places.json", "site-places.json"]) {
    const file = join(dir, name);
    const registry = readJson(file, null);
    if (!registry) continue;
    let changed = false;
    for (const [from, to] of Object.entries(map)) {
      if (registry[from] === undefined) continue;
      if (registry[to] === undefined) registry[to] = registry[from];
      delete registry[from];
      changed = true;
    }
    if (changed) { writeFileSync(file + ".tmp", JSON.stringify(registry, null, 1)); renameSync(file + ".tmp", file); }
  }
  const saves = join(DATA, "datastores");
  for (const file of existsSync(saves) ? readdirSync(saves) : []) {
    const m = /^(\d+)-(.+\.json)$/.exec(file);
    const to = m && map[m[1]];
    if (!to) continue;
    const target = join(saves, `${to}-${m[2]}`);
    if (existsSync(target)) { log(`game saves: ${file} stays (there is a ${to}-${m[2]} already)`); continue; }
    renameSync(join(saves, file), target);
    log(`game saves: ${file} -> ${to}-${m[2]} (the game's id changed on the site)`);
    moved++;
  }
  return moved;
}

/**
 * The site's accounts got new ids (1, 2, 3, ...: website/src/accounts.js
 * renumberAccounts): this PC's game saves (data/datastores/*.json) follow.
 * A store name or key whose number is an old account id gets the new one
 * ("Player_100002" -> "Player_2", a key "100002" -> "2"); of two values that
 * meet, the newer stays. Once per renumbering (data/datastores/renumbered.json).
 * Returns how many names changed.
 */
export async function renumberSaves(site, key, log = console.log) {
  let renumbered;
  try { renumbered = await call(site, key, "GET", "/__host/renumbered"); } catch { return 0; }
  const map = renumbered?.map ?? {};
  if (!Object.keys(map).length) return 0;
  const dir = join(DATA, "datastores");
  const marker = join(dir, "renumbered.json");
  if (readJson(marker, {}).at === renumbered.at) return 0;
  const rename = (text) => String(text).replace(/\d+/g, (digits) => (map[digits] !== undefined ? String(map[digits]) : digits));
  let changed = 0;
  for (const file of existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "renumbered.json") : []) {
    const path = join(dir, file);
    const data = readJson(path, null);
    if (!data || typeof data !== "object") continue;
    // { version: 2, stores: { id: { key: { t, v } | { t, d } } } }, or from before: { id: { key: value } }.
    const stores = data.version === 2 ? data.stores ?? {} : data;
    const out = {};
    let here = 0;
    for (const [id, entries] of Object.entries(stores)) {
      const newId = rename(id);
      if (newId !== id) here++;
      const target = (out[newId] ??= {});
      for (const [k, value] of Object.entries(entries ?? {})) {
        const newKey = rename(k);
        if (newKey !== k) here++;
        const old = target[newKey];
        if (old === undefined || (data.version === 2 && Number(value?.t ?? 0) > Number(old?.t ?? 0))) target[newKey] = value;
      }
    }
    if (!here) continue;
    writeFileSync(path + ".before-renumber", JSON.stringify(data));
    writeFileSync(path + ".tmp", JSON.stringify(data.version === 2 ? { ...data, stores: out } : out));
    renameSync(path + ".tmp", path);
    changed += here;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(marker, JSON.stringify({ at: renumbered.at, map }));
  if (changed) log(`game saves: ${changed} names moved to the site's new account ids (copies before the change: data/datastores/*.before-renumber)`);
  return changed;
}

/**
 * Sends these asset ids' rows and files to the site: items a game server
 * downloaded from Roblox while it ran (server/gameserver/roblox-fetch.mjs: a
 * script's InsertService:LoadAsset, a Roblox user's avatar), so players'
 * browsers, which load assets from the site, get them too. Returns how many
 * files were sent.
 */
export async function pushAssets(site, key, ids, log = () => {}) {
  const index = readJson(join(ROOT, "server", "assets", "index.json"), { ids: {} });
  const rows = {};
  for (const id of ids.map(String)) if (index.ids?.[id]) rows[id] = index.ids[id];
  if (!Object.keys(rows).length) return 0;
  const { missing } = await call(site, key, "POST", "/__host/assets", { ids: rows });
  let sent = 0;
  for (const hash of missing) {
    const file = join(ROOT, "server", "assets", "blobs", hash);
    if (!existsSync(file)) continue;
    await call(site, key, "PUT", `/__host/blob/${hash}`, readFileSync(file), "application/octet-stream");
    sent++;
  }
  if (sent) log(`sent ${sent} new asset file(s) to the site`);
  return sent;
}

/**
 * Brings the assets this PC's game servers read (union geometry, models,
 * clothing, accessories) from the site into assets/, for the ones it
 * doesn't have. Returns how many were added.
 */
export async function pullAssets(site, key, log = console.log) {
  let listed;
  try { listed = await call(site, key, "GET", "/__host/index"); } catch (error) { log(`could not list the site's assets: ${error.message}`); return 0; }
  const indexFile = join(ROOT, "server", "assets", "index.json");
  const index = readJson(indexFile, { ids: {}, failed: {} });
  index.ids ??= {};
  const todo = Object.entries(listed.ids ?? {}).filter(([id, e]) => /^[0-9a-f]{16,64}$/i.test(e?.hash ?? "") &&
    !(index.ids[id]?.hash === e.hash && existsSync(join(ROOT, "server", "assets", "blobs", e.hash))));
  if (!todo.length) return 0;
  mkdirSync(join(ROOT, "server", "assets", "blobs"), { recursive: true });
  let done = 0, failed = 0;
  // What has arrived is written down as it goes: a run that is closed
  // halfway continues next time instead of starting again.
  const saveIndex = () => {
    writeFileSync(indexFile + ".tmp", JSON.stringify(index, null, 1));
    renameSync(indexFile + ".tmp", indexFile);
  };
  // Most of them come in a few big parts (website/tools/server-pack.mjs):
  // 1,400 quick requests in a row stopped getting answers on one home network.
  if (todo.length > 50) {
    const fromPack = await pullPack(site, key, new Set(todo.map(([id]) => id)), log).catch((error) => { log(`  the pack could not be used (${error.message}); getting the files one by one`); return null; });
    if (fromPack) {
      for (const [id, e] of Object.entries(fromPack.ids)) {
        const file = join(ROOT, "server", "assets", "blobs", e.hash);
        if (!existsSync(file)) writeFileSync(file, fromPack.blob(e.hash));
        index.ids[id] = { hash: e.hash, assetTypeId: Number(e.assetTypeId) || 0, size: Number(e.size) || 0 };
        done++;
      }
      saveIndex();
      log(`  ${done} files from the pack`);
      for (let i = todo.length - 1; i >= 0; i--) if (fromPack.ids[todo[i][0]]) todo.splice(i, 1);
    }
  }
  const total = todo.length;
  if (total) log(`getting ${total} asset files from the site one by one ...`);
  let received = 0;
  // Progress every 10 seconds, so a slow download is seen not to be stuck.
  const ticker = setInterval(() => log(`  ${received} of ${total} received${failed ? `, ${failed} could not be downloaded` : ""} ...`), 10_000);
  try {
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (todo.length) {
        const [id, e] = todo.shift();
        // Each file has a minute (more for big ones) and three tries.
        const bytes = await download(`${site}/local-asset/${e.hash}`, { headers: { "X-Reggie-Key": key }, seconds: 60 + Math.round((Number(e.size) || 0) / 1e6) * 5 });
        if (!bytes) { failed++; continue; }
        writeFileSync(join(ROOT, "server", "assets", "blobs", e.hash), bytes);
        index.ids[id] = { hash: e.hash, assetTypeId: Number(e.assetTypeId) || 0, size: Number(e.size) || 0 };
        done++;
        if (++received % 100 === 0) saveIndex();
      }
    }));
  } finally {
    clearInterval(ticker);
    saveIndex();
  }
  log(`asset files received: ${done}${failed ? ` (${failed} could not be downloaded; they are tried again next time)` : ""}`);
  return done;
}

/**
 * Places uploaded on the site (admin panel, 5.17) into places/: new and
 * changed files are downloaded, places/places.json gets their ids, and
 * places/site-places.json their names, genres and player limits. Returns
 * how many files were downloaded.
 */
export async function pullPlaces(site, key, log = console.log) {
  let listed;
  try {
    const answer = await call(site, key, "GET", "/__host/places");
    listed = answer.places ?? [];
    // The site's 18+ games (server/gameserver/adult-places.mjs); an older site doesn't say, and the file stays.
    if (Array.isArray(answer.adult)) setAdultPlaces(answer.adult);
  } catch (error) { log(`could not list the site's places: ${error.message}`); return 0; }
  const dir = join(ROOT, "server", "places");
  mkdirSync(dir, { recursive: true });
  const registry = readJson(join(dir, "places.json"), {});
  const known = readJson(join(dir, "site-places.json"), {});
  const next = {};
  let downloaded = 0;
  for (const place of listed) {
    const file = String(place.file ?? `${place.placeId}.rbxl`).replace(/[\\/:*?"<>|]+/g, "_");
    next[place.placeId] = { name: place.name, genre: place.genre, maxPlayers: place.maxPlayers, listed: place.listed !== false, updated: place.updated, file,
      ...(place.nameTags ? { nameTags: true } : {}) };
    if (known[place.placeId]?.updated === place.updated && existsSync(join(dir, file))) { registry[place.placeId] = file; continue; }
    log(`getting the place "${place.name}" from the site (${(place.size / 1e6).toFixed(1)} MB) ...`);
    // A big file: 10 minutes per try.
    const bytes = await download(`${site}/__host/place/${place.placeId}`, { headers: { "X-Reggie-Key": key }, seconds: 900, tries: 6, log });
    if (!bytes) { log("  could not get it; it is tried again next time"); delete next[place.placeId]; continue; }
    // Written beside and renamed: a game server starting right now never reads a half-written place.
    writeFileSync(join(dir, `${file}.part`), bytes);
    renameSync(join(dir, `${file}.part`), join(dir, file));
    registry[place.placeId] = file;
    downloaded++;
  }
  writeFileSync(join(dir, "places.json"), JSON.stringify(registry, null, 1));
  writeFileSync(join(dir, "site-places.json"), JSON.stringify(next, null, 1));
  return downloaded;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const site = (process.env.PUBLIC_ORIGIN || readJson(join(ROOT, "website", "site.json"), {}).url || "").replace(/\/+$/, "");
  const key = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "server", "cloudflare-host-key.txt"), "utf8").trim();
  const what = process.argv[2] ?? "all";
  if (what === "migrate" || what === "all") { if (process.env.FORCE === "1") writeFileSync(join(DATA, "site-migrated.json"), "{}"); await migratePortal(site, key); }
  if (what === "assets" || what === "all") await syncAssets(site, key);
  if (what === "pull" || what === "all") { await pullPlaces(site, key); await pullAssets(site, key); }
}
