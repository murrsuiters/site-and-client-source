// Builds the public site (website/src; deploy steps in website/README.md).
//
//   node website/tools/build.mjs [--local]
//
// Writes website/dist/cloudflare/:
//   worker.js        website/src bundled (esbuild), BIG_FILES filled in
//   rig.json         the client's R6 rig as JSON (the Worker can't read XML)
//   files.tsv        path, size, hash, source file, offset: every static asset
//   manifest.b64     gzip of "path<TAB>size[<TAB>hash]" lines, base64, for the
//                    upload session (engine files' hashes are derived, below)
//   headers.txt      the assets' _headers rules
//   gen/             files made here: the patched engine, WebClient.js with the
//                    page's URL rewrite, WasmPlayer.js, settings snapshots
//   local/           with --local: the assets as a folder, for wrangler dev
//
// Static assets: the pages and scripts (client/web/, without the host-only
// preview tool) and the engine (client/engine/webclient
// at its pinned version) with the files server.mjs serves changed: the
// patched WebClient.wasm, WebClient.js with client/web/local-urls.js and
// wt-polyfill.js in front, WasmPlayer.js leaving to the Games page. Files
// over Cloudflare's 25 MiB limit are pieces under /__big/.
//
// Asset hashes: engine files never change for a version, so theirs is
// sha256(SITE_VERSION, version, path, size), which the upload session
// recomputes from manifest.b64; every other file's is of its bytes.
import { engineGlueFile, servedPlayer } from "../../server/gameserver/webclient-patch.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as esbuild from "esbuild";
import { patchEngineWasm } from "../../server/gameserver/engine-patch.mjs";
import { parse } from "../../server/gameserver/rbx-binary.mjs";
import { toJson } from "../src/instances.js";
import { buildLite } from "../../client/experimental/build.mjs";
import { mimeOf } from "./mime.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WEBCLIENT = join(ROOT, "client", "engine", "webclient");
const PUBLIC = join(ROOT, "client", "web"); // the page files of both clients
const SITE_PUBLIC = join(ROOT, "website", "public"); // the website's
const OUT = join(ROOT, "website", "dist", "cloudflare");
const GEN = join(OUT, "gen");
// Bump when an engine file's bytes change without its version changing
// (the engine patch, the pieces' size).
export const SITE_VERSION = "reggie-site-1";
const PIECE = 20 * 1024 * 1024;
const LIMIT = 25 * 1024 * 1024;
const TYPES = { ".wasm": "application/wasm", ".pack": "application/octet-stream" };

const engine = JSON.parse(readFileSync(join(ROOT, "client", "engine", "manifest.json"), "utf8")).upload;
if (!engine) throw new Error("client/engine/manifest.json has no version: run npm run mirror");
const derivedHash = (path, size) => createHash("sha256").update(`${SITE_VERSION}\n${engine}\n${path}\n${size}`).digest("hex").slice(0, 32);
// The content type is part of the hash: Cloudflare keeps the type a hash was first uploaded with.
const contentHash = (source, offset, size, type = "") => {
  const buffer = Buffer.alloc(size);
  const fd = openSync(source, "r");
  try { readSync(fd, buffer, 0, size, offset); } finally { closeSync(fd); }
  return createHash("sha256").update(type).update(buffer).digest("hex").slice(0, 32);
};

rmSync(GEN, { recursive: true, force: true });
mkdirSync(GEN, { recursive: true });
const gen = (name, data) => { const file = join(GEN, name); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, data); return file; };

// ---- static assets -------------------------------------------------------------------
const files = []; // { path, source, engine (pinned engine file, derived hash) }
const add = (path, source, isEngine = false) => files.push({ path, source, engine: isEngine });
const walk = (dir, each) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const full = join(dir, e.name); if (e.isDirectory()) walk(full, each); else each(full); } };

// The engine.
const CHANGED = new Set(["/webclient/WebClient.js", "/webclient/WasmPlayer.js", "/webclient/WebClient.wasm"]);
walk(WEBCLIENT, (full) => {
  const path = "/webclient/" + relative(WEBCLIENT, full).split(sep).join("/");
  if (CHANGED.has(path) || path.startsWith("/webclient/content/places/local/")) return;
  add(path, full, path !== "/webclient/WebClient.fsindex.txt");
});
const wasm = readFileSync(join(WEBCLIENT, "WebClient.wasm"));
if (!patchEngineWasm(wasm)) throw new Error("WebClient.wasm: the trusted-domain patch did not apply");
add("/webclient/WebClient.wasm", gen("WebClient.wasm", wasm), true);
const read = (file) => readFileSync(file, "utf8");
// The growable-memory glue when there is one, and the player to match (server/gameserver/webclient-patch.mjs).
add("/webclient/WebClient.js", gen("WebClient.js", read(join(PUBLIC, "local-urls.js")) + "\n" + read(join(PUBLIC, "wt-polyfill.js")) + "\n" + read(engineGlueFile(WEBCLIENT))));
add("/webclient/WasmPlayer.js", gen("WasmPlayer.js", servedPlayer(WEBCLIENT)));

// The engine's settings snapshot with this server's overrides (server.mjs /api/settings/WebClientApp).
const settings = JSON.parse(read(join(ROOT, "client", "engine", "client-settings", "application-WebClientApp.json")));
const overrides = JSON.parse(read(join(ROOT, "server", "gameserver", "fixtures", "flag-overrides.json")));
add("/__settings/default.json", gen("settings-default.json", JSON.stringify({ ...settings, applicationSettings: { ...settings.applicationSettings, ...overrides } })));
const { FFlagEnableInGameMenuChrome, ...keepChrome } = overrides;
add("/__settings/roblox.json", gen("settings-roblox.json", JSON.stringify({ ...settings, applicationSettings: { ...settings.applicationSettings, ...keepChrome } })));

// Pages and scripts (the light client's bundle first: client/experimental/).
if (!process.argv.includes("--lite-built")) await buildLite();
for (const dir of [PUBLIC, SITE_PUBLIC]) walk(dir, (full) => {
  const path = "/" + relative(dir, full).split(sep).join("/");
  if (/^\/preview(\.html|\.js)$/.test(path)) return;
  add(path, full);
});
add("/stub.js", join(ROOT, "client", "engine", "stub.js"));
add("/portal/head.mesh", join(WEBCLIENT, "content", "avatar", "heads", "head.mesh"));
add("/portal/face.png", join(WEBCLIENT, "content", "textures", "face.png"));
// Roblox's R6 body meshes and its body texture recipe (portal/avatar-render.js).
for (const folder of ["meshes", "compositing"]) {
  for (const name of readdirSync(join(WEBCLIENT, "content", "avatar", folder))) {
    if (/^(torso|leftarm|rightarm|leftleg|rightleg|Composit(Shirt|Pants)Template|CompositTShirt|Composit(Torso|LeftArm|RightArm|LeftLeg|RightLeg)Base)\.mesh$/.test(name)) add(`/portal/r6/${name}`, join(WEBCLIENT, "content", "avatar", folder, name));
  }
}

// Pieces for files over the limit; hashes.
const big = {};
const assets = [];
for (const file of files) {
  const size = statSync(file.source).size;
  const hashOf = (path, offset, length) => (file.engine ? derivedHash(path, length) : contentHash(file.source, offset, length, path.startsWith("/__big/") ? "" : mimeOf(path)));
  if (size <= LIMIT) { assets.push({ path: file.path, size, source: file.source, offset: 0, hash: hashOf(file.path, 0, size), derived: file.engine }); continue; }
  const name = file.path.split("/").pop();
  const parts = [];
  for (let offset = 0, i = 0; offset < size; offset += PIECE, i++) {
    const length = Math.min(PIECE, size - offset);
    const path = `/__big/${name}/${i}`;
    assets.push({ path, size: length, source: file.source, offset, hash: hashOf(path, offset, length), derived: file.engine });
    parts.push([path, length]);
  }
  big[file.path] = { size, type: TYPES[name.slice(name.lastIndexOf("."))] ?? "application/octet-stream", etag: file.engine ? derivedHash(file.path, size) : contentHash(file.source, 0, Math.min(size, 1 << 20)), parts };
}
assets.sort((a, b) => (a.path < b.path ? -1 : 1));

// ---- the R6 rig as JSON ----------------------------------------------------------------
const rigRoots = parse(readFileSync(join(WEBCLIENT, "content", "avatar", "morpherEditorR6.rbxmx"))).result.filter((e) => !e.Parent);
writeFileSync(join(OUT, "rig.json"), JSON.stringify(toJson(rigRoots.find((e) => e.ClassName === "Model"))));

// ---- the Worker --------------------------------------------------------------------------
const shims = join(ROOT, "website", "src", "shims");
const shimPlugin = {
  name: "site-shims",
  setup(build) {
    build.onResolve({ filter: /^(node:)?fs(\/promises)?$/ }, () => ({ path: join(shims, "stubs.js") }));
    // XML model files (clothing, classic faces) are read through a small XML reader, not jsdom.
    build.onResolve({ filter: /^jsdom$/ }, () => ({ path: join(shims, "jsdom.js") }));
    build.onResolve({ filter: /^assert$/ }, () => ({ path: join(shims, "assert.js") }));
    build.onResolve({ filter: /local-character\.mjs$/ }, () => ({ path: join(shims, "stubs.js") }));
    build.onResolve({ filter: /attributes-parser\/attributes_parser$/ }, () => ({ path: join(shims, "stubs.js") }));
    // *.client.js / *.client.html files that the Worker sends on (the admin panel, the signed-in site): bundled as their text.
    build.onLoad({ filter: /\.client\.(js|html|sh)$/ }, (args) => ({ contents: `export default ${JSON.stringify(readFileSync(args.path, "utf8"))};`, loader: "js" }));
    // require() through createRequire (server/gameserver/rbx-reader-patch.mjs): bundled modules instead.
    build.onResolve({ filter: /^(node:)?module$/ }, () => ({ path: join(shims, "module.js") }));
  }
};
const bundle = await esbuild.build({
  entryPoints: [join(ROOT, "website", "src", "index.js")],
  bundle: true, format: "esm", platform: "neutral", target: "es2022", write: false,
  mainFields: ["module", "main"], conditions: ["workerd", "worker", "import", "default"],
  external: ["node:*"], plugins: [shimPlugin],
  define: { "import.meta.url": '"file:///site/gameserver/module.mjs"', __BIG_FILES__: JSON.stringify(big), __ENGINE_VERSION__: JSON.stringify(engine), __SITE_HOST__: JSON.stringify(new URL(JSON.parse(read(join(ROOT, "website", "site.json"))).url).hostname) },
  loader: { ".json": "json" }, logLevel: "warning"
});
const worker = bundle.outputFiles[0].text;
writeFileSync(join(OUT, "worker.js"), worker);

// ---- lists for the upload --------------------------------------------------------------
writeFileSync(join(OUT, "files.tsv"), assets.map((a) => [a.path, a.size, a.hash, relative(ROOT, a.source), a.offset].join("\t")).join("\n") + "\n");
writeFileSync(join(OUT, "manifest.b64"), gzipSync(assets.map((a) => (a.derived ? `${a.path}\t${a.size}` : `${a.path}\t${a.size}\t${a.hash}`)).join("\n"), { level: 9 }).toString("base64"));
const HEADERS = ["/*", "  Cross-Origin-Opener-Policy: same-origin", "  Cross-Origin-Embedder-Policy: require-corp", "  Cross-Origin-Resource-Policy: same-origin",
  "  X-Content-Type-Options: nosniff", "  X-Frame-Options: DENY", "  Referrer-Policy: strict-origin-when-cross-origin",
  "/webclient/*", "  Cache-Control: public, max-age=86400", ""].join("\n");
writeFileSync(join(OUT, "headers.txt"), HEADERS);

// ---- a folder for wrangler dev -----------------------------------------------------------
if (process.argv.includes("--local")) {
  const LOCAL = join(OUT, "local");
  rmSync(LOCAL, { recursive: true, force: true });
  for (const a of assets) {
    const dest = join(LOCAL, "assets", ...a.path.split("/").filter(Boolean));
    mkdirSync(dirname(dest), { recursive: true });
    if (a.path.startsWith("/__big/")) {
      const buffer = Buffer.alloc(a.size);
      const fd = openSync(a.source, "r");
      try { readSync(fd, buffer, 0, a.size, a.offset); } finally { closeSync(fd); }
      writeFileSync(dest, buffer);
    } else symlinkSync(a.source, dest);
  }
  writeFileSync(join(LOCAL, "assets", "_headers"), HEADERS);
  mkdirSync(join(LOCAL, "worker"), { recursive: true });
  writeFileSync(join(LOCAL, "worker", "index.js"), worker);
  // wrangler dev: D1, R2 and KV are local files under .wrangler/.
  const keyFile = join(ROOT, "server", "cloudflare-host-key.txt");
  let hostKeyHash = "", localDataKey = "";
  try {
    const hostKey = readFileSync(keyFile, "utf8").trim();
    hostKeyHash = createHash("sha256").update(`register:${hostKey}`).digest("hex");
  } catch {}
  // A key of its own for the local database: the site's real DATA_KEY never goes into a file here.
  localDataKey = (await import("./data-key.mjs")).dataKey("local wrangler dev only");
  writeFileSync(join(LOCAL, "wrangler.json"), JSON.stringify({
    name: "reggies-client-local", main: "worker/index.js", no_bundle: true,
    compatibility_date: "2026-11-01", compatibility_flags: ["nodejs_compat"],
    assets: { directory: "assets", binding: "ASSETS", html_handling: "none", not_found_handling: "none" },
    kv_namespaces: [{ binding: "HOST", id: "local-host" }],
    d1_databases: [{ binding: "DB", database_name: "reggies-client-local", database_id: "local-db" }],
    r2_buckets: [{ binding: "FILES", bucket_name: "reggies-client-local" }],
    vars: { DEV_ALLOW_HTTP: "1", HOST_KEY_HASH: hostKeyHash, DATA_KEY: localDataKey }
  }, null, 2));
  console.log(`local assets in ${relative(ROOT, LOCAL)}`);
}
const total = assets.reduce((sum, a) => sum + a.size, 0);
console.log(`engine ${engine}: ${assets.length} assets, ${(total / 1e6).toFixed(1)} MB (pieces: ${Object.keys(big).join(", ")})`);
console.log(`worker.js ${(Buffer.byteLength(worker) / 1024).toFixed(0)} KB, manifest.b64 ${statSync(join(OUT, "manifest.b64")).size} bytes`);
