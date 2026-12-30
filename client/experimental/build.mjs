// Bundles the light client into client/web/lite/app.js, and makes what its
// scripts need: Roblox's API as data (api.json) and the compiled prelude
// (website/tools/build.mjs runs this for the site).
//   node client/experimental/build.mjs
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { three } from "./three.mjs";
import { brickColors } from "../../server/brick-colors.mjs";
import { brickNames } from "./brick-names.mjs";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
function api() {
  const { classes, enums } = JSON.parse(readFileSync(at("../../server/gameserver/fixtures/roblox-api.json"), "utf8"));
  const bricks = Object.entries(brickColors).filter(([n]) => brickNames[n]).map(([n, c]) => [Number(n), brickNames[n], c >> 16, (c >> 8) & 255, c & 255]);
  writeFileSync(at("../web/lite/api.json"), JSON.stringify({ classes, enums, bricks }, (key, v) => (key === "nc" && !v ? undefined : v)));
}
/** The compiled prelude is kept in the repository, for machines without the compiler (server/tools/rbxcompile). */
function prelude() {
  const compiler = at("../../server/tools/rbxcompile/rbxcompile");
  if (!existsSync(compiler)) return;
  const compile = (from, to) => writeFileSync(at(to), execFileSync(compiler, { input: readFileSync(at(from)), maxBuffer: 1 << 24 }));
  compile("luau/prelude.luau", "../web/lite/prelude.luauc");
  compile("luau/tags.luau", "luau/tags.luauc"); // (goes into the bundle)
}
/** Rapier's own JavaScript asks a bundler for its wasm; here physics.js is given the bytes (load). */
export const rapier = { name: "rapier", setup(b) { b.onResolve({ filter: /^\.\/rapier_wasm3d$/ }, () => ({ path: at("../../node_modules/@dimforge/rapier3d/rapier_wasm3d_bg.js") })); } };
export async function buildLite() {
  api();
  prelude();
  // (avatar-render.js loads its Draco decoder from the site, not from the bundle.)
  await build({ entryPoints: [at("src/main.js")], outfile: at("../web/lite/app.js"), bundle: true, loader: { ".luauc": "binary" }, plugins: [three], format: "esm", minify: true, target: "es2022", external: ["/portal/*", "/lite/*"], logLevel: "warning" });
  await build({ entryPoints: [at("src/physics.js")], outfile: at("../web/lite/physics.js"), bundle: true, format: "esm", minify: true, target: "es2022", plugins: [rapier], logLevel: "warning" });
  copyFileSync(at("../../node_modules/@dimforge/rapier3d/rapier_wasm3d_bg.wasm"), at("../web/lite/physics.wasm"));
  await build({ entryPoints: [at("src/vorbis.js")], outfile: at("../web/lite/vorbis.js"), bundle: true, format: "esm", minify: true, target: "es2022", logLevel: "warning" });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await buildLite();
