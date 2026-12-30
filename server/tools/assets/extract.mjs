// Asset extractor: downloads every asset a place needs, once,
// into assets/ (served by gameserver/asset-store.mjs), so games run without
// contacting Roblox.
//
//   node tools/assets/extract.mjs <place.rbxl[x] | placeId> ... [--log logs/requests.jsonl] [--deep N]
//
// Asset ids come from:
//   - every property of every instance (rbxassetid://N, ...asset/?id=N, plain
//     ids in Content and *Id properties), and script code (same patterns and
//     require(N));
//   - with --log, what clients asked this server for at runtime (assets/batch
//     bodies and /v1/asset?id= requests in the request log), e.g. images
//     CoreGui or scripts load by id;
//   - with --deep N (default 1), ids inside downloaded models (rbxm), N levels.
// Ids resolve through assetdelivery.roblox.com/v3/assets/batch (public assets
// need no login) and download from Roblox's CDN. Most user-made assets
// (private audio, union geometry of most games) answer NOT_AUTHENTICATED:
// set ROBLOX_COOKIE to your .ROBLOSECURITY cookie value, on your own
// machine, to download what your account may access. It is sent only to
// assetdelivery.roblox.com and never printed. --cookie-clipboard reads it from
// the clipboard instead (tools/assets/cookie.mjs). Assets already stored are
// skipped; ones that fail are recorded in index.json "failed". Prints counts
// only, never asset bytes.
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { robloxCookie, checkCookie } from "./cookie.mjs";
import { parse } from "../../gameserver/rbx-binary.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const reader = createRequire(join(ROOT, "..", "package.json"))("rbx-reader");
const DIR = join(ROOT, "assets");
const INDEX = join(DIR, "index.json");
mkdirSync(join(DIR, "blobs"), { recursive: true });

const COOKIE = robloxCookie();
// --essentials: only the assets every game needs (UI icon sheets, the R6
// animations, part and terrain material texture packs), no place (Setup.bat
// always runs it).
const essentials = process.argv.includes("--essentials");
const args = process.argv.slice(2).filter((a) => a !== "--cookie-clipboard" && a !== "--essentials");
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const logFile = opt("log", null);
// --ids a,b,c: these asset ids (e.g. an avatar's accessories, tools/avatar).
const idList = opt("ids", null);
const deep = Number(opt("deep", 1));
if (!args.length && !logFile && !idList && !essentials) {
  console.log("usage: node tools/assets/extract.mjs <place.rbxl[x] | placeId> ... [--log logs/requests.jsonl] [--deep N] | --essentials");
  process.exit(1);
}

const index = existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, "utf8")) : { ids: {}, failed: {} };
index.ids ??= {}; index.failed ??= {};
const save = () => { writeFileSync(INDEX + ".tmp", JSON.stringify(index, null, 1)); renameSync(INDEX + ".tmp", INDEX); };

// ---- collecting ids -----------------------------------------------------------
const ID_PATTERNS = [/rbxassetid:\/\/(\d{3,})/gi, /(?:[?&]|&amp;)id=(\d{3,})/gi, /require\(\s*(\d{3,})\s*\)/g, /rbxthumb:\/\/type=Asset&id=(\d{3,})/gi];
function idsIn(text, out) {
  if (typeof text !== "string" || text.length > 5_000_000) return;
  for (const pattern of ID_PATTERNS) for (const m of text.matchAll(pattern)) out.add(m[1]);
}
function idsInInstances(roots, out) {
  const seen = new Set();
  const walk = (e) => {
    if (!e || seen.has(e)) return;
    seen.add(e);
    for (const [key, property] of Object.entries(e.Properties ?? {})) {
      const value = property?.value;
      if (typeof value === "string") {
        idsIn(value, out);
        // A bare number in an asset property (MeshId = "12345", SoundId, ...).
        if (/^(MeshId|TextureI[dD]|BaseTextureId|OverlayTextureId|SoundId|AnimationId|Image|Texture|Graphic|SkyboxBk|SkyboxDn|SkyboxFt|SkyboxLf|SkyboxRt|SkyboxUp|LinkedSource|ShirtTemplate|PantsTemplate|Face|Head|Torso|LeftArm|RightArm|LeftLeg|RightLeg)$/.test(key) && /^\d{3,}$/.test(value.trim())) out.add(value.trim());
      } else if (value && typeof value === "object" && typeof value.uri === "string") idsIn(value.uri, out);
    }
    for (const child of e.Children ?? []) walk(child);
  };
  roots.forEach(walk);
}
function idsInPlaceFile(file, out) {
  const { result } = parse(readFileSync(file));
  idsInInstances(result.filter((e) => !e.Parent), out);
}
function placeFileFor(arg) {
  if (!/^\d+$/.test(arg)) return resolve(arg);
  if (arg === "1818") return join(ROOT, "vendor", "places", "Crossroads.rbxl");
  const registry = JSON.parse(readFileSync(join(ROOT, "places", "places.json"), "utf8"));
  if (!registry[arg]) throw new Error(`place ${arg} is not in places/places.json`);
  return join(ROOT, "places", registry[arg]);
}
// Assets the client asks for by content hash, not id (the DataModel patch
// that carries parts of the CoreGui: a RuntimePropertySet in "Residual" form).
const wantedHashes = new Map();
// Representations the client asked for ({ id, format, majorVersion, fidelity }):
// texture packs are only accepted as ktx2 at the requested fidelity.
const wantedReps = new Map();
function repKey(r) { return `${r.format}/${r.majorVersion}/${r.fidelity}`; }
function idsInLog(file, out) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (/\/assets\/batch$/.test(entry.path ?? "") && entry.body) {
      try {
        const body = JSON.parse(entry.body);
        for (const a of body.assets ?? (Array.isArray(body) ? body : [])) {
          const id = a.asset?.assetId ?? a.assetId;
          if (id) out.add(String(id));
          if (a.asset?.hash && /^[0-9a-f]{32}$/i.test(a.asset.hash)) wantedHashes.set(a.asset.hash, a);
          const rep = a.representation?.priorityList?.[0];
          if (id && rep?.format && a.assetType === "TexturePack") {
            const r = { id: String(id), format: rep.format, majorVersion: rep.majorVersion ?? "", fidelity: rep.fidelity ?? "" };
            wantedReps.set(`${r.id} ${repKey(r)}`, r);
          }
        }
      } catch {}
    }
    if (/asset/i.test(entry.path ?? "")) idsIn(`${entry.path}?${entry.query ?? ""}${entry.url ?? ""}`, out);
  }
}

// ---- downloading ----------------------------------------------------------------
let csrf = null;
async function resolveBatch(ids) {
  const body = { assets: ids.map((id, i) => ({ requestId: String(i), asset: { assetId: Number(id) }, version: { stable: {} } })) };
  const headers = { "Content-Type": "application/json", "User-Agent": "Roblox/WinInet" };
  if (COOKIE) headers.Cookie = `.ROBLOSECURITY=${COOKIE}`;
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (csrf) headers["X-CSRF-TOKEN"] = csrf;
    response = await fetch("https://assetdelivery.roblox.com/v3/assets/batch", { method: "POST", headers, body: JSON.stringify(body) });
    // Signed-in POSTs need Roblox's CSRF token: the first answer is 403 with it.
    const token = response.headers.get("x-csrf-token");
    if (response.status === 403 && token && token !== csrf) { csrf = token; continue; }
    break;
  }
  if (!response.ok) throw new Error(`batch HTTP ${response.status}`);
  const answers = (await response.json()).assets ?? [];
  // With a cookie, ask again one by one (GET, no CSRF) for the ones the batch refused.
  if (COOKIE) {
    for (let i = 0; i < answers.length; i++) {
      if (answers[i].location && !answers[i].errors?.length) continue;
      const id = ids[Number(answers[i].requestId ?? i)] ?? answers[i].assetId;
      answers[i] = await resolveOne(id).catch((error) => ({ assetId: Number(id), errors: [{ code: error.message }] }));
    }
  }
  return answers;
}
async function resolveOne(id) {
  const response = await fetch(`https://assetdelivery.roblox.com/v2/assetId/${id}`, { headers: { Cookie: `.ROBLOSECURITY=${COOKIE}`, "User-Agent": "Roblox/WinInet" } });
  const json = await response.json().catch(() => ({}));
  const location = json.locations?.find((l) => l.location)?.location;
  if (location) return { assetId: Number(id), assetTypeId: json.assetTypeId, location };
  const error = json.errors?.[0];
  return { assetId: Number(id), errors: [{ code: error ? `${error.code} ${error.message}` : `HTTP ${response.status}` }] };
}
async function download(answer) {
  const id = String(answer.assetId);
  if (answer.errors?.length || !answer.location) { index.failed[id] = answer.errors?.[0]?.code ?? "no location"; return null; }
  const hash = /\/([0-9a-f]{32})(?:\?|$)/i.exec(answer.location)?.[1] ?? null;
  const response = await fetch(answer.location);
  if (!response.ok) { index.failed[id] = `CDN HTTP ${response.status}`; return null; }
  let bytes = Buffer.from(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  const key = hash ?? (await import("node:crypto")).createHash("md5").update(bytes).digest("hex");
  writeFileSync(join(DIR, "blobs", key), bytes);
  index.ids[id] = { hash: key, assetTypeId: answer.assetTypeId ?? 0, size: bytes.length };
  delete index.failed[id];
  return { id, bytes, assetTypeId: answer.assetTypeId };
}

// --retry: try the ones that failed before again (e.g. now with ROBLOX_COOKIE).
if (args.includes("--retry")) { args.splice(args.indexOf("--retry"), 1); index.failed = {}; }
const wanted = new Set();
for (const arg of args) { idsInPlaceFile(placeFileFor(arg), wanted); }
if (logFile) idsInLog(logFile, wanted);
// Roblox's built-in material texture packs (asset type 63; the same in every
// game; seen in this client's requests). Stored with their ktx2
// representations so Plastic-free materials (Brick, Wood, Slate, ...) render.
const MATERIAL_TEXTURE_PACKS = [7546645012, 7546645118, 7546650097, 7546652947, 7546653951, 7546654144, 7547101130, 7547162198, 7547164710, 7547169285, 7547171356, 7547177270, 7547184629, 7547288171, 7547291361, 7547295153, 7547298114, 7547298323, 7547298786, 7547303225, 7547332968];
for (const id of MATERIAL_TEXTURE_PACKS) wanted.add(String(id));

// Terrain's material texture packs: the client settings list them
// (FStringTerrainMaterialTable2022 and ...Pre2022: top and side packs of
// each terrain material). Without them terrain (sand, rock, grass) is drawn
// untextured ("No response from AD" in the client's log). The client loads
// only the packs' ktx2 representations, so their separate map images are
// not downloaded (they would double the size).
const TERRAIN_TEXTURE_PACKS = terrainTexturePacks();
for (const id of TERRAIN_TEXTURE_PACKS) wanted.add(id);
function terrainTexturePacks() {
  const out = new Set();
  try {
    const settings = JSON.parse(readFileSync(join(ROOT, "..", "client", "engine", "client-settings", "application-WebClientApp.json"), "utf8"));
    const flags = settings.applicationSettings ?? settings;
    for (const name of ["FStringTerrainMaterialTable2022", "FStringTerrainMaterialTablePre2022"]) {
      for (const m of String(flags[name] ?? "").matchAll(/rbxassetid:\/\/(\d{3,})/g)) out.add(m[1]);
    }
  } catch {}
  return out;
}

// The client's own UI icon sprite sheets that are cloud assets, not files in
// the build (FoundationImages/Deprecated/StaticFallbackImages in the
// InExperience CoreScripts): player-list and menu icons (add/remove friend,
// examine avatar, block, ...) are blank without them. Always stored.
const UI_ICON_SHEETS = [70516858731619, 75626826688129, 79495745299440, 79631388640574, 79650586903360, 81601744553116, 82176573671731, 83345766412400, 84107858978875, 84427814879126, 84464220649008, 84773701343158, 85655481959664, 85699151059079, 86861275011069, 87627472673351, 89664528740493, 89753635735677, 90121939735414, 91110772254956, 97275364504146, 98114816267996, 98747947346309, 99349790407068, 101247734222996, 102972859722489, 104761147972802, 106016751074011, 106536321737563, 108844125319842, 112210005967749, 113644896202632, 114408605517444, 115337924345553, 115358313783151, 117728774648037, 117828410860176, 118159867896137, 118587431069606, 122311795057987, 122983554356712, 123831788983477, 124827015979612, 125609457492954, 125929976851300, 126085593785467, 126434110211070, 126745648241331, 128292349376773, 129539688008434, 130663233169152, 132281662986153, 132831154426230, 133073284298730, 133744379736367, 134672294299573, 135169381050414, 136107782465473, 136891896527653, 138523629540709, 139616893829082];
for (const id of UI_ICON_SHEETS) wanted.add(String(id));

// The character animations the stock R6 Animate plays (local-character.mjs):
// always stored, whatever the place.
try {
  const animate = parse(readFileSync(join(ROOT, "..", "client", "engine", "webclient", "content", "avatar", "unification", "humanoidAnimateR6WithFace.rbxm")));
  for (const e of animate.result) idsIn(String(e.Properties?.Source?.value ?? ""), wanted);
} catch {}
for (const id of (idList ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d+$/.test(x))) wanted.add(id);
const counts = { found: wanted.size, stored: 0, downloaded: 0, failed: 0, models: 0 };

// Texture packs already stored: their maps too.
for (const id of wanted) {
  const entry = index.ids[id];
  if (entry?.assetTypeId !== 63 || TERRAIN_TEXTURE_PACKS.has(id)) continue;
  try {
    const head = readFileSync(join(DIR, "blobs", entry.hash)).subarray(0, 4096).toString("latin1");
    for (const m of head.matchAll(/<(?:color|normal|metalness|roughness|emissive|height)>(\d{3,})</g)) wanted.add(m[1]);
  } catch {}
}
if (COOKIE) await checkCookie(COOKIE);
let pending = [...wanted].filter((id) => !index.ids[id]);
counts.stored = wanted.size - pending.length;
for (let level = 0; level <= deep && pending.length; level++) {
  const nextLevel = new Set();
  for (let i = 0; i < pending.length; i += 50) {
    let answers = [];
    try { answers = await resolveBatch(pending.slice(i, i + 50)); }
    catch (error) { console.log(`batch failed: ${error.message}`); continue; }
    const results = await Promise.all(answers.map((a) => download(a).catch((error) => { index.failed[String(a.assetId)] = error.message; return null; })));
    for (const result of results) {
      if (!result) { counts.failed++; continue; }
      counts.downloaded++;
      // Texture packs (asset type 63: <roblox><color>N</color><normal>N</normal>
      // ...) list the image ids of a material's maps; the client loads those next.
      const head = result.bytes.subarray(0, 4096).toString("latin1");
      if (level < deep && /<texturepack_version>/.test(head) && !TERRAIN_TEXTURE_PACKS.has(String(result.id ?? ""))) {
        for (const m of head.matchAll(/<(?:color|normal|metalness|roughness|emissive|height)>(\d{3,})</g)) nextLevel.add(m[1]);
      }
      // Models (rbxm/rbxmx) can reference more assets.
      if (level < deep && /^<roblox[ !]/.test(result.bytes.subarray(0, 8).toString("latin1"))) {
        try {
          const { result: roots } = parse(result.bytes);
          idsInInstances(roots.filter((e) => !e.Parent), nextLevel);
          counts.models++;
        } catch {}
      }
    }
    save();
    process.stdout.write(`\r${counts.downloaded} downloaded, ${counts.failed} failed of ${pending.length} (level ${level})`);
  }
  process.stdout.write("\n");
  pending = [...nextLevel].filter((id) => !index.ids[id] && !index.failed[id]);
  counts.found += pending.length;
}
// Texture packs as the client loads them: ktx2 at the fidelities this web
// client asks for (seen in its requests), plus any the request log names.
index.reps ??= {};
// Fidelity: two bytes, the map set (00 / 20 / 40) and the detail level.
// WebGPU starts at level 40 (32-64 px) and steps up through 80, c0 and 100
// (seen in a stock session); WebGL asks for level 240 (1024 px) at once.
const DEFAULT_FIDELITIES = [];
for (const set of [0x00, 0x20, 0x40]) {
  for (const level of [0x040, 0x080, 0x0c0, 0x100, 0x240]) {
    DEFAULT_FIDELITIES.push(Buffer.of(set | (level >> 8), level & 0xff).toString("base64"));
  }
}
for (const [id, entry] of Object.entries(index.ids)) {
  if (entry.assetTypeId !== 63) continue;
  for (const fidelity of DEFAULT_FIDELITIES) {
    const r = { id, format: "ktx2", majorVersion: "8", fidelity };
    wantedReps.set(`${id} ${repKey(r)}`, r);
  }
}
const missingReps = [...wantedReps.values()].filter((r) => !index.reps[r.id]?.[repKey(r)]);
let repsDownloaded = 0, repsFailed = 0;
for (let i = 0; i < missingReps.length; i += 50) {
  const chunk = missingReps.slice(i, i + 50);
  const body = { assets: chunk.map((r, n) => ({ requestId: String(n), asset: { assetId: Number(r.id) }, version: { stable: {} }, assetType: "TexturePack",
    representation: { priorityList: [{ format: r.format, majorVersion: r.majorVersion, fidelity: r.fidelity }], doNotFallbackToBaseline: true } })) };
  let answers = [];
  try {
    const headers = { "Content-Type": "application/json", "User-Agent": "Roblox/WinInet" };
    if (COOKIE) headers.Cookie = `.ROBLOSECURITY=${COOKIE}`;
    const response = await fetch("https://assetdelivery.roblox.com/v3/assets/batch", { method: "POST", headers, body: JSON.stringify(body) });
    answers = response.ok ? (await response.json()).assets ?? [] : [];
  } catch {}
  await Promise.all(answers.map(async (answer) => {
    const r = chunk[Number(answer.requestId)];
    if (!r || !answer.location || answer.errors?.length) { repsFailed++; return; }
    try {
      const response = await fetch(answer.location);
      if (!response.ok) { repsFailed++; return; }
      let data = Buffer.from(await response.arrayBuffer());
      if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data);
      const hash = /\/([0-9a-f]{32})(?:\?|$)/i.exec(answer.location)?.[1] ?? (await import("node:crypto")).createHash("md5").update(data).digest("hex");
      writeFileSync(join(DIR, "blobs", hash), data);
      (index.reps[r.id] ??= {})[repKey(r)] = { hash, size: data.length, specifier: answer.contentRepresentationSpecifier ?? { format: r.format, majorVersion: r.majorVersion, fidelity: r.fidelity } };
      repsDownloaded++;
    } catch { repsFailed++; }
  }));
  save();
}
if (missingReps.length) console.log(`texture pack representations: ${repsDownloaded} downloaded, ${repsFailed} failed`);

// By-hash assets, asked for exactly as the client did.
index.hashes ??= {};
let hashesDownloaded = 0;
for (const [hash, request] of wantedHashes) {
  if (index.hashes[hash]) continue;
  try {
    const headers = { "Content-Type": "application/json", "User-Agent": "Roblox/WinInet" };
    const response = await fetch("https://assetdelivery.roblox.com/v3/assets/batch", { method: "POST", headers, body: JSON.stringify({ assets: [{ ...request, requestId: "0" }] }) });
    const answer = response.ok ? (await response.json()).assets?.[0] : null;
    if (!answer?.location) continue;
    const blob = await fetch(answer.location);
    if (!blob.ok) continue;
    let data = Buffer.from(await blob.arrayBuffer());
    if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data);
    const key = /\/([0-9a-f]{32})(?:\?|$)/i.exec(answer.location)?.[1] ?? hash;
    writeFileSync(join(DIR, "blobs", key), data);
    index.hashes[hash] = { hash: key, assetTypeId: answer.assetTypeId ?? 0, size: data.length,
      specifier: answer.contentRepresentationSpecifier ?? request.representation?.priorityList?.[0] ?? null };
    hashesDownloaded++;
  } catch {}
}
if (wantedHashes.size) console.log(`by-hash assets: ${hashesDownloaded} downloaded, ${Object.keys(index.hashes).length} stored`);
save();
const bytes = Object.values(index.ids).reduce((sum, e) => sum + (e.size ?? 0), 0);
console.log(`ids found ${counts.found}, already stored ${counts.stored}, downloaded ${counts.downloaded}, failed ${counts.failed}, models scanned ${counts.models}`);
console.log(`store: ${Object.keys(index.ids).length} assets, ${(bytes / 1048576).toFixed(1)} MB in assets/; ${Object.keys(index.failed).length} unavailable`);
