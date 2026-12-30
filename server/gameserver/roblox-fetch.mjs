// What game servers ask Roblox for while they run: catalog items a script
// loads (InsertService:LoadAsset, Humanoid:ApplyDescription) and real Roblox
// users (Players:GetUserIdFromNameAsync, GetHumanoidDescriptionFromUserId).
// It runs in the main process (server.mjs); a game server's process asks it
// with a "fetch" message and gets "fetched" back (server-pool.mjs):
//
//   { kind: "asset", key: "<asset id>" }      -> true: the item and what it uses
//                                                (a shirt's image, a hat's mesh
//                                                and texture) are in assets/
//   { kind: "user-id", key: "<username>" }    -> { id, name }
//   { kind: "user-name", key: "<user id>" }   -> { id, name }
//   { kind: "avatar", key: "<user id>" }      -> avatar.roblox.com's answer
//   or { error: "<why>" }
//
// Downloads work as tools/assets/extract.mjs's: assetdelivery.roblox.com
// (public catalog items need no login; with the alt's cookie, items that
// need one), then Roblox's CDN, into assets/blobs and assets/index.json.
// pushAssets (Host Online) then sends the new files to the site, where
// players' browsers load assets from. The cookie is sent only to
// assetdelivery.roblox.com and never printed.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { parse } from "./rbx-binary.mjs";

const ID_PATTERNS = [/rbxassetid:\/\/(\d{3,})/gi, /(?:[?&]|&amp;)id=(\d{3,})/gi, /rbxthumb:\/\/type=Asset&id=(\d{3,})/gi];
const ASSET_PROPERTY = /^(MeshId|TextureI[dD]|BaseTextureId|OverlayTextureId|SoundId|AnimationId|Image|Texture|Graphic|ShirtTemplate|PantsTemplate)$/;

/** Asset ids a model's instances refer to (meshes, textures, clothing templates, ...). */
export function idsInModel(bytes) {
  const out = new Set();
  const add = (text) => { if (typeof text === "string" && text.length < 100_000) for (const p of ID_PATTERNS) for (const m of text.matchAll(p)) out.add(m[1]); };
  // Every instance of the model, not only the top ones: an accessory is Accessory > Handle > SpecialMesh, and its mesh and
  // texture are on the SpecialMesh (only the top instance was read before, so a hat's mesh and image never came, and the
  // player wore an invisible hat).
  const stack = [...parse(bytes).result];
  const seen = new Set();
  while (stack.length) {
    const e = stack.pop();
    if (!e || seen.has(e)) continue;
    seen.add(e);
    for (const [key, property] of Object.entries(e.Properties ?? {})) {
      const value = property?.value;
      if (typeof value === "string") {
        add(value);
        if (ASSET_PROPERTY.test(key) && /^\d{3,}$/.test(value.trim())) out.add(value.trim());
      } else if (value && typeof value === "object" && typeof value.uri === "string") add(value.uri);
    }
    for (const child of e.Children ?? []) stack.push(child);
  }
  return [...out];
}

/** Roblox's asset type of gears. They are off: none is downloaded (the game servers refuse one already stored: InsertService:LoadAsset). */
const GEAR = 19;
const isModel = (bytes) => /^<roblox[ !]/.test(bytes.subarray(0, 8).toString("latin1"));

/**
 * root: the project folder (assets/ is in it). cookie(): the alt's
 * .ROBLOSECURITY value or "" (async). pushAssets(ids): send new asset
 * files where browsers load them (Host Online), or null. now(): ms.
 */
export function createRobloxFetcher({ root, cookie = async () => "", pushAssets = null, log = console.log, fetchImpl = fetch, now = Date.now } = {}) {
  const dir = join(root, "assets");
  const indexFile = join(dir, "index.json");
  // Answers kept for a while (a game asks the same thing for each player).
  const cache = new Map(); // "kind:key" -> { at, result }
  const running = new Map(); // "kind:key" -> Promise
  const KEEP = { asset: 10 * 60e3, "user-id": 30 * 60e3, "user-name": 30 * 60e3, avatar: 5 * 60e3 };
  const FAILED_KEEP = 60e3;
  let queue = Promise.resolve(); // downloads one at a time: they write assets/index.json
  let csrf = null;

  const readIndex = () => { try { return JSON.parse(readFileSync(indexFile, "utf8")); } catch { return { ids: {}, failed: {} }; } };
  const stored = (index, id) => {
    const hash = index.ids?.[String(id)]?.hash;
    return Boolean(hash && /^[0-9a-f]{16,64}$/i.test(hash) && existsSync(join(dir, "blobs", hash)));
  };

  async function json(url, options = {}) {
    const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  /** assetdelivery's locations for these ids: [{ assetId, assetTypeId, location } | { assetId, errors }]. */
  async function resolve(ids, login) {
    const body = { assets: ids.map((id, i) => ({ requestId: String(i), asset: { assetId: Number(id) }, version: { stable: {} } })) };
    const headers = { "Content-Type": "application/json", "User-Agent": "Roblox/WinInet" };
    if (login) headers.Cookie = `.ROBLOSECURITY=${login}`;
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (csrf && login) headers["X-CSRF-TOKEN"] = csrf;
      response = await fetchImpl("https://assetdelivery.roblox.com/v3/assets/batch", { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      // Signed-in POSTs need Roblox's CSRF token: the first answer is 403 with it.
      const token = response.headers.get("x-csrf-token");
      if (response.status === 403 && token && token !== csrf) { csrf = token; continue; }
      break;
    }
    if (!response.ok) throw new Error(`assetdelivery HTTP ${response.status}`);
    const answers = ((await response.json()).assets ?? []).map((a, i) => ({ ...a, assetId: Number(ids[Number(a.requestId ?? i)] ?? a.assetId) }));
    // With a cookie, the ones the batch refused one by one (GET, no CSRF).
    if (login) {
      for (let i = 0; i < answers.length; i++) {
        if (answers[i].location && !answers[i].errors?.length) continue;
        const id = answers[i].assetId;
        try {
          const one = await json(`https://assetdelivery.roblox.com/v2/assetId/${id}`, { headers: { Cookie: `.ROBLOSECURITY=${login}`, "User-Agent": "Roblox/WinInet" } });
          const location = one.locations?.find((l) => l.location)?.location;
          if (location) answers[i] = { assetId: Number(id), assetTypeId: one.assetTypeId, location };
        } catch {}
      }
    }
    return answers;
  }

  /** Downloads ids not in the store yet, and (deep levels) what their models refer to. Returns { [id]: error } for those that failed. */
  async function download(ids, deep = 1) {
    const failed = {};
    const added = [];
    let login = null;
    let todo = ids.map(String);
    for (let level = 0; level <= deep && todo.length; level++) {
      const index = readIndex();
      index.ids ??= {}; index.failed ??= {};
      const pending = todo.filter((id) => !stored(index, id));
      const next = new Set();
      // What is already stored can refer to more (an item stored without its image).
      for (const id of todo.filter((id) => stored(index, id))) {
        if (level >= deep) continue;
        try { const bytes = readFileSync(join(dir, "blobs", index.ids[id].hash)); if (isModel(bytes)) for (const x of idsInModel(bytes)) next.add(x); } catch {}
      }
      for (let i = 0; i < pending.length; i += 50) {
        const part = pending.slice(i, i + 50);
        let answers;
        try {
          answers = await resolve(part, null);
          // Refused without a login: ask again with the alt's cookie, if there is one.
          if (answers.some((a) => !a.location)) {
            login ??= (await cookie().catch(() => "")) || "";
            if (login) {
              const again = await resolve(answers.filter((a) => !a.location).map((a) => a.assetId), login);
              const byId = new Map(again.map((a) => [String(a.assetId), a]));
              answers = answers.map((a) => (a.location ? a : byId.get(String(a.assetId)) ?? a));
            }
          }
        } catch (error) {
          for (const id of part) failed[id] = error.message;
          continue;
        }
        await Promise.all(answers.map(async (answer) => {
          const id = String(answer.assetId);
          if (!answer.location) { failed[id] = answer.errors?.[0]?.message ?? answer.errors?.[0]?.code ?? "no location"; return; }
          if (Number(answer.assetTypeId) === GEAR) { failed[id] = "gears are turned off on this site"; return; }
          try {
            const response = await fetchImpl(answer.location, { signal: AbortSignal.timeout(60_000) });
            if (!response.ok) throw new Error(`CDN HTTP ${response.status}`);
            let bytes = Buffer.from(await response.arrayBuffer());
            if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
            const hash = /\/([0-9a-f]{32})(?:\?|$)/i.exec(answer.location)?.[1] ?? createHash("md5").update(bytes).digest("hex");
            mkdirSync(join(dir, "blobs"), { recursive: true });
            writeFileSync(join(dir, "blobs", hash), bytes);
            index.ids[id] = { hash, assetTypeId: answer.assetTypeId ?? 0, size: bytes.length };
            delete index.failed[id];
            added.push(id);
            if (level < deep && isModel(bytes)) { try { for (const x of idsInModel(bytes)) next.add(x); } catch {} }
          } catch (error) { failed[id] = error.message; }
        }));
      }
      if (pending.length) {
        // Another writer (Setup, site sync) may have changed the index meanwhile: add to what is there now.
        const current = readIndex();
        current.ids = { ...(current.ids ?? {}), ...Object.fromEntries(added.filter((id) => index.ids[id]).map((id) => [id, index.ids[id]])) };
        mkdirSync(dir, { recursive: true });
        writeFileSync(indexFile + ".tmp", JSON.stringify(current, null, 1));
        renameSync(indexFile + ".tmp", indexFile);
      }
      todo = [...next];
    }
    if (added.length) {
      log(`[assets] downloaded ${added.length} file(s) from Roblox for ${ids.join(", ")}`);
      if (pushAssets) await pushAssets(added).catch((error) => log(`[assets] could not send them to the site: ${error.message}`));
    }
    return failed;
  }

  async function asset(key) {
    const id = String(key);
    if (!/^\d{1,20}$/.test(id) || !Number(id)) throw new Error("not an asset id");
    const failed = await (queue = queue.then(() => download([id], 1), () => download([id], 1)));
    if (failed[id] && !stored(readIndex(), id)) throw new Error(failed[id]);
    return true;
  }

  async function userId(name) {
    const answer = await json("https://users.roblox.com/v1/usernames/users", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usernames: [String(name)], excludeBannedUsers: false }) });
    const user = answer.data?.[0];
    if (!user?.id) throw new Error("no such Roblox user");
    return { id: user.id, name: user.name };
  }

  async function userName(id) {
    if (!/^\d{1,20}$/.test(String(id))) throw new Error("not a user id");
    const user = await json(`https://users.roblox.com/v1/users/${id}`);
    return { id: user.id, name: user.name };
  }

  async function avatar(id) {
    if (!/^\d{1,20}$/.test(String(id))) throw new Error("not a user id");
    const v1 = await json(`https://avatar.roblox.com/v1/users/${id}/avatar`);
    // v2 has the body colours as Color3 hex values.
    try { const v2 = await json(`https://avatar.roblox.com/v2/avatar/users/${id}/avatar`); if (v2.bodyColor3s) v1.bodyColor3s = v2.bodyColor3s; } catch {}
    return v1;
  }

  const KINDS = { asset, "user-id": userId, "user-name": userName, avatar };

  return {
    /** { value } or { error }. */
    async fetch(kind, key) {
      const work = KINDS[kind];
      if (!work) return { error: `unknown kind ${kind}` };
      const id = `${kind}:${String(key).toLowerCase()}`;
      const hit = cache.get(id);
      if (hit && now() - hit.at < (hit.result.error ? FAILED_KEEP : KEEP[kind])) return hit.result;
      if (running.has(id)) return running.get(id);
      const promise = (async () => {
        let result;
        try { result = { value: await work(key) }; } catch (error) { result = { error: String(error?.message ?? error) }; }
        cache.set(id, { at: now(), result });
        if (cache.size > 2000) for (const k of [...cache.keys()].slice(0, 500)) cache.delete(k);
        return result;
      })().finally(() => running.delete(id));
      running.set(id, promise);
      return promise;
    }
  };
}
