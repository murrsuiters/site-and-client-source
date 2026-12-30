// The asset store on the public site: the index in D1 (as assets/index.json
// on the host's PC), the bytes in R2 under blobs/<hash>. Answers the
// client's asset requests the way server/gameserver/asset-store.mjs does, and
// imports catalog items from Roblox the way server/tools/assets/extract.mjs does.
import { gunzipSync } from "node:zlib";
import { parse } from "../../server/gameserver/rbx-binary.mjs";
import { all, batch, first, getState, run } from "./db.js";
import { bytes, json, text } from "./http.js";

const location = (hash) => `https://assetdelivery.localclient.test/local-asset/${hash}`;
export const blobKey = (hash) => `blobs/${hash}`;

export async function entriesFor(env, ids) {
  const wanted = [...new Set(ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  const out = new Map();
  for (let i = 0; i < wanted.length; i += 90) {
    const part = wanted.slice(i, i + 90);
    for (const row of await all(env, `SELECT id, hash, type FROM assets WHERE id IN (${part.map(() => "?").join(",")})`, ...part)) out.set(row.id, row);
  }
  return out;
}

// ---- 18+ assets (age.js) -------------------------------------------------------------
// Ids and files only 18+ games use (host.js rebuildAdultAssets). Answered only
// to accounts that passed the age check and to the host's PC; to everyone
// else they don't exist. Kept per isolate for a minute.
let adultCache = null;
export async function adultAssets(env) {
  if (adultCache && adultCache.until > Date.now()) return adultCache;
  const ids = new Set((await all(env, "SELECT id FROM assets_adult")).map((r) => Number(r.id)));
  const hashes = new Set((await all(env, "SELECT hash FROM blobs_adult")).map((r) => r.hash));
  adultCache = { ids, hashes, any: ids.size > 0 || hashes.size > 0, until: Date.now() + 60_000 };
  return adultCache;
}
export const forgetAdultAssets = () => { adultCache = null; };

/**
 * POST /v1|v2|v3/assets/batch, as server/gameserver/asset-store.mjs batch().
 * gate: { ids, hashes } of 18+ assets the asker may not have (null: may have all).
 */
export async function assetsBatch(env, body, version, gate = null) {
  const v3 = version === "v3";
  const requests = v3 ? body?.assets ?? [] : Array.isArray(body) ? body : [];
  const ids = requests.map((r) => Number(v3 ? r.asset?.assetId : r.assetId)).filter(Boolean);
  const entries = await entriesFor(env, ids);
  const hashes = requests.map((r) => r.asset?.hash).filter((h) => typeof h === "string" && /^[0-9a-f]{32}$/i.test(h));
  const byHash = new Map();
  for (const h of hashes) {
    const row = await first(env, "SELECT * FROM asset_hashes WHERE hash = ?", h);
    if (row) byHash.set(h, row);
  }
  const reps = new Map();
  if (v3 && ids.length) {
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 90) {
      const part = unique.slice(i, i + 90);
      for (const row of await all(env, `SELECT * FROM asset_reps WHERE id IN (${part.map(() => "?").join(",")})`, ...part)) reps.set(`${row.id} ${row.rep}`, row);
    }
  }
  const answers = requests.map((request) => {
    // The CoreGui's DataModel patch (a RuntimePropertySet by content hash):
    // refused, so the client keeps the patch it ships with (as asset-store.mjs).
    if (v3 && request.asset?.hash && (request.assetType === "RuntimePropertySet" || byHash.get(request.asset.hash)?.type === 84)) {
      return { requestId: request.requestId, assetId: 0, assetTypeId: 0, errors: [{ code: "ASSET_VERSION_NOT_FOUND", message: "Request asset was not found", details: { reason: "ASSET_NOT_FOUND", additionalProperties: {} } }] };
    }
    let h = v3 && request.asset?.hash ? byHash.get(request.asset.hash) : null;
    if (h && gate?.hashes.has(h.blob)) h = null;
    if (h) return { requestId: request.requestId, assetId: 0, assetTypeId: h.type ?? 0, location: location(h.blob), ...(h.specifier ? { contentRepresentationSpecifier: JSON.parse(h.specifier) } : {}) };
    const assetId = Number(v3 ? request.asset?.assetId : request.assetId);
    const entry = gate?.ids.has(assetId) ? null : entries.get(assetId);
    if (!entry) {
      return v3
        ? { requestId: request.requestId, assetId, assetTypeId: 0, errors: [{ code: "ASSET_VERSION_NOT_FOUND", message: "Request asset was not found", details: { reason: "ASSET_NOT_FOUND", additionalProperties: {} } }] }
        : { requestId: request.requestId, errors: [{ code: 404, message: "Request asset was not found" }] };
    }
    if (v3) {
      for (const want of request.representation?.priorityList ?? []) {
        const rep = reps.get(`${assetId} ${want.format}/${want.majorVersion ?? ""}/${want.fidelity ?? ""}`);
        if (rep) return { requestId: request.requestId, assetId, assetTypeId: entry.type ?? 0, versionNumber: 1, location: location(rep.blob), contentRepresentationSpecifier: rep.specifier ? JSON.parse(rep.specifier) : undefined };
      }
    }
    return v3
      ? { requestId: request.requestId, assetId, assetTypeId: entry.type ?? 0, versionNumber: 1, location: location(entry.hash) }
      : { requestId: request.requestId, location: location(entry.hash), isArchived: false, assetTypeId: entry.type ?? 0, isRecordable: true };
  });
  return v3 ? { assets: answers } : answers;
}

/**
 * The bytes of a blob: by its hash, or by an original hash (asset_hashes).
 * gate: as assetsBatch's; an 18+ file is answered to those who may have it
 * only, and kept by their browser alone.
 */
export async function blobResponse(env, hash, gate = null, adult = null) {
  if (!/^[0-9a-f]{16,64}$/i.test(hash)) return text(404, "asset not local");
  const mapped = await first(env, "SELECT blob FROM asset_hashes WHERE hash = ?", hash);
  const blob = mapped?.blob ?? hash;
  if (gate?.hashes.has(blob)) return text(404, "asset not local");
  const object = await env.FILES.get(blobKey(blob));
  if (!object) return text(404, "asset not local");
  // Addressed by content hash: the bytes never change, so browsers keep them
  // for good (fewer Worker requests when players come back).
  const isAdult = (adult ?? (await adultAssets(env))).hashes.has(blob);
  return bytes(object.body, "application/octet-stream", { "Cache-Control": `${isAdult ? "private" : "public"}, max-age=31536000, immutable`, "Content-Length": String(object.size) });
}
export async function blobById(env, id, gate = null, adult = null) {
  if (gate?.ids.has(Number(id))) return text(404, "asset not local");
  const row = await first(env, "SELECT hash FROM assets WHERE id = ?", Number(id));
  return row ? blobResponse(env, row.hash, gate, adult) : text(404, "asset not local");
}
export async function blobBytes(env, hash) {
  const object = await env.FILES.get(blobKey(hash));
  return object ? new Uint8Array(await object.arrayBuffer()) : null;
}

// ---- importing from Roblox (server/tools/assets/extract.mjs) ------------------------------
const ID_PATTERNS = [/rbxassetid:\/\/(\d{3,})/gi, /(?:[?&]|&amp;)id=(\d{3,})/gi, /rbxthumb:\/\/type=Asset&id=(\d{3,})/gi];
// Asset types that are models (items that refer to meshes and images): clothing,
// faces, heads, body parts and accessories.
export const MODEL_TYPES = new Set([2, 8, 11, 12, 17, 18, 27, 28, 29, 30, 31, 41, 42, 43, 44, 45, 46, 47, 64, 65, 66, 67, 68, 69, 70, 71, 72, 76, 77, 79]);
const ASSET_KEYS = /^(MeshId|TextureI[dD]|BaseTextureId|OverlayTextureId|SoundId|AnimationId|Image|Texture|Graphic|ShirtTemplate|PantsTemplate|Face|Head|Torso|LeftArm|RightArm|LeftLeg|RightLeg)$/;
/** Asset ids inside a model's instances. */
export function idsInModel(roots) {
  const out = new Set();
  const seen = new Set();
  const add = (text) => { if (typeof text === "string" && text.length < 100000) for (const p of ID_PATTERNS) for (const m of text.matchAll(p)) out.add(m[1]); };
  const walk = (e) => {
    if (!e || seen.has(e)) return;
    seen.add(e);
    for (const [key, property] of Object.entries(e.Properties ?? {})) {
      const value = property?.value;
      if (typeof value === "string") { add(value); if (ASSET_KEYS.test(key) && /^\d{3,}$/.test(value.trim())) out.add(value.trim()); }
      else if (value && typeof value === "object" && typeof value.uri === "string") add(value.uri);
    }
    for (const child of e.Children ?? []) walk(child);
  };
  roots.forEach(walk);
  return [...out];
}
/** The template image id of clothing or a face, from its model (portal.mjs templateOf). */
export function templateIn(roots) {
  for (const e of roots) {
    const stack = [e];
    while (stack.length) {
      const x = stack.pop();
      const v = x.Properties?.ShirtTemplate?.value ?? x.Properties?.PantsTemplate?.value ?? x.Properties?.Graphic?.value ?? x.Properties?.Texture?.value;
      const m = /(\d{3,})/.exec(String(typeof v === "object" && v ? v.uri ?? "" : v ?? ""));
      if (m) return m[1];
      stack.push(...(x.Children ?? []));
    }
  }
  return null;
}
/**
 * An XML model (classic clothing, faces and older items are XML): the asset
 * ids it refers to, and its clothing or face image. Binary models are read by
 * parseModel instead.
 */
export function xmlModel(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "<roblox " || bytes.length > 4 * 1024 * 1024) return null;
  const text = new TextDecoder().decode(bytes);
  const ids = new Set();
  for (const p of ID_PATTERNS) for (const m of text.matchAll(p)) ids.add(m[1]);
  const template = /<Content name="(?:ShirtTemplate|PantsTemplate|Graphic|Texture)">\s*<url>[^<]*?(\d{3,})/i.exec(text)?.[1] ?? null;
  return { ids: [...ids], template };
}
export function parseModel(data) {
  const buffer = Buffer.from(data);
  if (buffer.subarray(0, 8).toString("latin1") !== "<roblox!") return null; // XML models are not read here
  return parse(buffer).result.filter((e) => !e.Parent);
}

async function resolveIds(env, ids) {
  const headers = { "Content-Type": "application/json", "User-Agent": "Roblox/WinInet" };
  // The alt's cookie set in the admin panel (admin.js), for assets that need a login.
  const cookie = (await getState(env, "roblox-cookie", null)).value?.value || env.ROBLOX_COOKIE;
  if (cookie) headers.Cookie = `.ROBLOSECURITY=${cookie}`;
  const body = { assets: ids.map((id, i) => ({ requestId: String(i), asset: { assetId: Number(id) }, version: { stable: {} } })) };
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    response = await fetch("https://assetdelivery.roblox.com/v3/assets/batch", { method: "POST", headers, body: JSON.stringify(body) });
    const token = response.headers.get("x-csrf-token");
    if (response.status === 403 && token && headers["X-CSRF-TOKEN"] !== token) { headers["X-CSRF-TOKEN"] = token; continue; }
    break;
  }
  if (!response.ok) throw new Error(`Roblox asset service: HTTP ${response.status}`);
  return (await response.json()).assets ?? [];
}

const MAX_ASSET_BYTES = 40 * 1024 * 1024;
async function store(env, answer) {
  const id = Number(answer.assetId);
  if (answer.errors?.length || !answer.location) {
    await run(env, "INSERT OR REPLACE INTO asset_failed (id, reason) VALUES (?, ?)", id, String(answer.errors?.[0]?.code ?? "no location"));
    return null;
  }
  const response = await fetch(answer.location);
  if (!response.ok) { await run(env, "INSERT OR REPLACE INTO asset_failed (id, reason) VALUES (?, ?)", id, `CDN HTTP ${response.status}`); return null; }
  // Nothing huge is stored: an import is an item's mesh and pictures, not a place.
  if (Number(response.headers.get("content-length")) > MAX_ASSET_BYTES) { await run(env, "INSERT OR REPLACE INTO asset_failed (id, reason) VALUES (?, ?)", id, "too large"); return null; }
  let data = new Uint8Array(await response.arrayBuffer());
  if (data.length > MAX_ASSET_BYTES) { await run(env, "INSERT OR REPLACE INTO asset_failed (id, reason) VALUES (?, ?)", id, "too large"); return null; }
  if (data[0] === 0x1f && data[1] === 0x8b) data = new Uint8Array(gunzipSync(data, { maxOutputLength: MAX_ASSET_BYTES })); // (a compressed bomb stops here)
  let hash = /\/([0-9a-f]{32})(?:\?|$)/i.exec(answer.location)?.[1]?.toLowerCase();
  if (!hash) hash = [...new Uint8Array(await crypto.subtle.digest("MD5", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.FILES.put(blobKey(hash), data);
  await batch(env, [
    env.DB.prepare("INSERT OR REPLACE INTO blobs (hash, size) VALUES (?, ?)").bind(hash, data.length),
    env.DB.prepare("INSERT OR REPLACE INTO assets (id, hash, type, size) VALUES (?, ?, ?, ?)").bind(id, hash, Number(answer.assetTypeId ?? 0), data.length),
    env.DB.prepare("DELETE FROM asset_failed WHERE id = ?").bind(id),
    env.DB.prepare("DELETE FROM assets_removed WHERE id = ?").bind(id)
  ]);
  return { id, hash, type: Number(answer.assetTypeId ?? 0), data };
}

/**
 * Imports asset ids (and the ids inside models, `deep` levels) into R2/D1.
 * Returns { stored: Map(id -> { hash, type, roots }), failed: Map(id -> reason) }.
 */
export async function importAssets(env, ids, { deep = 2 } = {}) {
  const stored = new Map(), failed = new Map();
  let level = [...new Set(ids.map(String))];
  for (let depth = 0; level.length && depth <= deep; depth++) {
    const known = await entriesFor(env, level);
    const todo = level.filter((id) => !known.has(Number(id)));
    const next = new Set();
    for (const id of level.filter((id) => known.has(Number(id)))) {
      // An item imported before: what it needs (a shirt's image, a mesh) may
      // have failed then (no login cookie yet) or never been fetched, so it is
      // looked at again; ids already stored cost nothing more.
      const entry = known.get(Number(id));
      let roots = null, xml = null;
      if (depth < deep && MODEL_TYPES.has(Number(entry.type))) {
        try {
          const mapped = await first(env, "SELECT blob FROM asset_hashes WHERE hash = ?", entry.hash);
          const data = await blobBytes(env, mapped?.blob ?? entry.hash);
          if (data) { xml = xmlModel(data); if (!xml) roots = parseModel(data); }
        } catch {}
        for (const dep of roots ? idsInModel(roots) : xml?.ids ?? []) next.add(dep);
      }
      stored.set(Number(id), { ...entry, roots, template: xml?.template ?? null });
    }
    for (let i = 0; i < todo.length; i += 20) {
      const answers = await resolveIds(env, todo.slice(i, i + 20));
      for (const answer of answers) {
        const saved = await store(env, answer).catch((error) => { failed.set(Number(answer.assetId), error.message); return null; });
        if (!saved) { failed.set(Number(answer.assetId), String(answer.errors?.[0]?.code ?? failed.get(Number(answer.assetId)) ?? "no location")); continue; }
        let roots = null, xml = null;
        try { xml = xmlModel(saved.data); if (!xml) roots = parseModel(saved.data); } catch {}
        stored.set(saved.id, { id: saved.id, hash: saved.hash, type: saved.type, roots, template: xml?.template ?? null });
        if (depth < deep) for (const dep of roots ? idsInModel(roots) : xml?.ids ?? []) next.add(dep);
      }
    }
    level = [...next].filter((id) => !stored.has(Number(id)));
  }
  return { stored, failed };
}

// Asset types whose files are models (they refer to other assets): those
// above, Model, Decal, SolidModel (union geometry) and MeshPart.
const MEASURE_MODELS = new Set([...MODEL_TYPES, 10, 13, 39, 40]);
/**
 * Sizes of asset ids as Roblox serves them, and the ids models refer to
 * (POST /__host/measure, to see what a place would add): nothing is stored.
 * Up to 200 ids per call. stored: the file is on the site already.
 */
export async function measureAssets(env, ids) {
  const results = [], failed = {};
  const list = [...new Set(ids.map(String).filter((id) => /^\d{3,}$/.test(id)))].slice(0, 200);
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20);
    let answers;
    try { answers = await resolveIds(env, part); } catch (error) { for (const id of part) failed[id] = error.message; continue; }
    await Promise.all(answers.map(async (a) => {
      const id = Number(a.assetId), type = Number(a.assetTypeId ?? 0);
      if (a.errors?.length || !a.location) { failed[id] = String(a.errors?.[0]?.code ?? a.errors?.[0]?.message ?? "no location"); return; }
      const hash = /\/([0-9a-f]{32})(?:\?|$)/i.exec(a.location)?.[1]?.toLowerCase() ?? null;
      const stored = hash ? Boolean(await first(env, "SELECT 1 AS ok FROM blobs WHERE hash = ?", hash)) : false;
      let size = 0, deps = [];
      try {
        if (MEASURE_MODELS.has(type)) {
          let data = new Uint8Array(await (await fetch(a.location)).arrayBuffer());
          if (data[0] === 0x1f && data[1] === 0x8b) data = new Uint8Array(gunzipSync(data));
          size = data.length;
          const xml = xmlModel(data);
          deps = xml ? xml.ids : idsInModel(parseModel(data) ?? []);
        } else {
          // The CDN gives no size for HEAD: ask for one byte, read the total
          // from Content-Range, else count what comes.
          const r = await fetch(a.location, { headers: { Range: "bytes=0-0" } });
          const total = /\/(\d+)\s*$/.exec(r.headers.get("content-range") ?? "")?.[1];
          if (total) { size = Number(total); await r.body?.cancel(); }
          else {
            const reader = r.body?.getReader();
            for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader.read()) size += chunk.value.length;
          }
        }
      } catch (error) { failed[id] = `CDN: ${error.message}`; return; }
      results.push({ id, type, size, hash, stored, deps });
    }));
  }
  return { results, failed };
}

export async function failureOf(env, id) {
  return (await first(env, "SELECT reason FROM asset_failed WHERE id = ?", Number(id)))?.reason ?? null;
}
export { json };
