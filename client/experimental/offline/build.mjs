// Makes website/dist/reggies-lite-offline.html: the light client, the game server and
// everything they need in one file that opens place files without the site.
//   RELAY=<address of relay.js with its key> node client/experimental/offline/build.mjs
// Without RELAY the file has no "Get assets from Roblox".
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { buildLite, rapier } from "../build.mjs";
import { three } from "../three.mjs";

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, "..", "..", ".."), at = (...p) => join(ROOT, ...p);
const CONTENT = at("client", "engine", "webclient", "content");
await buildLite();

/** Replaces text in a source file while it is bundled; a text that is no longer there stops the build. */
const edits = (list) => ({ name: "edits", setup(b) {
  for (const [file, ...pairs] of list) b.onLoad({ filter: new RegExp(`${file.replace(/[.\\/]/g, "\\$&")}$`) }, ({ path }) => {
    let text = readFileSync(path, "utf8");
    for (const [from, to] of pairs) { if (!text.includes(from)) throw new Error(`${file}: "${from}" is not there any more`); text = text.replaceAll(from, to); }
    return { contents: text, loader: "js" };
  });
} });
const bundle = async (entry, options) => (await build({ entryPoints: [join(HERE, entry)], bundle: true, minify: true, target: "es2022", write: false, logLevel: "warning", ...options })).outputFiles[0].contents;

// ---- the client: files come from the page (page.js) ----
const app = await bundle("../src/main.js", { format: "esm", loader: { ".luauc": "binary" }, plugins: [three, rapier, edits([
  ["client/experimental/src/main.js", ["const placeId = Number(/^\\/lite\\/(\\d+)/.exec(location.pathname)?.[1] ?? new URLSearchParams(location.search).get(\"placeId\") ?? 0);", "const placeId = 1818;"]],
  ["client/experimental/src/net.js", ["location.href.replace(/^http/, \"ws\")", "\"ws://local\""]],
  ["client/experimental/src/sound.js", ["import(\"/lite/vorbis.js\")", "import(\"./vorbis.js\")"]],
  ["client/experimental/src/loose.js", ["import(\"/lite/physics.js\")", "import(\"./physics.js\")"]],
  ["client/experimental/src/gui.js", ["p = { url, w: 0", "p = { url: __local(url), w: 0"], ["p.img.src = url;", "p.img.src = p.url;"]],
  ["client/experimental/src/core.js", ["url = urlOf(t.p.TextureContent)", "url = __local(urlOf(t.p.TextureContent))"], ["location.href = \"/#games\"", "location.reload()"]],
  ["client/experimental/src/stage.js", ["return urlOf(content);", "return __local(urlOf(content));"]],
  ["client/experimental/src/fonts.js", ["best.file : BASE + best.file})`", "__local(best.file) : __local(BASE + best.file)})`"], ["`url(${BASE}BuilderSans-${file}.otf)`", "`url(${__local(`${BASE}BuilderSans-${file}.otf`)})`"], ["`url(${BASE}TwemojiMozilla.ttf)`", "`url(${__local(BASE + \"TwemojiMozilla.ttf\")})`"], ["\"url(/lite/badge.ttf)\"", "`url(${__local(\"/lite/badge.ttf\")})`"]],
  ["portal/avatar-render.js", ["script.src = \"/portal/draco/draco_wasm_wrapper.js\"", "script.src = __local(\"/portal/draco/draco_wasm_wrapper.js\")"]]
])] });

// ---- the server: server/gameserver/ with Node's modules stood in for (shims/) ----
const shim = (name) => join(HERE, "shims", name);
const server = await bundle("server.js", { format: "iife", inject: [shim("globals.js")], define: { "import.meta.url": '"file:///r/server/gameserver/module.mjs"', global: "globalThis" },
  plugins: [{ name: "node", setup(b) {
    b.onResolve({ filter: /^(node:)?fs(\/promises)?$/ }, () => ({ path: shim("fs.js") }));
    b.onResolve({ filter: /^(node:)?events$/ }, () => ({ path: at("node_modules", "events", "events.js") }));
    b.onResolve({ filter: /^(node:.*|assert|dgram|path|crypto|zlib|jsdom)$/ }, () => ({ path: shim("node.js") }));
    b.onResolve({ filter: /^\.\/index\.mjs$/ }, () => ({ path: shim("attributes.js") })); // (the RakNet and HTTP side: not used)
    b.onResolve({ filter: /attributes_parser$/ }, () => ({ path: shim("attributes.js") }));
  } }, edits([
    // rbx-reader's parser is bundled, with its attribute decoder left out (rbx-binary.mjs keeps attributes from it).
    ["server/gameserver/rbx-reader-patch.mjs", ["const requireCjs = createRequire(import.meta.url);", "import binaryParserModule from \"rbx-reader/dist/BinaryParser.js\";"], ["  const path = requireCjs.resolve(", "  if (false) { const requireCjs = null; const path = requireCjs.resolve("], ["    requireCjs.cache[path] = standIn;\n  }\n}", "    requireCjs.cache[path] = standIn;\n  }}\n}"],
      ["const binaryParserModule = requireCjs(\"rbx-reader/dist/BinaryParser.js\");", ""]],
    // Every asset id goes to the client: which ones it can load is its own business here.
    ["server/gameserver/world-replication.mjs", ["  return storedIds.has(id);", "  return true;"]]
  ])] });
const RELAY = process.env.RELAY ?? "";
const page = await bundle("page.js", { format: "iife", define: { __RELAY__: JSON.stringify(RELAY) } });

// ---- the files ----
const pack = new Map(), add = (path, data) => pack.set(path, typeof data === "string" ? Buffer.from(data) : data);
const tree = (dir, to, keep = () => true) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const full = join(dir, e.name); if (e.isDirectory()) tree(full, `${to}/${e.name}`, keep); else if (keep(relative(CONTENT, full))) add(`${to}/${e.name}`, readFileSync(full)); } };
add("/offline/app.js", app); add("/offline/server.js", server); add("/offline/build", JSON.parse(readFileSync(at("client", "engine", "manifest.json"), "utf8")).upload);
for (const name of ["server", "compiler"]) add(`/offline/${name}.wasm`, readFileSync(join(HERE, "luau", `${name}.wasm`)));
for (const name of ["api.json", "luau.wasm", "prelude.luauc", "badge.ttf", "physics.wasm"]) add(`/lite/${name}`, readFileSync(at("client", "web", "lite", name)));
for (const name of ["fx", "m", "sky"]) tree(at("client", "web", "lite", name), `/lite/${name}`);
for (const name of ["draco_wasm_wrapper.js", "draco_decoder.wasm"]) add(`/portal/draco/${name}`, readFileSync(at("website", "public", "portal", "draco", name)));
add("/portal/head.mesh", readFileSync(join(CONTENT, "avatar", "heads", "head.mesh")));
add("/portal/face.png", readFileSync(join(CONTENT, "textures", "face.png")));
for (const folder of ["meshes", "compositing"]) for (const name of readdirSync(join(CONTENT, "avatar", folder)))
  if (/^(torso|leftarm|rightarm|leftleg|rightleg|Composit(Shirt|Pants)Template|CompositTShirt|Composit(Torso|LeftArm|RightArm|LeftLeg|RightLeg)Base)\.mesh$/.test(name)) add(`/portal/r6/${name}`, readFileSync(join(CONTENT, "avatar", folder, name)));
// Roblox's own content, without what only its menus and Studio use.
for (const name of ["fonts", "sounds", "textures", "sky"]) tree(join(CONTENT, name), `/webclient/content/${name}`, (path) =>
  !/^fonts\/Noto|\.(dds|tex|rbxm|lua)$|@[23]x\.|^textures\/(AvatarEditorImages|StudioSharedUI|StudioToolbox|DevConsole|loading|ui\/(VoiceChat|Moments|Settings|Emotes|VR|InGameMenu|PlayerList|LegacyRbxGui|Controls\/(PlayStation|Xbox|Design|Meta)|AvatarExperience|InspectMenu|LuaApp|ImageSet|TopBar\/.*Off))/.test(path));
// The assets every character uses: Roblox's R6 animations, from the asset store when this machine has it.
if (existsSync(at("server", "assets", "index.json"))) {
  const { ids } = JSON.parse(readFileSync(at("server", "assets", "index.json"), "utf8")), own = {};
  for (const id of [180426354, 180435571, 180435792, 125750702, 180436148, 180436334, 178130996, 182393478, 129967390, 129967478]) if (ids[id]) { own[id] = ids[id]; const bytes = readFileSync(at("server", "assets", "blobs", ids[id].hash)); add(`/asset/${id}`, bytes); add(`/r/server/assets/blobs/${ids[id].hash}`, bytes); }
  add("/r/server/assets/index.json", JSON.stringify({ ids: own }));
}
const forServer = (path) => add(`/r/${path}`, readFileSync(at(path)));
for (const name of readdirSync(at("server", "gameserver", "schema"))) if (name.includes("1ef59424f70d4932")) forServer(`server/gameserver/schema/${name}`);
for (const path of ["server/gameserver/core-server.luau", "server/gameserver/fixtures/roblox-api.json", "server/tools/luau-host/prelude.luau", "client/engine/webclient/content/avatar/morpherEditorR6.rbxmx", "client/engine/webclient/content/avatar/unification/humanoidAnimateR6WithFace.rbxm"]) forServer(path);
for (const dir of ["server/vendor/linked", "server/vendor/playerscripts", ...["animate", "chat-bar", "gui-click-relay", "topbar", "touch-textboxes"].map((n) => `server/tools/client-scripts/${n}`)]) tree(at(dir), `/r/${dir}`);
add("/r/server/tools/luau-host/luau-host", "here"); add("/r/server/tools/rbxcompile/rbxcompile", "here"); // (only that they exist: shims/node.js)

const index = Buffer.from(JSON.stringify([...pack].map(([path, bytes]) => [path, bytes.length]))), head = Buffer.alloc(4);
head.writeUInt32LE(index.length);
const zipped = gzipSync(Buffer.concat([head, index, ...pack.values()]), { level: 9 });

// ---- the page ----
let html = readFileSync(at("client", "web", "lite", "index.html"), "utf8");
const swap = (from, to) => { if (!html.includes(from)) throw new Error(`index.html: "${from}" is not there any more`); html = html.replace(from, () => to); };
swap("<title>Reggie's Client Experimental</title>", "<title>Reggie's Client Experimental (offline)</title>");
swap("</style>", `  #pick { display: grid; gap: 12px; justify-items: center; }
  #pick label.open { padding: 13px 24px; border-radius: 10px; background: #ff6fae; color: #1a0a12; font: 600 17px system-ui; cursor: pointer; } #pick label.open:focus-within { outline: 3px solid #fff; }
  #pick #file { position: absolute; opacity: 0; width: 1px; height: 1px; } #pick #name { padding: 11px 14px; border: 1px solid #fff4; border-radius: 10px; background: #1b1b1f; color: #fff; font: 16px system-ui; text-align: center; -webkit-user-select: text; user-select: text; }
  #pick #cookie { padding: 11px 14px; border: 1px solid #fff4; border-radius: 10px; background: #1b1b1f; color: #fff; font: 16px system-ui; -webkit-user-select: text; user-select: text; } #from { display: grid; gap: 8px; justify-items: center; } #from label { display: flex; gap: 8px; align-items: center; } #from input[type=checkbox] { width: 20px; height: 20px; accent-color: #ff6fae; }
  #pick small { max-width: 38ch; color: #9a9faa; }
</style>`);
swap(`<button id="again" hidden>Try again</button>`, `<div id="pick" hidden>
    <input id="name" placeholder="Your name" maxlength="20" autocomplete="off" aria-label="Your name">
    <div id="from"><label><input id="roblox" type="checkbox"> Get assets from Roblox</label>
      <input id="cookie" type="password" hidden placeholder=".ROBLOSECURITY (optional)" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Roblox cookie" aria-describedby="about-cookie">
      <small id="about-cookie">${RELAY ? `Sent through ${new URL(RELAY).hostname} to Roblox, and forgotten when this page closes. A cookie opens the whole account: use an alt's, never someone else's.` : ""}</small></div>
    <label class="open">Open a place<input id="file" type="file" multiple></label>
    <small>${RELAY ? "Without that, meshes" : "Meshes"}, pictures and sounds from Roblox are missing. You can choose them together with the place, each named by its asset id (12345.mesh, 12345.png).</small>
  </div>
  <button id="again" hidden>Back to the start</button>`);
swap(`<script type="module" src="/lite/app.js"></script>`, `<script type="text/plain" id="pack">${zipped.toString("base64")}</script>\n<script>${Buffer.from(page).toString().replaceAll("</script", "<\\/script")}</script>`);
mkdirSync(at("website", "dist"), { recursive: true });
writeFileSync(at("website", "dist", "reggies-lite-offline.html"), html);
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
console.log(`website/dist/reggies-lite-offline.html: ${mb(html.length)} (${pack.size} files, ${mb([...pack.values()].reduce((n, b) => n + b.length, 0))} unpacked)`);
