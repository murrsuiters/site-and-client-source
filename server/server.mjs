/*
 * server.mjs — local host for the mirrored Roblox WebClient.
 *
 * Serves the engine over http://localhost with the isolation headers the
 * WebAssembly module needs (COOP/COEP -> SharedArrayBuffer), mirrors the
 * engine base at /webclient, and records every request the engine makes for
 * a game join into logs/requests.jsonl plus an in-memory ring for /api/log.
 *
 * The engine is pointed at this host via client/web/boot.js, so join, asset and
 * settings calls that would normally go to roblox.com land here instead.
 */
import { createServer } from "node:http";
import { createReadStream, readFileSync, renameSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildJoinScript, buildJoinResponse } from "./gameserver/join.mjs";
import { createFriends } from "./gameserver/friends.mjs";
import { createPortal, knownPlaceIds } from "./gameserver/portal.mjs";
import { defaultOutfit } from "./gameserver/avatar.mjs";
import { patchRanges } from "./gameserver/engine-patch.mjs";
import { readPlacePreview } from "./place-preview.mjs";
import { ADULT_ONLY_MESSAGE, adultPlaces, setAdultPlaces } from "./gameserver/adult-places.mjs";
import { pruneJoinDumps } from "./gameserver/dump.mjs";
import { tagOf } from "./gameserver/profile-rules.mjs";
import { createAssetStore } from "./gameserver/asset-store.mjs";
import { memoryPagesFor, textureBudgetFor } from "./gameserver/client-memory.mjs";
import { engineGlueFile, servedPlayer } from "./gameserver/webclient-patch.mjs";
import { createRobloxFetcher } from "./gameserver/roblox-fetch.mjs";
import { robloxCookie } from "./tools/assets/cookie.mjs";
import { placeFileFor } from "./gameserver/place-files.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
// Name tags (tools/client-scripts/player-tags): the games the admin panel turned them on for
// (places/site-places.json, from the site when Host Online starts), unless PLAYER_TAGS is set.
// The game servers' processes read it from the environment they inherit.
if (process.env.PLAYER_TAGS === undefined) {
  try {
    const sitePlaces = JSON.parse(readFileSync(join(ROOT, "places", "site-places.json"), "utf8"));
    process.env.PLAYER_TAGS = Object.entries(sitePlaces).filter(([, p]) => p?.nameTags).map(([id]) => id).join(",");
  } catch {}
}
const PUBLIC = join(ROOT, "..", "client", "web"); // the page files of both clients
const SITE_PUBLIC = join(ROOT, "..", "website", "public"); // the website's
const ASSETS = createAssetStore(ROOT);
// A local test (Test Locally.bat, tools/local-test.mjs): SITE_ASSETS=<the site> gets a file this PC doesn't have from the site the first
// time the game asks for it, and keeps it in assets/blobs. Only asset files are read from the site with the host key; nothing is sent to
// it (no PUBLIC_ORIGIN: no tunnel, no presence, no logs), so the site's own game servers carry on as they are.
const SITE_ASSETS = (process.env.SITE_ASSETS ?? "").replace(/\/+$/, "");
const SITE_ASSETS_KEY = SITE_ASSETS ? (() => {
  try { return readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt"), "utf8").trim(); } catch { return ""; }
})() : "";
const fromSite = (path, init = {}) => fetch(SITE_ASSETS + path, { ...init, headers: { ...(init.headers ?? {}), ...(SITE_ASSETS_KEY ? { "X-Reggie-Key": SITE_ASSETS_KEY } : {}) },
  signal: AbortSignal.timeout(120_000) });
/** A blob the site has and this PC doesn't: downloaded into assets/blobs (beside, then renamed). Its path, or null. */
async function siteBlob(hash) {
  if (!SITE_ASSETS || !/^[0-9a-f]{16,64}$/i.test(hash)) return null;
  try {
    const answer = await fromSite(`/local-asset/${hash}`);
    if (!answer.ok) return null;
    const bytes = Buffer.from(await answer.arrayBuffer());
    const file = join(ROOT, "assets", "blobs", hash);
    await mkdir(dirname(file), { recursive: true });
    const part = `${file}.${randomBytes(4).toString("hex")}.part`;
    writeFileSync(part, bytes);
    renameSync(part, file);
    return file;
  } catch { return null; }
}
// Branding (loading screen, game info): website/public/branding/.
const BRAND = {
  name: process.env.BRAND_NAME || "Reggie's Client",
  creator: process.env.BRAND_CREATOR || "reggie",
  // The play page's loading screen shows the icon (a still logo, no GIFs);
  // it has no background image any more. The engine gets a still PNG through
  // a *.localclient.test URL (rewritten to this server).
  icon: "/branding/logo-192.png",
  background: "/branding/thumbnail.png",
  // The engine only loads thumbnails from tr.rbxcdn.com-style URLs; the play
  // page sends that host to this server (/tr/, client/web/local-urls.js).
  engineImage: "https://tr.rbxcdn.com/180DAY-local-brand/768/432/Image/Png/noFilter"
};
const VENDOR = join(ROOT, "..", "client", "engine");
// WEBCLIENT_DIR=webclient-0751: serve another engine build from vendor/ (client/docs/CLIENT-0751-UPGRADE.md), side by side with the pinned one.
const WC = join(VENDOR, process.env.WEBCLIENT_DIR || "webclient");
const PLACES = join(ROOT, "vendor", "places");
const LOGS = join(ROOT, "logs");
const LOG_FILE = join(LOGS, "requests.jsonl");

const PORT = Number(process.env.PORT || 8080);
const GAME_PORT = Number(process.env.GAME_PORT || 53640);
const TAP = process.argv.includes("--tap");
// One process per game server (gameserver/server-pool.mjs). GAME_PROCESSES=1
// (Host Online sets it): this process keeps the pages and the web APIs and
// starts a child process for each game server (gameserver/game-worker.mjs),
// which runs that one server and takes players' connections from this
// process only. This process then never loads the game code. Otherwise the
// games run here (gameserver/game-host.mjs, `host` below).
const GAME_PROCESSES = process.env.GAME_PROCESSES === "1";
let pool = null;
let host = null;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".dds": "application/octet-stream",
  ".pack": "application/octet-stream",
  ".rbxm": "application/octet-stream",
  ".rbxl": "application/octet-stream",
  ".rbxlx": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml",
  ".dict": "application/octet-stream"
};

const RING = [];
const RING_MAX = 400;
let logTotal = 0;

function baseHeaders(extra = {}) {
  return {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "no-cache",
    ...extra
  };
}

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, baseHeaders({ "Content-Length": buf.length, ...headers }));
  res.end(buf);
}

/** A file, streamed from disk with these headers (200). */
async function sendStream(res, file, headers) {
  let info;
  try { info = await stat(file); } catch { return send(res, 404, "missing file"); }
  res.writeHead(200, baseHeaders({ ...headers, "Content-Length": info.size }));
  const stream = createReadStream(file);
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

function sendJson(res, status, obj) {
  // Status objects can hold place instances (rbx-reader objects with parent
  // links): those print as their class and name, and cycles are cut.
  const ancestors = [];
  const replacer = function (key, value) {
    if (!value || typeof value !== "object") return typeof value === "bigint" ? Number(value) : value;
    if (value.ClassName && value.Properties) return `${value.ClassName} ${value.Properties?.Name?.value ?? ""}`.trim();
    // Only true cycles are cut (an object shared by two fields prints twice).
    while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
    if (ancestors.includes(value)) return undefined;
    ancestors.push(value);
    return value;
  };
  send(res, status, JSON.stringify(obj, replacer, 2), {
    "Content-Type": "application/json; charset=utf-8"
  });
}

function safeJoin(base, urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
  const target = resolve(join(base, "." + normalize(clean)));
  const root = resolve(base) + sep;
  if (target !== resolve(base) && !target.startsWith(root)) return null;
  return target;
}

// isolated: false drops Cross-Origin-Opener-Policy / -Embedder-Policy (the
// portal page, as the public site serves it: see the portal route).
async function serveFile(req, res, filePath, { isolated = true } = {}) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;

  const type = MIME[extname(filePath).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range;

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      let start = m[1] === "" ? null : Number(m[1]);
      let end = m[2] === "" ? null : Number(m[2]);
      if (start === null) {
        start = Math.max(0, info.size - (end ?? 0));
        end = info.size - 1;
      } else {
        end = end === null ? info.size - 1 : Math.min(end, info.size - 1);
      }
      if (start > end || start >= info.size) {
        res.writeHead(416, baseHeaders({ "Content-Range": `bytes */${info.size}` }));
        res.end();
        return true;
      }
      res.writeHead(206, baseHeaders({
        "Content-Type": type,
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${info.size}`,
        "Accept-Ranges": "bytes"
      }));
      const stream = createReadStream(filePath, { start, end });
      res.on("close", () => stream.destroy()); // an aborted download frees its file
      stream.pipe(res);
      return true;
    }
  }

  const headers = baseHeaders({
    "Content-Type": type,
    "Content-Length": info.size,
    "Accept-Ranges": "bytes"
  });
  if (!isolated) { delete headers["Cross-Origin-Opener-Policy"]; delete headers["Cross-Origin-Embedder-Policy"]; }
  res.writeHead(200, headers);
  const stream = createReadStream(filePath);
  res.on("close", () => stream.destroy());
  stream.pipe(res);
  return true;
}

async function tap(req, url, details = {}) {
  let body = null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size <= 8192) chunks.push(chunk);
    }
    body = Buffer.concat(chunks).toString("utf8").slice(0, 8192);
  }
  const entry = {
    t: new Date().toISOString(),
    method: req.method,
    path: url.pathname + url.search,
    host: req.headers.host,
    contentType: req.headers["content-type"] || null,
    bodyBytes: Number(req.headers["content-length"]) || 0,
    body,
    ...details
  };
  RING.push(entry);
  logTotal++;
  if (RING.length > RING_MAX) RING.shift();
  // Requests from the internet stay in memory (/api/log on this PC).
  if (!fromOutside(req)) appendFile(LOG_FILE, JSON.stringify(entry) + "\n").catch(() => {});
  console.log(`[tap] ${entry.method} ${entry.path}`);
  return entry;
}

async function listPlaces() {
  try {
    const names = await readdir(PLACES);
    return names.filter((n) => /\.(rbxl|rbxlx|rbxm)$/i.test(n));
  } catch {
    return [];
  }
}

async function readManifest() {
  try {
    return JSON.parse(await readFile(join(VENDOR, "manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

const LOCAL_URLS = join(PUBLIC, "local-urls.js");
const PREVIEW_FILES = new Map([
  ["/preview", join(PUBLIC, "preview.html")],
  ["/preview.js", join(PUBLIC, "preview.js")],
  ["/preview-lib/three.module.js", join(ROOT, "..", "node_modules", "three", "build", "three.module.js")],
  ["/preview-lib/three.core.js", join(ROOT, "..", "node_modules", "three", "build", "three.core.js")],
  ["/preview-lib/OrbitControls.js", join(ROOT, "..", "node_modules", "three", "examples", "jsm", "controls", "OrbitControls.js")]
]);

async function serveEngineJs(req, res, filePath) {
  const [prelude, transport, src] = await Promise.all([
    readFile(LOCAL_URLS, "utf8"),
    readFile(join(PUBLIC, "wt-polyfill.js"), "utf8"),
    readFile(filePath, "utf8")
  ]);
  const body = prelude + "\n" + transport + "\n" + src;
  send(res, 200, body, {
    "Content-Type": "text/javascript; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  return true;
}

// Engine "bytecode table" patch. The 0.728+ engine carries the 12-byte table
// 09 09 01 00 | 02 05 02 00 | 05 02 00 00, and Roblox revival launchers change
// byte +9 (02 -> 09); without it the client rejects server scripts with
// "bytecode corrupted" (here: any bytecode of 280 bytes or more). The patch is
// applied in memory to the WebClient.wasm we serve, only when the table occurs
// exactly once. Opt-in (PATCH_BYTECODE_TABLE=1): in this WASM build it did not
// lift the 280-byte limit, and the table sits among the Lsb* flag definitions
// (LsbEd25519Signing, LsbOptimizeMin, ...), so its effect is still unknown.
const PATCH_BYTECODE_TABLE = process.env.PATCH_BYTECODE_TABLE === "1";
// Trusted domains. The engine only lets Lua code (game scripts and its own
// CoreScripts: friends, groups, product info, ...) call web hosts under its
// built-in domains; others fail with "Trust check failed" before any request
// is sent. The list (function 138059 in this build) is roblox.com,
// robloxlabs.com, robloxapp.vnggames.com, roblox.vn, roblox.qq.com, ...,
// each matched with its subdomains. This server is reached as
// *.localclient.test, so the entry this server never needs, Roblox's
// Vietnam partner domain, is rewritten in place to localclient.test. Its
// string is the tail of "www.robloxapp.vnggames.com" (shared by the linker),
// which therefore reads "www.localclient.test" afterwards; the rest of the
// old bytes become NULs, so nothing moves.
const TRUST_DOMAIN_PATCH = process.env.TRUST_DOMAIN_PATCH !== "0";
// Only the changed bytes are kept ({ size, changes: [{ at, bytes }] }), not
// the patched 100 MB file: it is served from disk with them put in. Worked
// out again when the file changes.
let patchedWasm, patchedWasmStamp;
async function patchedEngineWasm(file) {
  const info = await stat(file);
  const stamp = `${info.size}:${info.mtimeMs}`;
  if (patchedWasm && patchedWasmStamp === stamp) return patchedWasm;
  patchedWasmStamp = stamp;
  // Found by reading the file a piece at a time (engine-patch.mjs patchRanges):
  // reading the 100 MB whole left the main process 36 MB larger (K.1b).
  patchedWasm = patchRanges(file, { trustDomain: TRUST_DOMAIN_PATCH, bytecodeTable: PATCH_BYTECODE_TABLE });
  return patchedWasm;
}

// Join reply shape knobs, adjustable at runtime so the live client can be used
// to map the contract without restarting the host:
//   GET /api/join?status=2&mode=inline&transport=rna
const JOIN = {
  status: Number(process.env.JOIN_STATUS || 2),
  mode: process.env.JOIN_MODE || "inline",
  transport: process.env.JOIN_TRANSPORT || "rna"
};

const RNA_TOKEN_TTL_MS = 30_000;
const rnaTokens = new Map();
const rnaJoinTickets = new Map();

// DataStores of every place are saved on exit.
const saveAllDataStores = () => { host?.saveDataStores(); };
// Closing (Ctrl+C, the window's X, Host Online stopping): players leave and
// game:BindToClose handlers run in every place before the process ends.
let closing = null;
function shutdownAll() {
  closing ??= Promise.race([
    Promise.all([host ? host.shutdown() : null, pool ? pool.shutdown() : null]),
    new Promise((resolve) => setTimeout(resolve, 34000))
  ]).then(() => { saveAllDataStores(); });
  return closing;
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.once(signal, () => { void shutdownAll().then(() => process.exit(0)); });
process.once("exit", saveAllDataStores);
// A server of a place (5.18): "<placeId>" is its first server, "<placeId>:<n>"
// the n-th, started when the ones before it are full. Each has its own
// DataModel and scripts.
const placeOfServer = (key) => Number(String(key).split(":")[0]);
function preparePlace(key, build) {
  key = String(key);
  if (GAME_PROCESSES) {
    return pool.ready(key).then((ok) => (ok ? { placeId: placeOfServer(key), pooled: true, runtime: () => null, warmed: Promise.resolve() } : null));
  }
  return host.preparePlace(key, build);
}
/** Players in (or on their way into) each server: Map(server key -> count). */
function serverLoads() {
  const loads = new Map();
  const add = (key) => loads.set(String(key), (loads.get(String(key)) ?? 0) + 1);
  for (const entry of inGame.values()) add(entry.server);
  for (const entry of rnaJoinTickets.values()) add(entry.server ?? entry.placeId);
  return loads;
}
/** The server a new player of placeId joins: the first with room (max players per server, if any). */
// maxServers: how many servers the place may have at once (admin panel;
// MAX_SERVERS on this PC); 0 is no limit. null when every one is full.
// Private servers (bought on the site, website/src/private.js) are the numbers PRIVATE_FIRST.. of a place ("1:50" ...): a public
// join never lands in one, and only a join the site vouches for as that server's (sitePlayer.private) does.
const PRIVATE_FIRST = 50;
function pickServer(placeId, maxPlayers, maxServers = 0, wanted = null) {
  if (!(maxPlayers > 0)) return String(placeId);
  const loads = serverLoads();
  // A server the player picked on the game's page: only one of this game's own servers (1818, 1818:2 ...), within the server limit, with room.
  const pick = /^(\d+)(?::(\d{1,2}))?$/.exec(String(wanted ?? ""));
  if (pick && Number(pick[1]) === placeId) {
    const n = pick[2] === undefined ? 1 : Number(pick[2]);
    const key = n === 1 ? String(placeId) : `${placeId}:${n}`;
    if (n >= 1 && n < PRIVATE_FIRST && (!(maxServers > 0) || n <= maxServers) && (loads.get(key) ?? 0) < maxPlayers) return key;
  }
  for (let n = 1; n < PRIVATE_FIRST && (!(maxServers > 0) || n <= maxServers); n++) {
    const key = n === 1 ? String(placeId) : `${placeId}:${n}`;
    if ((loads.get(key) ?? 0) < maxPlayers) return key;
  }
  return null;
}

// Player identities (3.3): each join gets its own UserId and name, in its
// join script and on its Player (the client only accepts a Player that
// matches its join: "Received unexpected player instance!"). UserId 1 is
// "local" (the prebuilt character); others are Player<n>. Freed on leave,
// or if the ticket is never used.
const identitiesInUse = new Set();
// userId -> name of everyone who joined (get-profiles).
const knownNames = new Map([[1, "local"]]);
// Player icons (4.4): thumbnail types answered with the account's rendered
// image (gameserver/portal.mjs playerThumb), or a default for guests.
const PLAYER_THUMB_TYPES = { AvatarHeadShot: "headshot", AvatarBust: "headshot", Avatar: "avatar", AvatarThumbnail: "avatar" };
function playerThumbUrl(userId, kind) {
  const version = portal.playerThumb(userId, kind)?.version ?? "0";
  const size = kind === "headshot" ? "150/150/AvatarHeadshot" : "150/150/Avatar";
  return `https://tr.rbxcdn.com/180DAY-local-${kind}-${Number(userId) || 0}-${version}/${size}/Png/noFilter`;
}
/**
 * avatar.roblox.com's avatar-fetch answer for a player: the account's saved
 * outfit, else the default avatar. R6, as this server's characters are.
 */
function avatarFetch(userId) {
  const outfit = portal.avatarSpec(userId) ?? defaultOutfit() ?? { bodyColor3s: {}, assets: [] };
  const colors = { headColor3: "f8f8f8", torsoColor3: "f8f8f8", leftArmColor3: "f8f8f8", rightArmColor3: "f8f8f8", leftLegColor3: "f8f8f8", rightLegColor3: "f8f8f8",
    ...outfit.bodyColor3s };
  const assets = outfit.assets.filter((a) => Number(a.id) && Number(a.assetTypeId));
  return {
    resolvedAvatarType: "R6",
    equippedGearVersionIds: [],
    backpackGearVersionIds: [],
    assetAndAssetTypeIds: assets.map((a) => ({ assetId: Number(a.id), assetTypeId: Number(a.assetTypeId) })),
    assets: assets.map((a) => ({ id: Number(a.id), name: a.name ?? String(a.id), assetType: { id: Number(a.assetTypeId), name: "" }, currentVersionId: 0,
      ...(a.meta ? { meta: { version: 1, ...a.meta } } : {}) })),
    animationAssetIds: {},
    bodyColor3s: Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, String(v).replace(/^#/, "").toUpperCase()])),
    scales: { height: 1, width: 1, head: 1, depth: 1, proportion: 0, bodyType: 0 },
    emotes: []
  };
}
// Items as Examine Avatar shows them: names from the portal's catalog, all
// free and off sale (nothing is sold here).
const ROBLOX_CREATOR = { id: 1, name: "Roblox", type: "User", hasVerifiedBadge: true };
const VERIFY_EVERYONE = process.env.VERIFY_EVERYONE === "1";
function lookItem(id, meta) {
  const info = portal.itemInfo(id) ?? { name: `Item ${id}`, creator: "Roblox", description: "", assetTypeId: 0 };
  return { itemType: "Asset", id: Number(id), name: info.name, description: info.description, assetType: info.assetTypeId,
    priceInRobux: null, productId: 0, collectibleItemId: null, quantityOwned: 0, isPurchasable: false, noPriceStatus: "OffSale",
    creator: { ...ROBLOX_CREATOR, name: info.creator }, itemRestrictions: [], ...(meta ? { meta } : {}) };
}
function catalogDetails(id) {
  const info = portal.itemInfo(id) ?? { name: `Item ${id}`, creator: "Roblox", description: "", assetTypeId: 0 };
  return { id: Number(id), itemType: "Asset", assetType: info.assetTypeId, name: info.name, description: info.description,
    productId: 0, itemStatus: [], itemRestrictions: [], creatorHasVerifiedBadge: true, creatorType: "User", creatorTargetId: 1,
    creatorName: info.creator, price: null, priceStatus: "Off Sale", isPurchasable: false, isOffSale: true, hasResellers: false,
    favoriteCount: 0, offSaleDeadline: null, collectibleItemId: null, totalQuantity: null, saleLocationType: "NotApplicable",
    unitsAvailableForConsumption: 0, lowestResalePrice: null, timedOptions: null };
}
let stockAnswers = null; // gameserver/fixtures/stock-answers.json, compiled on first use
// Guests (no account): ids 1, 2, ... on this PC alone. With the public site
// (Host Online) its accounts have those ids, so guests count from 900000001:
// a guest is never taken for an account (presence, friends, profiles).
const GUEST_BASE = process.env.PUBLIC_ORIGIN ? 900000000 : 0;
function allocateIdentity() {
  let userId = GUEST_BASE + 1;
  while (identitiesInUse.has(userId)) userId++;
  identitiesInUse.add(userId);
  const n = userId - GUEST_BASE;
  return { userId, userName: n === 1 ? "local" : `Player${n}` };
}
// Joins in progress or in a game, by UserId (for kicks: entry.session).
const activeJoins = new Map();
function issueRnaJoinTicket(origin, placeId, identity) {
  const now = Date.now();
  for (const [ticket, entry] of rnaJoinTickets) {
    if (entry.expiresAt > now) break;
    rnaJoinTickets.delete(ticket);
    identitiesInUse.delete(entry.userId);
  }
  if (rnaJoinTickets.size >= 256) return null;
  const ticket = randomBytes(32).toString("base64url");
  const entry = { origin, placeId, ...identity, expiresAt: now + RNA_TOKEN_TTL_MS };
  rnaJoinTickets.set(ticket, entry);
  lastJoinAt = Date.now();
  // The server's own process takes the join (and is started for it if it isn't running).
  if (GAME_PROCESSES) { pool.ensure(entry.server ?? placeId); pool.send(entry.server ?? placeId, { type: "ticket", ticket, entry }); }
  return ticket;
}

// LAN=1 (3.8): listen on every network interface so other PCs can join
// (http://<this PC's address>:8080). Pages are then accepted from any
// address of this server, still only same-origin (the page's Origin must be
// the host it loaded from), so other websites can't drive the server.
const LAN = process.env.LAN === "1";
const HOST = process.env.HOST || (LAN ? "0.0.0.0" : "127.0.0.1");

// Public site (tools/host-online.mjs, website/worker.js). With
// PUBLIC_ORIGIN=https://<name>.<account>.workers.dev, players load the site
// from Cloudflare and its Worker forwards everything dynamic (portal,
// Roblox's APIs, the game's WebSocket) here through a Cloudflare tunnel,
// signing each request with X-Reggie-Proxy, a token derived from
// cloudflare-host-key.txt. Requests that come through Cloudflare without it
// (the tunnel's own address used directly) are refused; this PC's browser
// at http://localhost:8080 works as before.
// When a player last asked to join (a join ticket was given): Host Online doesn't restart the servers for an update right after one
// (tools/host-online.mjs), as a player still loading isn't counted as playing yet.
let lastJoinAt = 0;
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN ?? "").replace(/\/+$/, "");
const HOST_KEY = (() => {
  if (!PUBLIC_ORIGIN) return null;
  try { return readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt"), "utf8").trim() || null; } catch { return null; }
})();
// OWN_SITE=https://play.example.com (USE-ON-YOUR-WEBSITE.md): this server's own address on the internet, behind a reverse proxy or a tunnel
// that passes the Host header on. Pages and joins are then accepted from that address too, as a public one: no host tools, no log.
const OWN_SITE = (() => {
  if (!process.env.OWN_SITE) return null;
  try { return new URL(process.env.OWN_SITE).origin; } catch { throw new Error(`OWN_SITE must be an address such as https://play.example.com, not "${process.env.OWN_SITE}"`); }
})();
const OWN_HOST = OWN_SITE && new URL(OWN_SITE).host;
const PROXY_TOKEN = HOST_KEY ? createHash("sha256").update(`proxy:${HOST_KEY}`).digest("hex") : null;
// The host's log on the site (POST /__host/log, website/src/hostlog.js; read with tools/host-log.mjs or the admin panel's Host log):
// every line this process prints, its own and the game servers' that pass through it, sent every 5 s. Runs of 40 or more letters and
// digits without a dot or slash (keys, tokens, cookies) and anything after "key", "token", "cookie", "password" or "secret" are blanked first. HOST_LOG=0: off.
if (PUBLIC_ORIGIN && HOST_KEY && process.env.HOST_LOG !== "0") {
  const queue = [];
  const partial = { out: "", err: "" };
  const SECRET_WORDS = /((?:key|token|cookie|password|secret|authorization)\s*[=:]\s*)\S+/gi;
  const clean = (line) => line.replace(/\u001b\[[0-9;]*m/g, "").replace(SECRET_WORDS, "$1[hidden]").replace(/[A-Za-z0-9_\-+=]{40,}/g, "[hidden]").slice(0, 2000);
  const take = (which, chunk) => {
    try {
      const text = partial[which] + (typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      const lines = text.split("\n");
      partial[which] = lines.pop().slice(-4000);
      const at = Date.now();
      for (const line of lines) if (line.trim()) queue.push({ at, line: clean(line) });
      if (queue.length > 20_000) queue.splice(0, queue.length - 20_000);
    } catch {}
  };
  for (const [which, stream] of [["out", process.stdout], ["err", process.stderr]]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => { take(which, chunk); return write(chunk, ...rest); };
  }
  let sending = false;
  const send = async () => {
    if (sending || !queue.length) return;
    sending = true;
    try {
      while (queue.length) {
        const batch = queue.slice(0, 1000);
        const ok = await fetch(PUBLIC_ORIGIN + "/__host/log", { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body: JSON.stringify({ lines: batch }), signal: AbortSignal.timeout(20_000) })
          .then((r) => r.ok).catch(() => false);
        if (!ok) break; // (kept for the next try; nothing is printed about it, or it would be logged too)
        queue.splice(0, batch.length);
      }
    } finally { sending = false; }
  };
  setInterval(send, 5000).unref?.();
}
/** A call to the public site as its host (presence); quietly nothing without one. */
function toSite(path, body) {
  if (!PUBLIC_ORIGIN || !HOST_KEY) return Promise.resolve();
  return fetch(PUBLIC_ORIGIN + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body: JSON.stringify(body) })
    .then((r) => r.text()).catch((error) => console.log(`[site] ${path}: ${error.message}`));
}
// Everyone in a game, to the public site every 20 s (website/src/host.js /__host/presence-sync): the join and leave calls alone can be lost
// or left behind (a restart, a dropped request, a player who stayed longer than the site looks back), and the pages' player lists were wrong.
const presenceNames = new Map(); // userId -> { name, displayName }
async function syncPresence() {
  if (!PUBLIC_ORIGIN || !HOST_KEY) return;
  // (the pool's own count: not while it is not up, an empty list would clear the site's rows for players still being let in)
  if (GAME_PROCESSES && !pool) return;
  const at = Date.now();
  const players = [...inGame].map(([userId, game]) => ({ userId, placeId: Number(game.placeId), gameId: game.gameId ?? `local-${game.server}`,
    name: presenceNames.get(userId)?.name ?? knownNames.get?.(userId) ?? "", displayName: presenceNames.get(userId)?.displayName ?? "" }));
  // Each running server's random id, by the game id the site groups by ("local-1": the id its players see on the game's page).
  const jobs = {};
  if (pool) for (const player of players) { const job = pool.jobIdOf(String(player.gameId).replace(/^local-/, "")); if (job) jobs[player.gameId] = job; }
  await fetch(PUBLIC_ORIGIN + "/__host/presence-sync", { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY },
    body: JSON.stringify({ at, players, jobs }), signal: AbortSignal.timeout(15_000) }).then((r) => r.text()).catch((error) => console.log(`[site] presence sync: ${error.message}`));
}
setInterval(syncPresence, 20_000).unref?.();
// The chat monitor: messages are collected for two seconds and go to the site in one call (POST /__host/chatlog, website/src/chatlog.js).
// If the site can't be reached the newest 2,000 wait for the next try.
const chatQueue = [];
let chatTimer = null;
const chatLater = (ms) => { chatTimer = setTimeout(flushChat, ms); chatTimer.unref?.(); };
async function flushChat() {
  chatTimer = null;
  const batch = chatQueue.splice(0, 200);
  if (!batch.length) return;
  const sent = await fetch(PUBLIC_ORIGIN + "/__host/chatlog", { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body: JSON.stringify({ entries: batch }), signal: AbortSignal.timeout(15_000) })
    .then((r) => r.ok).catch(() => false);
  if (!sent) chatQueue.unshift(...batch.slice(-1800));
  if (chatQueue.length) chatLater(sent ? 100 : 10_000);
}
// The admin panel's FPS reports (tools/server-scripts/fps-report): collected for 30 s, then one call (POST /__host/fpslog,
// website/src/fpslog.js); at most 1,000 wait while the site can't be reached.
const fpsQueue = [];
let fpsTimer = null;
async function flushFps() {
  fpsTimer = null;
  const batch = fpsQueue.splice(0, 200);
  if (!batch.length) return;
  const sent = await fetch(PUBLIC_ORIGIN + "/__host/fpslog", { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body: JSON.stringify({ entries: batch }), signal: AbortSignal.timeout(15_000) })
    .then((r) => r.ok).catch(() => false);
  if (!sent) fpsQueue.unshift(...batch.slice(-800));
  if (fpsQueue.length) { fpsTimer = setTimeout(flushFps, sent ? 1000 : 60_000); fpsTimer.unref?.(); }
}
// Two players kicked for an age gap (tools/server-scripts/age-gap): the site flags both accounts at once (POST /__host/flag, website/src/flags.js).
function ageGapToSite(entry) {
  console.log(`[agegap] removed ${entry.players.map((p) => `${p.name} (${p.age})`).join(" and ")}`);
  // (Player:Kick in a script only logs: the session is ended here, as for a ban.)
  for (const p of entry.players) kickPlayer(p.userId, "You were removed: players whose ages are more than 2 years apart can't sync with each other.");
  if (!PUBLIC_ORIGIN || !HOST_KEY) return;
  const send = (attempt) => fetch(PUBLIC_ORIGIN + "/__host/flag", { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body: JSON.stringify({ players: entry.players, place: entry.place }), signal: AbortSignal.timeout(15_000) })
    .then((r) => { if (!r.ok && attempt < 5) setTimeout(() => send(attempt + 1), 30_000).unref?.(); })
    .catch(() => { if (attempt < 5) setTimeout(() => send(attempt + 1), 30_000).unref?.(); });
  send(0);
}
// A flag only (tools/server-scripts/age-gap: a sync request across the gap; anim-groups: two unsynced players doing both halves of an animation
// close together): posted to the site's flags, nobody is removed.
function flagToSite(entry) {
  console.log(`[flag] ${entry.kind}: ${String(entry.detail ?? "").slice(0, 200)}`);
  if (!PUBLIC_ORIGIN || !HOST_KEY) return;
  const body = JSON.stringify({ kind: entry.kind, players: entry.players, detail: entry.detail, place: entry.place });
  const send = (attempt) => fetch(PUBLIC_ORIGIN + "/__host/flag", { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body, signal: AbortSignal.timeout(15_000) })
    .then((r) => { if (!r.ok && attempt < 5) setTimeout(() => send(attempt + 1), 30_000).unref?.(); })
    .catch(() => { if (attempt < 5) setTimeout(() => send(attempt + 1), 30_000).unref?.(); });
  send(0);
}
// A player's lag report (tools/client-scripts/lag-report, every 3 minutes): POST /__host/lagreport, where the site keeps the newest
// one of each player (website/src/fpslog.js). Tried 3 times; a report that can't get through is dropped (the next comes 3 minutes later).
function lagToSite(entry) {
  if (!PUBLIC_ORIGIN || !HOST_KEY) return;
  const body = JSON.stringify({ uid: entry.uid, place: entry.place, at: entry.at, text: entry.text });
  const send = (attempt) => fetch(PUBLIC_ORIGIN + "/__host/lagreport", { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body, signal: AbortSignal.timeout(15_000) })
    .then((r) => { if (!r.ok && attempt < 2) setTimeout(() => send(attempt + 1), 30_000).unref?.(); })
    .catch(() => { if (attempt < 2) setTimeout(() => send(attempt + 1), 30_000).unref?.(); });
  send(0);
}
function fpsToSite(entry) {
  if (process.env.FPS_LOG === "1") console.log("[fpsreport]", JSON.stringify(entry)); // (tests: what the players' reports say)
  if (!PUBLIC_ORIGIN || !HOST_KEY) return;
  fpsQueue.push(entry);
  if (fpsQueue.length > 1000) fpsQueue.splice(0, fpsQueue.length - 1000);
  if (!fpsTimer) { fpsTimer = setTimeout(flushFps, 30_000); fpsTimer.unref?.(); }
}
function chatToSite(entry) {
  if (!PUBLIC_ORIGIN || !HOST_KEY) return;
  chatQueue.push(entry);
  if (chatQueue.length > 2000) chatQueue.splice(0, chatQueue.length - 2000);
  if (!chatTimer) chatLater(2000);
}
/**
 * Roblox for the game servers while they run (gameserver/roblox-fetch.mjs):
 * catalog items scripts load and real Roblox users' avatars. The login
 * cookie, for items that need one: this PC's (Set Cookie.bat), else the
 * site's (set in the admin panel). New files go to the site too.
 */
let siteCookie = { at: 0, value: "" };
const robloxFetcher = createRobloxFetcher({
  root: ROOT,
  cookie: async () => {
    const own = robloxCookie([]);
    if (own || !PUBLIC_ORIGIN || !HOST_KEY) return own;
    if (Date.now() - siteCookie.at > 10 * 60e3) {
      const answer = await fetch(`${PUBLIC_ORIGIN}/__host/cookie`, { headers: { "X-Reggie-Key": HOST_KEY }, signal: AbortSignal.timeout(15_000) })
        .then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
      siteCookie = { at: Date.now(), value: String(answer.cookie ?? "") };
    }
    return siteCookie.value;
  },
  pushAssets: PUBLIC_ORIGIN && HOST_KEY ? async (ids) => {
    const { pushAssets } = await import("../website/tools/site-sync.mjs");
    return pushAssets(PUBLIC_ORIGIN, HOST_KEY, ids, (line) => console.log(`[assets] ${line}`));
  } : null,
  log: (line) => console.log(line)
});
/**
 * The site's players wear outfits made on the site: their item models come
 * from it (R2) into this PC's asset store before the join, as
 * tools/assets/extract.mjs would have stored them.
 */
async function fetchSiteAssets(spec) {
  const indexFile = join(ROOT, "assets", "index.json");
  let index;
  try { index = JSON.parse(await readFile(indexFile, "utf8")); } catch { index = { ids: {}, failed: {} }; }
  const todo = [];
  for (const asset of spec?.assets ?? []) {
    if (!/^[0-9a-f]{16,64}$/i.test(asset.hash ?? "") || !Number(asset.id)) continue;
    const blob = join(ROOT, "assets", "blobs", asset.hash);
    if (index.ids[asset.id]?.hash === asset.hash && await stat(blob).then(() => true, () => false)) continue;
    todo.push({ asset, blob });
  }
  // Several at once, each tried up to three times: an item that failed once used to stay out of the store, and the player
  // came into the game without it (a game process reads the store when the player is dressed).
  let added = 0;
  const one = async ({ asset, blob }) => {
    let status = "error";
    for (let attempt = 1; attempt <= 3; attempt++) {
      const response = await fetch(`${PUBLIC_ORIGIN}/local-asset/${asset.hash}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (response?.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        await mkdir(dirname(blob), { recursive: true });
        await writeFile(blob, bytes);
        index.ids[asset.id] = { hash: asset.hash, assetTypeId: Number(asset.assetTypeId) || 0, size: bytes.length };
        added++;
        return;
      }
      status = response?.status ?? "error";
      if (status === 404 || status === 403) break; // the site doesn't have it (or won't give it): trying again won't change that
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    console.log(`[site] item ${asset.id}: HTTP ${status}`);
  };
  for (let i = 0; i < todo.length; i += 6) await Promise.all(todo.slice(i, i + 6).map(one));
  if (added) {
    await writeFile(indexFile + ".tmp", JSON.stringify(index, null, 1));
    const { rename } = await import("node:fs/promises");
    await rename(indexFile + ".tmp", indexFile);
  }
}
/** True for a request the public site's Worker forwarded. */
function viaPublicSite(req) {
  const token = req.headers["x-reggie-proxy"];
  if (!PROXY_TOKEN || typeof token !== "string" || token.length !== PROXY_TOKEN.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(PROXY_TOKEN));
}
/** True for a request to this server's own public address (OWN_SITE). */
const viaOwnSite = (req) => Boolean(OWN_HOST) && String(req.headers.host ?? "").toLowerCase() === OWN_HOST;
/** True for a request from the internet, through either site. */
const fromOutside = (req) => viaPublicSite(req) || viaOwnSite(req);
const throughCloudflare = (req) => Boolean(req.headers["cf-ray"] || req.headers["cf-connecting-ip"]);
/** The origin the player's browser is on: the public site, or this server. */
const siteOrigin = (req) => (viaPublicSite(req) ? PUBLIC_ORIGIN : viaOwnSite(req) ? OWN_SITE : `http://${req.headers.host}`);
// Host tools only: not answered for players on the public site.
const HOST_ONLY = /^\/(api\/(log\/clear|join|prepare|game|servers|preview)|places(\/.*)?|preview(\.js)?|preview-lib\/.*)$/;

function localBrowserOrigin(req) {
  if (viaPublicSite(req)) return req.headers.origin === PUBLIC_ORIGIN ? PUBLIC_ORIGIN : null;
  if (viaOwnSite(req)) return req.headers.origin === OWN_SITE ? OWN_SITE : null;
  const port = req.socket.localPort;
  const origin = req.headers.origin;
  if (origin === `http://localhost:${port}` || origin === `http://127.0.0.1:${port}`) {
    return origin === `http://${req.headers.host}` ? origin : null;
  }
  if (LAN && origin && origin === `http://${req.headers.host}` && /^[\w.-]+:\d+$|^\[[0-9a-f:]+\]:\d+$/i.test(req.headers.host ?? "")) return origin;
  return null;
}

/** This PC's LAN addresses (IPv4), for the start banner. */
async function lanAddresses() {
  const { networkInterfaces } = await import("node:os");
  return Object.values(networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a.address);
}

function authorizeRna(req, url) {
  const token = url.searchParams.get("token");
  const session = rnaTokens.get(token);
  if (!session || session.origin !== localBrowserOrigin(req)) return false;
  rnaTokens.delete(token);
  return session.expiresAt > Date.now();
}

// The site around the game: accounts, catalog, avatar editor, games (portal.mjs).
const portal = createPortal({ send, sendJson, serveFile, siteOrigin,
  // For profiles: how the viewer relates to an account, its friends, and whether it is in a game.
  social: (me, id) => ({ relation: friends.status(me, id), count: friends.count(id), friends: friends.listFor(id), presence: inGame.get(Number(id)) ?? null }) });
// Who is in a game on this server (friends' presence, 4.5).
const inGame = new Map(); // userId -> { placeId, gameId }
// Accounts the public site vouched for as verified adults (a join to an 18+
// game with adultOk), until it says the mark was taken away.
const adultVouched = new Set();
/** Takes players out of 18+ games when the site doesn't vouch for them (a game newly marked 18+, a mark taken away). */
function sweepAdultGames(places = adultPlaces()) {
  let removed = 0;
  for (const [userId, game] of inGame) {
    if (places.has(Number(game.placeId)) && !adultVouched.has(Number(userId)) && kickPlayer(userId, ADULT_ONLY_MESSAGE)) removed++;
  }
  return removed;
}
const friends = createFriends({
  namesOf: (id) => portal.namesOf(id),
  presenceOf: (id) => inGame.get(Number(id)) ?? null,
  onChange: (ids, change) => friendChanged?.(ids, change)
});
// In-game notices (4.6): every game on this server tells its players.
const friendChanged = (ids, change) => { host?.friendNotify(change); pool?.broadcast({ type: "friend", change }); };
// Private servers' end (server key -> ms): from each join's claim, and from the site when one is renewed (/__game/private). When it
// passes, everyone in it is taken out, so a server number handed to its next owner starts empty.
const privateUntil = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [key, until] of privateUntil) {
    if (until > now) continue;
    privateUntil.delete(key);
    for (const [userId, game] of inGame) if (String(game.server) === key) kickPlayer(userId, "This private server has expired.");
  }
}, 30_000).unref();
/** Ends a player's session (a ban): in this process, or in the game server's own. */
function kickPlayer(userId, reason) {
  const join = activeJoins.get(Number(userId));
  if (join?.worker) return pool.send(join.worker, { type: "kick", userId: Number(userId), reason });
  return host?.kickPlayer(userId, reason) ?? false;
}

/** The request's URL, or null for one that can't be parsed (a Host header such as "a b" must not crash the server). */
function urlOf(req) {
  try { return new URL((req.url || "/").replace(/^\/{2,}/, "/"), `http://${req.headers.host || "localhost"}`); } catch { return null; }
}
// Pages on this PC are reached as localhost (or, with LAN=1, by this PC's address). A request with
// another Host (DNS rebinding: a web page that points its own name at 127.0.0.1) or a write with
// another site's Origin (a page in this PC's browser posting to localhost) is refused.
function foreignRequest(req) {
  if (viaPublicSite(req)) return false;
  const host = String(req.headers.host ?? "");
  if (viaOwnSite(req)) return Boolean(req.headers.origin && req.headers.origin !== OWN_SITE && req.method !== "GET" && req.method !== "HEAD");
  if (!LAN && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return true;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}` && req.method !== "GET" && req.method !== "HEAD") return true;
  return false;
}

const server = createServer(async (req, res) => {
  // "//v1/..." (Roblox builds some URLs with a doubled slash) is a path here, not a host.
  const url = urlOf(req);
  if (!url) { res.writeHead(400, { Connection: "close" }); return void res.end("Bad request"); }
  if (foreignRequest(req)) { res.writeHead(403, { Connection: "close" }); return void res.end("Open this server at http://localhost."); }
  const path = url.pathname;

  try {
    // The public site: only its Worker may come in through Cloudflare, and
    // host tools stay on this PC.
    if (PUBLIC_ORIGIN && throughCloudflare(req) && !viaPublicSite(req)) return send(res, 403, "Open this server through its site.");
    if (fromOutside(req) && HOST_ONLY.test(path)) return sendJson(res, 403, { error: "Only on the host's PC." });
    if (fromOutside(req) && path === "/api/log") return sendJson(res, 200, { total: 0, entries: [] });
    // The site's friends changed: tell players in game (RemoteFriendRequestSignal, FriendStatusChanged).
    if (viaPublicSite(req) && path === "/__game/friend-event" && req.method === "POST") {
      const entry = await tap(req, url);
      try { const body = JSON.parse(entry.body || "{}"); for (const change of Array.isArray(body) ? body.slice(0, 500) : [body]) friendChanged(null, change); } catch {}
      return sendJson(res, 200, { ok: true });
    }
    // The site banned someone who is in a game (5.15): their session ends.
    if (viaPublicSite(req) && path === "/__game/kick" && req.method === "POST") {
      const entry = await tap(req, url);
      let body = {};
      try { body = JSON.parse(entry.body || "{}"); } catch {}
      return sendJson(res, 200, { ok: true, removed: Boolean(kickPlayer(body.userId, body.reason)) });
    }
    // The loading screen (client/web/boot.js): is the server it joined still starting? { ready }
    if (path === "/api/server-ready" && req.method === "GET") {
      const key = String(url.searchParams.get("server") ?? "");
      if (!/^\d+(?::\d{1,2})?$/.test(key)) return sendJson(res, 400, { error: "bad server" });
      return sendJson(res, 200, { ready: !GAME_PROCESSES || pool.isUp(key) });
    }
    // A private server was bought, renewed or ended on the site (website/src/private.js): { server: "1:50", until }.
    if (viaPublicSite(req) && path === "/__game/private" && req.method === "POST") {
      const entry = await tap(req, url);
      let body = {};
      try { body = JSON.parse(entry.body || "{}"); } catch {}
      const key = /^\d+:\d{2}$/.test(String(body.server ?? "")) && Number(String(body.server).split(":")[1]) >= PRIVATE_FIRST ? String(body.server) : null;
      if (key && Number.isFinite(Number(body.until))) privateUntil.set(key, Number(body.until));
      return sendJson(res, 200, { ok: Boolean(key) });
    }
    // The play page asks whether it may start (client/web/boot.js): 18+ games are joined on the public site only.
    if (!viaPublicSite(req) && /^\/api\/age\/place\/\d+$/.test(path)) {
      const placeId = Number(path.split("/").pop());
      const adult = adultPlaces().has(placeId);
      return sendJson(res, 200, { adult, allowed: !adult, local: true, memoryPages: memoryPagesFor(placeId), textureMB: textureBudgetFor(placeId) });
    }
    // The site's 18+ games changed, or an account's age check was taken away (website/src/age.js).
    if (viaPublicSite(req) && path === "/__game/adult" && req.method === "POST") {
      const entry = await tap(req, url);
      let body = {};
      try { body = JSON.parse(entry.body || "{}"); } catch {}
      const places = Array.isArray(body.placeIds) ? setAdultPlaces(body.placeIds) : adultPlaces();
      if (Number(body.revoked)) adultVouched.delete(Number(body.revoked));
      return sendJson(res, 200, { ok: true, adult: [...places], removed: sweepAdultGames(places) });
    }
    if (await portal.handle(req, res, url)) return;

    // ---- friends (4.5, 4.6) -----------------------------------------------
    // Roblox's friends and presence APIs for the client's UI, and the
    // portal's /api/friends; the account is the signed-in one (rps cookie).
    if (/^\/v1\/(users\/\d+\/(friends|request-friendship|accept-friend-request|decline-friend-request|unfriend)|my\/friends|user\/friend-requests|presence\/users)/.test(path)) {
      const entry = req.method === "POST" ? await tap(req, url) : null;
      let body = {};
      try { body = JSON.parse(entry?.body || "{}"); } catch {}
      const answer = friends.api(req.method, path, url, body, portal.accountFor(req)?.id ?? null);
      if (process.env.FRIENDS_LOG) console.log(`[friends] ${req.method} ${path}${url.search} -> ${answer?.[0] ?? "unhandled"}${process.env.FRIENDS_LOG === "2" ? " " + JSON.stringify(answer?.[1]) : ""}`);
      if (answer) return sendJson(res, answer[0], answer[1]);
    }
    if (path.startsWith("/api/friends")) {
      const me = portal.accountFor(req);
      if (!me) return sendJson(res, 401, { error: "Sign in first." });
      if (req.method !== "GET" && req.headers.origin && req.headers.origin !== siteOrigin(req)) return sendJson(res, 403, { error: "wrong origin" });
      if (path === "/api/friends" && req.method === "GET") return sendJson(res, 200, friends.overview(me.id));
      const action = /^\/api\/friends\/(request|accept|decline|cancel|unfriend)$/.exec(path);
      if (action && req.method === "POST") {
        const entry = await tap(req, url);
        let body = {};
        try { body = JSON.parse(entry?.body || "{}"); } catch {}
        let target = Number(body.userId);
        if (!target && body.username) target = portal.idOfName(String(body.username)) ?? 0;
        if (!target) return sendJson(res, 404, { error: "No player with that username on this server." });
        const result = friends[action[1]](me.id, target);
        if (result.error) return sendJson(res, result.code ?? 400, { error: result.error });
        return sendJson(res, 200, friends.overview(me.id));
      }
    }
    // Games run at /play/<placeId> (the page puts ?placeId= in place for the
    // engine while it starts; /?placeId=N still works).
    if (/^\/play\/\d+\/?$/.test(path)) {
      return (await serveFile(req, res, join(PUBLIC, "index.html"))) || send(res, 404, "missing shell");
    }
    // The light client (client/experimental/, bundled by `node client/experimental/build.mjs`).
    if (/^\/lite\/\d+\/?$/.test(path)) return (await serveFile(req, res, join(PUBLIC, "lite", "index.html"), { isolated: false })) || send(res, 404, "missing page");
    if (path === "/lite/app.js") return (await serveFile(req, res, join(PUBLIC, "lite", "app.js"))) || send(res, 404, "run node client/experimental/build.mjs");
    if (/^\/lite\/(m|sky|fx)\/[\w-]+\.webp$/.test(path)) return (await serveFile(req, res, join(PUBLIC, path.slice(1)))) || send(res, 404, "missing file");
    if (/^\/lite\/(luau\.wasm|prelude\.luauc|api\.json|vorbis\.js|physics\.js|physics\.wasm|badge\.ttf)$/.test(path)) return (await serveFile(req, res, join(PUBLIC, path.slice(1)))) || send(res, 404, "missing file");
    // The portal is the home page. Without the engine's isolation headers
    // (as website/src/index.js portalPage): leaving a game for it then
    // opens a new browser process and the game's one (its 1+ GB) closes.
    // With them, the browser reused the game's process and kept ~1.1 GB.
    if ((path === "/" && !url.searchParams.has("placeId")) || path === "/home") {
      return (await serveFile(req, res, join(SITE_PUBLIC, "portal", "index.html"), { isolated: false })) || send(res, 404, "missing portal");
    }
    const previewFile = PREVIEW_FILES.get(path);
    if (previewFile) {
      return (await serveFile(req, res, previewFile)) || send(res, 404, "Missing preview file");
    }
    if (path === "/api/preview") {
      const name = url.searchParams.get("place");
      if (!name || !/\.rbxlx?$/i.test(name) || !(await listPlaces()).includes(name)) {
        return sendJson(res, 404, { error: "Choose a place file from vendor/places." });
      }
      const buffer = await readFile(join(PLACES, name));
      try {
        return sendJson(res, 200, { name, ...(await readPlacePreview(buffer)) });
      } catch (error) {
        console.error("[preview]", error);
        return sendJson(res, 422, { error: "This place could not be read or has no supported visible parts." });
      }
    }

    // ---- shell -------------------------------------------------------
    if (path === "/" || path === "/index.html") {
      return (await serveFile(req, res, join(PUBLIC, "index.html"))) || send(res, 404, "missing shell");
    }
    // Reggie's Client top bar over the game (client/web/topbar.js).
    if (path === "/topbar.js") {
      return (await serveFile(req, res, join(PUBLIC, "topbar.js"))) || send(res, 404, "missing top bar script");
    }
    if (path === "/local-look.js") {
      const manifest = await readManifest();
      if (manifest?.upload !== "version-1ef59424f70d4932") {
        return send(res, 200, "", { "Content-Type": "text/javascript; charset=utf-8" });
      }
      return (await serveFile(req, res, join(PUBLIC, "local-look.js"))) || send(res, 404, "missing camera script");
    }
    if (path === "/boot.js") {
      return (await serveFile(req, res, join(PUBLIC, "boot.js"))) || send(res, 404, "missing boot");
    }
    if (path === "/local-urls.js") {
      return (await serveFile(req, res, LOCAL_URLS)) || send(res, 404, "missing local URL rewrite");
    }
    if (path === "/manifest.json" || path === "/sw.js" || path === "/install.js") {
      return (await serveFile(req, res, join(PUBLIC, path.slice(1)))) || send(res, 404, "missing " + path);
    }
    if (path === "/integrity.js") {
      return (await serveFile(req, res, join(PUBLIC, "integrity.js"))) || send(res, 404, "missing integrity");
    }
    if (path === "/diag.js") {
      return (await serveFile(req, res, join(PUBLIC, "diag.js"))) || send(res, 404, "missing diag");
    }
    if (path === "/wt-polyfill.js") {
      return (await serveFile(req, res, join(PUBLIC, "wt-polyfill.js"))) || send(res, 404, "missing wt-polyfill");
    }

    // ---- engine + assets ---------------------------------------------
    if (path === "/stub.js") {
      return (await serveFile(req, res, join(VENDOR, "stub.js"))) || send(res, 404, "run npm run mirror");
    }
    if (path.startsWith("/webclient/")) {
      const localPlacesPrefix = "/webclient/content/places/local/";
      if (path.startsWith(localPlacesPrefix)) {
        const name = decodeURIComponent(path.slice(localPlacesPrefix.length));
        if (/\.rbxlx?$/i.test(name) && (await listPlaces()).includes(name) &&
            await serveFile(req, res, join(PLACES, name))) return;
        return send(res, 404, "no such local place");
      }
      if (path === "/webclient/WebClient.fsindex.txt") {
        const index = await readFile(join(WC, "WebClient.fsindex.txt"), "utf8");
        const names = (await listPlaces()).filter(name => /\.rbxlx?$/i.test(name) && !/[\t\r\n]/.test(name));
        const rows = await Promise.all(names.map(async name => {
          const info = await stat(join(PLACES, name));
          return info.isFile() ? `0\t/content/places/local/${name}\t${info.size}\n` : "";
        }));
        return send(res, 200, index + rows.join(""), { "Content-Type": "text/plain; charset=utf-8" });
      }
      const file = safeJoin(WC, path.slice("/webclient".length));
      // Roblox's player script sends the tab to about:blank when you leave a
      // game or cancel loading; send it to this server's Games page instead.
      if (file && file.endsWith("WasmPlayer.js")) {
        try {
          // Leaving goes to the Games page; with the growable glue the memory starts small (gameserver/webclient-patch.mjs).
          const source = servedPlayer(WC);
          return send(res, 200, source, { "Content-Type": "text/javascript; charset=utf-8", "Content-Length": Buffer.byteLength(source) });
        } catch {
          /* fall through to 404 */
        }
      }
      if (file && file.endsWith("WebClient.js")) {
        try {
          // The growable-memory glue when there is one.
          if ((await stat(file)).isFile()) return await serveEngineJs(req, res, engineGlueFile(WC));
        } catch {
          /* fall through to 404 */
        }
      }
      if (file && file.endsWith("WebClient.wasm") && (PATCH_BYTECODE_TABLE || TRUST_DOMAIN_PATCH)) {
        const patched = await patchedEngineWasm(file).catch(() => null);
        if (patched) {
          // The file as it is on disk, with the patched bytes put in on the way.
          res.writeHead(200, baseHeaders({ "Content-Type": "application/wasm", "Content-Length": patched.size }));
          let position = 0;
          const stream = createReadStream(file);
          stream.on("data", (chunk) => {
            for (const { at, bytes } of patched.changes) {
              const from = Math.max(at, position), to = Math.min(at + bytes.length, position + chunk.length);
              if (from < to) bytes.copy(chunk, from - position, from - at, to - at);
            }
            position += chunk.length;
            if (!res.write(chunk)) { stream.pause(); res.once("drain", () => stream.resume()); }
          });
          stream.on("end", () => res.end());
          stream.on("error", () => res.destroy());
          res.on("close", () => stream.destroy());
          return;
        }
      }
      if (file && (await serveFile(req, res, file))) return;
      await tap(req, url);
      return send(res, 404, `not mirrored: ${path}`);
    }

    // ---- places ------------------------------------------------------
    if (path === "/places" || path === "/places/") {
      return sendJson(res, 200, { places: await listPlaces() });
    }
    if (path.startsWith("/places/")) {
      const file = safeJoin(PLACES, path.slice("/places".length));
      if (file && (await serveFile(req, res, file))) return;
      return send(res, 404, "no such place");
    }

    // ---- local control API ------------------------------------------
    if (path === "/api/settings/WebClientApp") {
      const manifest = await readManifest();
      if (manifest?.upload === "version-1ef59424f70d4932") {
        try {
          const settings = JSON.parse(readFileSync(join(VENDOR, "client-settings", "application-WebClientApp.json"), "utf8"));
          // Local overrides (gameserver/fixtures/flag-overrides.json): flags
          // whose stock value needs a Roblox service this server does not have.
          const overrides = JSON.parse(readFileSync(join(ROOT, "gameserver", "fixtures", "flag-overrides.json"), "utf8"));
          // ?topbar=roblox on the play page: Roblox's own new top bar (Chrome)
          // instead of the classic one under client/web/topbar.js.
          if (url.searchParams.get("topbar") === "roblox") delete overrides.FFlagEnableInGameMenuChrome;
          Object.assign(settings.applicationSettings, overrides);
          // FLAG_OVERRIDES=Name=Value,Name2=Value2: more overrides for one run (experiments).
          for (const pair of (process.env.FLAG_OVERRIDES ?? "").split(",").filter((x) => x.includes("="))) {
            const [name, ...value] = pair.split("=");
            settings.applicationSettings[name.trim()] = value.join("=").trim();
          }
          return sendJson(res, 200, settings);
        } catch {}
      }
      return send(res, 404, "No settings snapshot for this engine");
    }
    // Host Online asks the server to close cleanly (this PC only).
    if (path === "/api/shutdown" && req.method === "POST") {
      const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
      if (!local || throughCloudflare(req) || fromOutside(req) || req.headers["x-forwarded-for"]) return send(res, 403, "This PC only.");
      sendJson(res, 200, { ok: true });
      void shutdownAll().then(() => process.exit(0));
      return;
    }
    if (path === "/api/state") {
      const manifest = await readManifest();
      return sendJson(res, 200, {
        manifest,
        places: await listPlaces(),
        tap: TAP,
        port: PORT,
        endpoints: {
          placeLauncher: "/Game/PlaceLauncher.ashx",
          joinGameInstance: "/v1/join-game-instance",
          authenticated: "/v1/users/authenticated"
        }
      });
    }
    if (path === "/api/log") {
      const since = Number(url.searchParams.get("since") || 0);
      const first = logTotal - RING.length;
      const offset = Number.isSafeInteger(since) && since <= logTotal ? Math.max(0, since - first) : 0;
      return sendJson(res, 200, { total: logTotal, entries: RING.slice(offset) });
    }
    // Friends (3.8): /join opens whatever game this server is running.
    if (path === "/join") {
      const placeId = Number(url.searchParams.get("placeId")) || host?.latestPlace?.placeId || 1818;
      res.writeHead(302, { Location: `/play/${placeId}` });
      return res.end();
    }
    // Loads a place without a client (encoder report, warm start).
    if (path === "/api/prepare") {
      const placeId = Number(url.searchParams.get("placeId") ?? 1818);
      try {
        const manifest = await readManifest();
        const prepared = await preparePlace(placeId, manifest?.upload);
        return sendJson(res, prepared ? 200 : 404, prepared ? { placeId, summary: prepared.summary } : { error: "unknown place" });
      } catch (error) {
        return sendJson(res, 500, { error: error.message });
      }
    }
    // The game servers' processes: players, memory, the movement relay's counters.
    if (path === "/api/servers") {
      if (url.searchParams.get("gc") === "1" && pool) { pool.broadcast({ type: "gc" }); await new Promise((resolve) => setTimeout(resolve, 4000)); }
      return sendJson(res, 200, { processes: GAME_PROCESSES, servers: pool?.list() ?? [], lastJoinAt });
    }
    if (path === "/api/game") {
      // With a process per server, the games (and their figures) are in those processes (/api/servers).
      const GAME = host?.game, serverRuntime = host?.serverRuntime, latestPlace = host?.latestPlace;
      const clientScriptReport = host ? (await import("./gameserver/script-codec.mjs")).clientScriptReport : new Map();
      if (!host && pool) {
        // The game processes' own figures: a process that answers "report"
        // (the Rust game server) sends its stats at once; the latest stats of
        // the most recently active one stand for the game.
        pool.broadcast({ type: "report" });
        await new Promise((r) => setTimeout(r, 300));
        const latest = pool.list().filter((w) => w.serverScripts || w.physics).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0] ?? {};
        return sendJson(res, 200, { port: null, connected: false, rnaSessions: [], stats: null, serverScripts: latest.serverScripts ?? null, clientScripts: [],
          place: latest.place ?? null, assets: { served: ASSETS.stats.served, missing: ASSETS.stats.missing, missingIds: [...ASSETS.stats.missingIds].slice(0, 200) },
          physics: latest.physics ?? null, physicsCounts: latest.physicsCounts ?? null, touch: latest.touch ?? null, lines: [] });
      }
      return sendJson(res, 200, {
        port: GAME?.port ?? null,
        connected: GAME?.server?.connected ?? false,
        rnaSessions: Array.from(GAME?.sessions ?? [], session => ({
          id: session.id,
          openStreams: session.streams.size,
          bytesIn: session.bytesIn,
          datagramsIn: session.datagramsIn,
          game: session.game
        })),
        stats: GAME?.server?.stats ?? null,
        serverScripts: serverRuntime ? { ...serverRuntime.stats, changes: serverRuntime.model.changes.length } : null,
        // Client scripts and the bytecode size check (SCRIPT_SOURCE=compiled).
        clientScripts: [...clientScriptReport.values()],
        // Latest character position decoded from client physics (task 1.11).
        place: latestPlace ? { placeId: latestPlace.placeId, file: latestPlace.summary.file } : null,
        assets: { served: ASSETS.stats.served, missing: ASSETS.stats.missing, missingIds: [...ASSETS.stats.missingIds].slice(0, 200) },
        physics: latestPlace?.lastPhysics ?? null,
        physicsCounts: latestPlace?.physicsCounts ?? null,
        touch: latestPlace?.touchStats ?? null,
        lines: GAME?.lines?.slice(-40) ?? []
      });
    }
    if (path === "/api/rna/token") {
      if (req.method !== "POST") return send(res, 405, "Use POST", { Allow: "POST" });
      const origin = localBrowserOrigin(req);
      if (!origin) return send(res, 403, "Loopback origin required");
      const now = Date.now();
      for (const [token, session] of rnaTokens) {
        if (session.expiresAt > now) break;
        rnaTokens.delete(token);
      }
      if (rnaTokens.size >= 256) return send(res, 429, "Too many pending sessions");
      const token = randomBytes(32).toString("base64url");
      const expiresAt = now + RNA_TOKEN_TTL_MS;
      rnaTokens.set(token, { origin, expiresAt });
      return send(res, 200, JSON.stringify({ token, expiresAt }), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      });
    }
    if (path === "/api/join") {
      for (const key of ["status", "mode", "transport"]) {
        const value = url.searchParams.get(key);
        if (value !== null) JOIN[key] = key === "status" ? Number(value) : value;
      }
      return sendJson(res, 200, JOIN);
    }
    if (path === "/api/log/clear" && req.method === "POST") {
      RING.length = 0;
      await writeFile(LOG_FILE, "").catch(() => {});
      return sendJson(res, 200, { ok: true });
    }

    // ---- platform policies (CoreGui) -------------------------------
    // The client's own UI (top bar, menu, chat window) reads these. Answers
    // are a stock session's (gameserver/fixtures/, taken from a capture,
    // the account id removed): without them every request 404s and the
    // client retried app-policy over a hundred times per session.
    {
      const fixture = (name) => JSON.parse(readFileSync(join(ROOT, "gameserver", "fixtures", `${name}.json`), "utf8"));
      if (path === "/guac-v2/v1/bundles/app-policy") return sendJson(res, 200, fixture("app-policy"));
      if (path === "/player-policy-service/v1/player-policy-client") return sendJson(res, 200, fixture("player-policy-client"));
      // Voice settings (voice.roblox.com/v1/settings). The play page sends every
      // host to this server without its name, so match the path alone.
      if (path === "/v1/settings" || path === "/voice/v1/settings") return sendJson(res, 200, fixture("voice-settings"));
      if (path === "/access-management/v1/feature-access") {
        const names = (url.searchParams.get("featureNames") ?? "").split(",").filter(Boolean);
        return sendJson(res, 200, { features: names.map((featureName) => ({ featureName,
          access: /^CurrentUserRequires|Restrict/i.test(featureName) ? "Denied" : "Granted", recourse: null, recourses: null, v2Recourses: null, shouldPrompt: false })) });
      }
      if (/^\/product-experimentation-platform\/v1\/projects\/\d+\/values$/.test(path) && req.method === "POST") {
        const entry = await tap(req, url);
        let wanted = {};
        try { wanted = JSON.parse(entry.body || "{}").layers ?? {}; } catch {}
        const { meta, layers } = fixture("experimentation");
        const answer = {};
        for (const [name, unit] of Object.entries(wanted)) {
          const unitValue = Number(Object.values(unit ?? {})[0]) || 1;
          answer[name] = layers[name] ? { ...layers[name], primaryUnitValue: unitValue }
            : { experimentName: null, isAudienceSpecified: false, isAudienceMember: null, segment: 0, experimentVariant: null,
              reassignedExperimentVariant: null, parameters: {}, primaryUnit: Object.keys(unit ?? {})[0] ?? "userid", primaryUnitValue: unitValue, holdoutGroupExperimentName: null };
        }
        return sendJson(res, 200, { layers: answer, ...meta, userAgent: req.headers["user-agent"] ?? "" });
      }
      // Fixed answers the stock client got for the rest of its UI lookups
      // (chat metadata, modal prompts, locales, language selection, ...).
      stockAnswers ??= Object.entries(fixture("stock-answers")).map(([pattern, body]) => [new RegExp(pattern), body]);
      for (const [pattern, body] of stockAnswers) if (pattern.test(path)) return sendJson(res, 200, body);
      // The player's own age/platform info for the in-experience UI. The
      // stock answer is signed by Roblox; nothing here checks the signature.
      if (path === "/player-hydration-service/v1/players/signed") {
        return sendJson(res, 200, { playerInfo: { lastPerformed: String(Date.now()), userId: "1", ageBracket: "Age18OrOver", gender: "Unknown",
          platform: "Computer", os: "Windows", isOriginalUser: true, originalAccountCreationTimestampMs: "1700000000000" }, signature: "" });
      }
      // Telemetry: accepted and dropped, as Roblox does (200/202, no body).
      if (path === "/pe" && req.method === "GET") return send(res, 202, "");
      if (req.method === "POST" && (/^\/(client|timespent)\/pbe$/.test(path) || path === "/experience-signals-ingest/public/v1/events/single"
        || /^\/v1\.\d\/(Counters|SequenceStatistics)\//.test(path) || path === "/v1/traces")) return send(res, 200, "");
    }

    // A player's outfit, as avatar.roblox.com's avatar-fetch answers: what
    // Examine Avatar (Players:CreateHumanoidModelFromUserId) and the profile's
    // "Currently Wearing" build from. Accounts: their saved outfit; everyone
    // else: the default avatar.
    if (/^\/(v[12]\/avatar\/)?avatar-fetch\/?$/.test(path) || /^\/v1\/avatar-fetch\/?$/.test(path)) {
      await tap(req, url);
      sendJson(res, 200, avatarFetch(Number(url.searchParams.get("userId"))));
      return;
    }
    // Examine Avatar's item list: the outfit as a "look", then each item's catalog details.
    if (path === "/look-api/v1/looks/purchase-details" && req.method === "POST") {
      const entry = await tap(req, url);
      let body = {};
      try { body = JSON.parse(entry?.body || "{}"); } catch {}
      const items = (Array.isArray(body.assets) ? body.assets : []).filter((a) => Number(a?.id)).map((a) => lookItem(a.id, a.meta));
      return sendJson(res, 200, { look: { lookId: "0", lookType: "Avatar", name: "", items, totalPrice: 0, totalValue: 0 } });
    }
    if (path === "/v1/catalog/items/details" && req.method === "POST") {
      const entry = await tap(req, url);
      let body = {};
      try { body = JSON.parse(entry?.body || "{}"); } catch {}
      const items = (Array.isArray(body.items) ? body.items : []).filter((i) => Number(i?.id) && [1, "Asset"].includes(i.itemType ?? 1));
      return sendJson(res, 200, { data: items.map((i) => catalogDetails(i.id)) });
    }
    const catalogItem = /^\/v1\/catalog\/items\/(\d+)\/details$/.exec(path);
    if (catalogItem) return sendJson(res, 200, catalogDetails(catalogItem[1]));
    // Player names for the client's UI (top bar, player list, chat): every
    // joined identity, as Roblox's user-profile-api answers. Without it the
    // client asked several times a second and got 404s.
    if (path === "/user-profile-api/v1/user/profiles/get-profiles" && req.method === "POST") {
      const entry = await tap(req, url);
      let body = {};
      try { body = JSON.parse(entry.body || "{}"); } catch {}
      if (body.includePlatformProfile) return sendJson(res, 200, { profileDetails: [], errors: [] });
      const profileDetails = (body.userIds ?? []).map((raw) => {
        const userId = Number(raw);
        // Accounts by their current names (4.7), then guests seen in game.
        const names = portal.namesOf(userId);
        const name = names?.name ?? knownNames.get(userId) ?? (userId === 1 ? "local" : `Player${userId}`);
        // The verified mark is part of the shown name (local-character.mjs VERIFIED_MARK).
        const displayName = `${names?.displayName ?? name}${VERIFY_EVERYONE ? " \uE000" : ""}`;
        return { userId, names: { alias: null, username: name, displayName, contactName: null, combinedName: displayName, inExperienceCombinedName: displayName },
          isVerified: VERIFY_EVERYONE, hasRobloxSubscription: false };
      });
      return sendJson(res, 200, { profileDetails, errors: [] });
    }
    // A player's profile (the menu's People page, "View profile"), in the
    // shape apis.roblox.com's profile-platform-api answers: the header (names,
    // friend count, friend status with the viewer) and what they're wearing.
    if (path === "/profile-platform-api/v1/profiles/get" && req.method === "POST") {
      const entry = await tap(req, url);
      let body = {};
      try { body = JSON.parse(entry.body || "{}"); } catch {}
      const userId = Number(body.profileId);
      if (body.profileType !== "User" || !userId) return sendJson(res, 400, { errors: [{ code: 0, message: "Only player profiles are here." }] });
      const names = portal.namesOf(userId);
      const username = names?.name ?? knownNames.get(userId) ?? (userId === 1 ? "local" : `Player${userId}`);
      const displayName = names?.displayName ?? username;
      const viewer = portal.accountFor(req)?.id ?? null;
      const relation = viewer && viewer !== userId ? friends.status(viewer, userId) : "None";
      const all = {
        UserProfileHeader: {
          userId, isPremium: false, isVerified: VERIFY_EVERYONE, isRobloxAdmin: false,
          counts: { friendsCount: friends.count(userId), followersCount: 0, followingsCount: 0, mutualFriendsCount: 0,
            isFriendsCountEnabled: true, isFollowersCountEnabled: false, isFollowingsCountEnabled: false, isMutualFriendsCountEnabled: false },
          names: { primaryName: displayName, username, displayName },
          school: null, contextualInformation: { context: "None" }, editName: null,
          viewerRelationship: { friendshipStatus: relation === "NotFriends" ? "None" : relation, trustedFriendStatus: "NotEligible" }
        },
        Actions: { buttons: viewer && viewer !== userId && relation === "NotFriends" ? [{ type: "AddFriend" }] : [], contextual: [] },
        CurrentlyWearing: { assets: avatarFetch(userId).assetAndAssetTypeIds.map((a) => ({ assetId: a.assetId, itemType: "Asset" })) }
      };
      const wanted = (Array.isArray(body.components) ? body.components : []).map((c) => c?.component).filter((name) => all[name]);
      const ordering = (wanted.length ? wanted : Object.keys(all));
      return sendJson(res, 200, { profileType: "User", profileId: String(userId), componentOrdering: ordering,
        components: Object.fromEntries(ordering.map((name) => [name, all[name]])), onlyEssentialComponents: body.onlyEssentialComponents ?? null,
        gracefulDegradationEnabled: false });
    }
    // Who a player is wearing (avatar.roblox.com).
    const wearing = /^\/v1\/users\/(\d+)\/currently-wearing$/.exec(path);
    if (wearing) return sendJson(res, 200, { assetIds: avatarFetch(Number(wearing[1])).assetAndAssetTypeIds.map((a) => a.assetId) });

    // ---- identity shim ----------------------------------------------
    if (path === "/v1/users/authenticated") {
      return sendJson(res, 200, { id: 1, name: "local", displayName: "local" });
    }
    if (path === "/v1/locales/user-localization-locus-supported-locales") {
      return sendJson(res, 200, {
        generalExperience: { locale: "en_us" },
        ugc: { locale: "en_us" }
      });
    }

    // ---- join surface ------------------------------------------------
    // The join script is built from the field names the engine actually reads
    // (see gameserver/join.mjs). JOIN.mode/status switch the response shape
    // while mapping the contract against a live client.
    if (path === "/v1/join-game") {
      const joinReply = {
        status: JOIN.status,
        mode: JOIN.mode === "url" || JOIN.mode === "string" ? JOIN.mode : "inline",
        transport: JOIN.transport
      };
      const entry = await tap(req, url, { joinReply });
      let placeId = 1818;
      try {
        placeId = JSON.parse(entry.body || "{}").placeId ?? placeId;
      } catch {}
      // A place id is a whole number of a game this PC has: not "1234:2" (which skipped the 18+
      // check and the server limits and still started that game's server), not a made-up id
      // (each one would start a game process).
      placeId = Number(placeId);
      if (!Number.isSafeInteger(placeId) || placeId <= 0) return sendJson(res, 400, { error: "That is not a game id." });
      if (!knownPlaceIds().has(placeId)) return sendJson(res, 404, { error: "There is no such game on this server." });
      const origin = localBrowserOrigin(req);
      const localRnaJoin = req.method === "POST" && origin && joinReply.status === 2 &&
        joinReply.transport === "rna" && joinReply.mode !== "url";
      // The public site says who is joining (its account and outfit), or a guest.
      let sitePlayer = null;
      if (viaPublicSite(req) && req.headers["x-reggie-player"]) {
        try { sitePlayer = JSON.parse(Buffer.from(String(req.headers["x-reggie-player"]), "base64url").toString("utf8")); } catch {}
      }
      // The same site account again: its client asked twice (the PC was still fetching its outfit
      // from the site), or it rejoined before its last session ended. It takes its own identity
      // back, as on Roblox (a session of it still in a game is closed): it used to become a
      // guest ("Player2"), its pending join and old session holding the account's id.
      if (localRnaJoin && sitePlayer && Number(sitePlayer.userId) > 0 && identitiesInUse.has(Number(sitePlayer.userId))) {
        const userId = Number(sitePlayer.userId);
        if (inGame.has(userId)) kickPlayer(userId, "You joined from another window.");
        identitiesInUse.delete(userId);
      }
      // 18+ games (gameserver/adult-places.mjs): only as the account the
      // site vouches passed the age check, for this very place. Never from
      // the local network or this PC, never as a guest.
      const adultOnly = adultPlaces().has(Number(placeId));
      if (adultOnly) {
        const vouched = sitePlayer?.adultOk === true && Number(sitePlayer.userId) > 0 && Number(sitePlayer.placeId) === Number(placeId);
        if (!vouched) return sendJson(res, 403, { error: ADULT_ONLY_MESSAGE });
        if (identitiesInUse.has(Number(sitePlayer.userId))) return sendJson(res, 409, { error: "This account is already in a game. Try again in a moment." });
        adultVouched.add(Number(sitePlayer.userId));
      }
      // Signed in (portal): play as that account, in its outfit. Otherwise,
      // or when the account is already in a game, a guest identity.
      const account = localRnaJoin && !sitePlayer ? portal.accountFor(req) : null;
      let identity;
      if (localRnaJoin && sitePlayer && Number(sitePlayer.userId) && !identitiesInUse.has(Number(sitePlayer.userId))) {
        identitiesInUse.add(Number(sitePlayer.userId));
        await fetchSiteAssets(sitePlayer.avatar).catch((error) => console.log(`[site] outfit: ${error.message}`));
        identity = { userId: Number(sitePlayer.userId), userName: String(sitePlayer.userName), displayName: String(sitePlayer.displayName || sitePlayer.userName),
          verified: Boolean(sitePlayer.verified), site: true,
          // The name tag's age (18 and over), gender and free use (the site passes that on only for a verified adult), checked again here (player-tags).
          tag: tagOf(sitePlayer.tag),
          avatar: sitePlayer.avatar?.assets?.length || Object.keys(sitePlayer.avatar?.bodyColor3s ?? {}).length ? sitePlayer.avatar : null };
      } else if (adultOnly) {
        return sendJson(res, 403, { error: ADULT_ONLY_MESSAGE });
      } else if (account && !identitiesInUse.has(account.id)) {
        identitiesInUse.add(account.id);
        identity = { userId: account.id, userName: account.name, displayName: account.displayName || account.name, avatar: portal.avatarSpec(account.id), tag: { ...tagOf(account), freeUse: false } }; // (free use is a verified adult's setting on the site: not for a PC's own accounts)
      } else identity = localRnaJoin ? allocateIdentity() : { userId: GUEST_BASE + 1, userName: "local" };
      // VERIFY_EVERYONE=1 (testing): every player has the verified mark, as accounts verified on the site do.
      if (VERIFY_EVERYONE) identity.verified = true;
      // Which server of the place (5.18): the site says how many players one
      // takes (admin panel), or MAX_PLAYERS for every place on this PC.
      if (localRnaJoin) {
        const maxPlayers = Number(sitePlayer?.maxPlayers) || Number(process.env.MAX_PLAYERS) || 0;
        // The server picked on the site (the Worker's claim), or on this PC's own site (its cookie "reggie_server": "<placeId>|<server>").
        const cookieServer = /(?:^|;\s*)reggie_server=(\d+)(?:%7C|\|)(\d+(?::\d{1,2})?)/.exec(String(req.headers.cookie ?? ""));
        let wanted = sitePlayer?.server ?? (cookieServer && Number(cookieServer[1]) === placeId ? cookieServer[2] : null);
        // A server picked by its id on the game's page: only that very server (its random id changes when it restarts: the old one is gone).
        if (wanted && sitePlayer?.job && pool && pool.jobIdOf(String(wanted)) !== String(sitePlayer.job)) wanted = null;
        // A private server (the site checked the account may join it): its own server, whatever the place's server limit.
        const privateKey = sitePlayer?.private === true ? /^(\d+):(\d{2})$/.exec(String(sitePlayer.server ?? "")) : null;
        if (privateKey && Number(privateKey[1]) === placeId && Number(privateKey[2]) >= PRIVATE_FIRST) {
          const key = privateKey[0];
          if (Number(sitePlayer.privateUntil) > Date.now()) privateUntil.set(key, Number(sitePlayer.privateUntil));
          identity.server = maxPlayers > 0 && (serverLoads().get(key) ?? 0) >= maxPlayers ? null : key;
        } else identity.server = pickServer(placeId, maxPlayers, Number(sitePlayer?.maxServers) || Number(process.env.MAX_SERVERS) || 0, wanted);
        // Every server of the place is full: the client waits ("Waiting for
        // an available server") and asks again, as on Roblox, and gets in
        // when someone leaves.
        if (identity.server === null) {
          identitiesInUse.delete(identity.userId);
          return sendJson(res, 200, buildJoinResponse({ GameId: null }, { status: 0, message: `The server is full (${maxPlayers} players). Waiting for a free spot...` }));
        }
      }
      const ticket = localRnaJoin ? issueRnaJoinTicket(origin, placeId, identity) : undefined;
      if (ticket === null) { identitiesInUse.delete(identity.userId); return sendJson(res, 429, { error: "Too many pending RNA joins." }); }
      knownNames.set(identity.userId, identity.userName);
      const script = buildJoinScript({
        placeId,
        userId: identity.userId,
        userName: identity.userName,
        displayName: identity.displayName ?? identity.userName,
        // With a process per server, this number says which server the connection is for (/rna?port=).
        gamePort: GAME_PROCESSES && localRnaJoin ? pool.routeOf(identity.server ?? placeId) : GAME_PORT,
        httpBase: req.headers.host ? siteOrigin(req) : `http://localhost:${PORT}`,
        ticket,
        // The shim obtains its single-use WebSocket credential separately.
        netStackToken: localRnaJoin ? randomBytes(32).toString("base64url") : undefined,
        transport: joinReply.transport
      });
      // Its server still starting (a new process): the loading screen says so until it is up (client/web/boot.js asks /api/server-ready).
      const serverKey = String(identity.server ?? placeId);
      const booting = GAME_PROCESSES && localRnaJoin && !pool.isUp(serverKey);
      return send(res, 200, JSON.stringify(buildJoinResponse(script, joinReply)), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...(booting ? { "Set-Cookie": `reggie_boot=${encodeURIComponent(serverKey)}; Path=/; Max-Age=600; SameSite=Lax${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}` } : {})
      });
    }
    if (path === "/joinscript.json") {
      await tap(req, url);
      const placeId = Number(url.searchParams.get("placeId") || 1818);
      return sendJson(
        res,
        200,
        buildJoinScript({
          placeId,
          gamePort: GAME_PORT,
          httpBase: req.headers.host ? siteOrigin(req) : `http://localhost:${PORT}`,
          transport: JOIN.transport
        })
      );
    }
    if (path === "/Game/PlaceLauncher.ashx" || path.startsWith("/v1/join")) {
      const entry = await tap(req, url);
      return sendJson(res, 200, {
        note: "join request captured",
        placeId: url.searchParams.get("placeId"),
        request: entry,
        hint: "implement the join script for this shape in gameserver/join.mjs"
      });
    }

    // ---- game info and branding: every place shows as "Reggie's Client" by
    // reggie, with website/public/branding/ (BRAND_NAME / BRAND_CREATOR override).
    {
      const placeMatch = /^\/v2\/assets\/(\d+)\/details$/.exec(path);
      const item = placeMatch && portal.itemInfo(placeMatch[1]);
      if (item) {
        // A catalog item (Examine Avatar's item page): free, off sale.
        await tap(req, url);
        return sendJson(res, 200, {
          AssetId: Number(placeMatch[1]), ProductId: 0, Name: item.name, Description: item.description, AssetTypeId: item.assetTypeId,
          Creator: { Id: 1, Name: item.creator, CreatorType: "User", CreatorTargetId: 1, HasVerifiedBadge: true },
          IconImageAssetId: 0, Created: "2026-12-01T00:00:00Z", Updated: "2026-12-01T00:00:00Z", PriceInRobux: null, Sales: 0,
          IsNew: false, IsForSale: false, IsPublicDomain: false, IsLimited: false, IsLimitedUnique: false, Remaining: null,
          MinimumMembershipLevel: 0, ContentRatingTypeId: 0, SaleAvailabilityLocations: null, SaleLocation: null, CollectibleItemId: null
        });
      }
      if (placeMatch) {
        await tap(req, url);
        const placeId = Number(placeMatch[1]);
        const file = await placeFileFor(placeId).catch(() => null);
        const game = file ? basename(file).replace(/\.rbxlx?$/i, "").replace(/^.* - /, "") : "";
        return sendJson(res, 200, {
          AssetId: placeId, ProductId: 0, Name: BRAND.name, Description: game ? `Playing ${game} on ${BRAND.name}.` : BRAND.name,
          AssetTypeId: 9, Creator: { Id: 1, Name: BRAND.creator, CreatorType: "User", CreatorTargetId: 1, HasVerifiedBadge: false },
          IconImageAssetId: 0, Created: "2026-12-01T00:00:00Z", Updated: "2026-12-01T00:00:00Z", PriceInRobux: null, Sales: 0,
          IsNew: false, IsForSale: false, IsPublicDomain: false, IsLimited: false, IsLimitedUnique: false, Remaining: null,
          MinimumMembershipLevel: 0, ContentRatingTypeId: 0, SaleAvailabilityLocations: null, SaleLocation: null, CollectibleItemId: null
        });
      }
      const universeMatch = /^\/universes\/v1\/places\/(\d+)\/universe$/.exec(path);
      if (universeMatch) {
        await tap(req, url);
        return sendJson(res, 200, { universeId: Number(universeMatch[1]) });
      }
      if (path === "/v1/games/icons") {
        const ids = (url.searchParams.get("universeIds") ?? "").split(",").filter(Boolean);
        return sendJson(res, 200, { data: ids.map((id) => ({ targetId: Number(id), state: "Completed", imageUrl: BRAND.icon, version: "1" })) });
      }
      if (path === "/v1/games/multiget/thumbnails") {
        const ids = (url.searchParams.get("universeIds") ?? "").split(",").filter(Boolean);
        return sendJson(res, 200, { data: ids.map((id) => ({ universeId: Number(id), error: null,
          thumbnails: [{ targetId: Number(id), state: "Completed", imageUrl: BRAND.background, version: "1" }] })) });
      }
      // The engine's rbxthumb:// requests (the in-game loading screen's game thumbnail).
      if (path === "/v1/batch" && req.method === "POST") {
        const entry = await tap(req, url);
        let body = [];
        try { body = JSON.parse(entry?.body ?? "[]"); } catch {}
        return sendJson(res, 200, { data: (Array.isArray(body) ? body : []).map((r) => {
          const kind = PLAYER_THUMB_TYPES[r.type];
          return { requestId: r.requestId, errorCode: 0, errorMessage: "", targetId: r.targetId, state: "Completed",
            imageUrl: kind ? playerThumbUrl(r.targetId, kind)
              : /^(Asset|AssetThumbnail)$/.test(r.type) && portal.itemThumb(r.targetId) ? `https://tr.rbxcdn.com/180DAY-local-asset-${Number(r.targetId)}-0/420/420/Image/Png/noFilter`
              : BRAND.engineImage, version: "1" };
        }) });
      }
      // Player icons for games (Players:GetUserThumbnailAsync and friends).
      const userThumbs = { "/v1/users/avatar-headshot": "headshot", "/v1/users/avatar-bust": "headshot", "/v1/users/avatar": "avatar" };
      if (userThumbs[path]) {
        const ids = (url.searchParams.get("userIds") ?? "").split(",").map(Number).filter(Boolean);
        return sendJson(res, 200, { data: ids.map((id) => ({ targetId: id, state: "Completed", imageUrl: playerThumbUrl(id, userThumbs[path]), version: "1" })) });
      }
      // Thumbnail images (tr.rbxcdn.com URLs from the thumbnail answers).
      if (path.startsWith("/tr/180DAY-local-brand/")) {
        return (await serveFile(req, res, join(SITE_PUBLIC, "branding", "thumbnail.png"))) || send(res, 404, "missing branding file");
      }
      const itemImage = /^\/tr\/180DAY-local-asset-(\d+)-/.exec(path);
      if (itemImage) {
        const file = portal.itemThumb(Number(itemImage[1]));
        if (file && await serveFile(req, res, file)) return;
        return (await serveFile(req, res, join(SITE_PUBLIC, "branding", "thumbnail.png"))) || send(res, 404, "no item image");
      }
      const playerImage = /^\/tr\/180DAY-local-(headshot|avatar)-(\d+)-/.exec(path);
      if (playerImage) {
        const thumb = portal.playerThumb(Number(playerImage[2]), playerImage[1]);
        if (thumb && await serveFile(req, res, thumb.file)) return;
        return (await serveFile(req, res, join(SITE_PUBLIC, "branding", `default-${playerImage[1]}.png`))) || send(res, 404, "no player image");
      }
      if (path.startsWith("/branding/")) {
        const name = path.slice("/branding/".length);
        if (/^(reggie\/)?[\w.-]+$/.test(name)) {
          return (await serveFile(req, res, join(SITE_PUBLIC, "branding", ...name.split("/")))) || send(res, 404, "missing branding file");
        }
      }
    }

    // ---- asset delivery (3.1): from the local store (tools/assets/extract.mjs)
    if (/^\/v[123]\/assets\/batch$/.test(path) && req.method === "POST") {
      const entry = await tap(req, url);
      let body = null;
      try { body = JSON.parse(entry?.body ?? "null"); } catch {}
      const local = ASSETS.batch(body, path.slice(1, 3));
      // A local test: what this PC lacks, the site answers (its locations are /local-asset/<hash> as here; siteBlob gets the bytes).
      const lacking = (Array.isArray(local) ? local : local.assets ?? []).some((a) => a.errors);
      if (SITE_ASSETS && lacking) {
        const answer = await fromSite(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
        if (answer?.ok) return sendJson(res, 200, await answer.json());
      }
      return sendJson(res, 200, local);
    }
    if (path === "/v3/assets/prewarm") {
      await tap(req, url);
      return sendJson(res, 200, {});
    }
    if (path.startsWith("/local-asset/")) {
      // Streamed from disk: reading each asset whole (a player's join asks for
      // hundreds of MB of textures and meshes) left this process's memory in
      // fragments it could not give back (K.1b).
      const hash = path.slice("/local-asset/".length);
      const file = ASSETS.blobFile(hash) ?? await siteBlob(hash);
      if (!file) return send(res, 404, "asset not local");
      return sendStream(res, file, { "Content-Type": "application/octet-stream", "Cache-Control": "max-age=86400" });
    }
    if (path.startsWith("/assetdelivery/") || path.startsWith("/asset/") || path.startsWith("/v1/asset")) {
      await tap(req, url);
      const id = url.searchParams.get("id") ?? url.searchParams.get("ID");
      const file = id ? ASSETS.fileById(id) : url.searchParams.get("hash") ? ASSETS.blobFile(url.searchParams.get("hash")) : null;
      if (file) return sendStream(res, file, { "Content-Type": "application/octet-stream" });
      // A local test: straight from the site.
      if (SITE_ASSETS) {
        const answer = await fromSite(path + url.search).catch(() => null);
        if (answer?.ok) { res.writeHead(200, { "Content-Type": "application/octet-stream" }); return res.end(Buffer.from(await answer.arrayBuffer())); }
      }
      return send(res, 404, "asset not local");
    }

    // ---- everything else: record it, say so --------------------------
    await tap(req, url);
    if (TAP) {
      return sendJson(res, 200, { tapped: true, path, method: req.method });
    }
    return sendJson(res, 404, { tapped: true, path });
  } catch (err) {
    console.error("[server]", err);
    send(res, 500, "internal error");
  }
});

await mkdir(LOGS, { recursive: true });
await mkdir(PLACES, { recursive: true });

// The games run in this process unless each has its own (GAME_PROCESSES=1).
const hostModule = GAME_PROCESSES ? null : await import("./gameserver/game-host.mjs");
host = hostModule?.createGameHost({ root: ROOT, tickets: rnaJoinTickets, identitiesInUse, inGame, activeJoins, knownNames, toSite,
  fetchRoblox: (kind, key) => robloxFetcher.fetch(kind, key) }) ?? null;

// Join dumps (logs/joins) pile up one per join; keep the newest 20.
pruneJoinDumps(); setInterval(pruneJoinDumps, 3600e3).unref();
server.listen(PORT, HOST, async () => {
  const manifest = await readManifest();
  if (GAME_PROCESSES) {
    const { createServerPool } = await import("./gameserver/server-pool.mjs");
    pool = createServerPool({
      entry: fileURLToPath(new URL("./gameserver/game-worker.mjs", import.meta.url)),
      onJoined: (worker, m) => {
        const entry = rnaJoinTickets.get(m.ticket);
        rnaJoinTickets.delete(m.ticket);
        inGame.set(m.userId, { placeId: m.placeId, gameId: `local-${m.server}`, server: m.server });
        // The friends already in this game, told to the new player (and it to them) once its player is in the game: twice, as a player's
        // objects reach the others a little after the join. (Not for the site's players: this PC's list hasn't got their friends and would say
        // they have none; the site tells them itself, website/src/friends.js.)
        if (!entry?.site) for (const delay of [6000, 22000]) setTimeout(() => {
          const here = [...inGame].filter(([, g]) => g.server === m.server && g.placeId === m.placeId).map(([id]) => id);
          for (const change of friends.joinChanges(m.userId, here)) friendChanged(null, change);
        }, delay).unref();
        presenceNames.set(m.userId, { name: m.userName, displayName: entry?.displayName ?? m.userName });
        activeJoins.set(m.userId, { userName: m.userName, worker: m.server ?? worker.key });
        // Who is in which game, for the site (a Node.js game server's process tells it itself: game-host.mjs).
        if (worker.engine === "rust") toSite("/__host/presence", { userId: m.userId, online: true, placeId: Number(m.placeId), gameId: `local-${m.server}`,
          jobId: pool.jobIdOf(m.server ?? worker.key), name: m.userName, displayName: entry?.displayName ?? m.userName });
      },
      onLeft: (worker, m) => {
        // A session the same account replaced by joining again (above): the new one keeps its identity.
        if (m.stale) return;
        // Its new join is still on its way: that join keeps the identity.
        const rejoining = [...rnaJoinTickets.values()].some((e) => e.userId === m.userId);
        inGame.delete(m.userId); activeJoins.delete(m.userId);
        if (!rejoining) identitiesInUse.delete(m.userId);
        if (worker.engine === "rust") toSite("/__host/presence", { userId: m.userId, online: false });
      },
      onFetch: (kind, key) => robloxFetcher.fetch(kind, key),
      // Every chat message (the chat logger script prints them), to the public site's admin panel in small batches.
      onChat: (worker, entry) => chatToSite(entry),
      // Every player's FPS report (every 30 s), to the admin panel's FPS reports.
      onFps: (worker, entry) => fpsToSite(entry),
      onAgeGap: (worker, entry) => ageGapToSite(entry),
      onFlag: (worker, entry) => flagToSite(entry),
      onLag: (worker, entry) => lagToSite(entry),
      // A join for this server on its way: it isn't restarted under it.
      isBusy: (key) => [...rnaJoinTickets.values()].some((entry) => String(entry.server ?? entry.placeId) === String(key)),
      // A server's process ended with players in it: they are no longer in a game.
      onStopped: (worker) => {
        for (const userId of worker.players.keys()) {
          inGame.delete(userId); identitiesInUse.delete(userId); activeJoins.delete(userId);
          toSite("/__host/presence", { userId, online: false });
        }
      }
    });
    // Players' game connections: checked here, then passed to the server's process.
    server.on("upgrade", (req, socket, head) => {
      const refuse = (status) => { try { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); } catch {} };
      const url = urlOf(req);
      if (!url) return refuse("400 Bad Request");
      if (url.pathname !== "/rna") return refuse("404 Not Found");
      if (PUBLIC_ORIGIN && throughCloudflare(req) && !viaPublicSite(req)) return refuse("403 Forbidden");
      if (!authorizeRna(req, url)) return refuse("403 Forbidden");
      // Which server: the routing number from the join; an older page that
      // doesn't send one goes to the server of its origin's newest join.
      // The process that issued this player's join, even if a fresh server has taken over since.
      const worker = pool.workerOfRoute(url.searchParams.get("port"));
      if (worker) return void pool.proxy(worker, req, socket, head);
      let key = null;
      {
        const origin = localBrowserOrigin(req);
        const newest = [...rnaJoinTickets.values()].filter((entry) => entry.origin === origin).sort((a, b) => b.expiresAt - a.expiresAt)[0];
        key = newest ? String(newest.server ?? newest.placeId) : null;
      }
      if (!key) return refuse("404 Not Found");
      void pool.proxy(key, req, socket, head);
    });
  }
  console.log(`local client  http://localhost:${PORT}`);
  if (PUBLIC_ORIGIN) console.log(`public site   ${PUBLIC_ORIGIN}${PROXY_TOKEN ? "" : "  (no cloudflare-host-key.txt: the site can't reach this server)"}`);
  if (OWN_SITE) console.log(`own site      ${OWN_SITE}`);
  if (LAN) for (const address of await lanAddresses()) console.log(`LAN join      http://${address}:${PORT}/join   (friends: Join Friend.bat ${address})`);
  console.log(`engine        ${manifest ? manifest.upload : "NOT MIRRORED — run: npm run mirror"}`);
  console.log(`places        ${PLACES}`);
  console.log(`tap           ${TAP ? "echo 200 on unknown" : "log only"}`);

  // With a process per server, players' WebSockets are passed on above and
  // this process holds no game.
  if (host) {
    try {
      const game = await host.start({
        port: GAME_PORT,
        httpServer: server,
        authorizeRna,
        preparePlace: (placeId) => preparePlace(placeId, manifest?.upload),
        logPath: join(LOGS, "game.jsonl"),
        captureDir: join(LOGS, "rna"),
        onLog: (line) => console.log(line)
      });
      console.log(`game server   udp://127.0.0.1:${game.port}  rna ws://127.0.0.1:${PORT}/rna`);
    } catch (err) {
      console.error(`game server failed: ${err.message}`);
    }
  } else console.log(`game servers  one process each (gameserver/game-worker.mjs), rna ws://127.0.0.1:${PORT}/rna`);
  // PREPARE_PLACES=9000010,...: load these places and start their scripts
  // now, so the first player doesn't wait for it (a big place takes a while).
  for (const id of (process.env.PREPARE_PLACES ?? "").split(",").map(Number).filter(Boolean)) {
    const started = Date.now();
    try {
      const prepared = await preparePlace(id, manifest?.upload);
      await prepared?.runtime?.()?.scriptsStarted;
      await prepared?.warmed;
      console.log(`[place] ${id} ready for players in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      // A game server's own process reports its memory itself.
      if (hostModule) {
        hostModule.releaseMemory(`place ${id}`);
        if (process.env.MEMORY_REPORT) hostModule.memoryReport(id, prepared);
      }
      const stats = prepared?.runtime?.()?.rpcStats;
      if (stats) for (const [key, e] of [...stats].sort((a, b) => b[1].ms - a[1].ms).slice(0, 15)) console.log(`[rpc] ${key.padEnd(32)} ${String(e.n).padStart(7)} calls ${e.ms.toFixed(0).padStart(7)} ms ${(e.bytes / 1e6).toFixed(1)} MB`);
    } catch (error) { console.log(`[place] ${id} could not be prepared: ${error.message}`); }
  }
});
