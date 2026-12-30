// Changes to Roblox's web player scripts as served (server.mjs and the site,
// website/tools/build.mjs).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The glue (WebClient.js) to serve: the growable-memory one when it is there
 * (client/engine/webclient/WebClient.growable.js, client/tools/growable-heap.mjs)
 * and not turned off with GROWABLE_HEAP=0.
 */
export function engineGlueFile(webclientDir, env = process.env) {
  const growable = join(webclientDir, "WebClient.growable.js");
  return env.GROWABLE_HEAP !== "0" && existsSync(growable) ? growable : join(webclientDir, "WebClient.js");
}
export const isGrowableGlue = (file) => file.endsWith("WebClient.growable.js");

/**
 * WasmPlayer.js: leaving a game goes to the Games page (not about:blank),
 * and with the growable glue the WASM memory starts small: 512 MB
 * (FIntWasmMemoryStartPages), growing as the game needs up to
 * FIntWasmMemoryPages (the per-game cap, gameserver/client-memory.mjs).
 * Windows counts the block as used in full, so this shows what is used.
 */
export function patchPlayer(source, { growable }) {
  let out = source.replaceAll('window.location.replace("about:blank")', 'window.location.replace("/#games")');
  // The engine takes only Android for a phone (viewport without zoom, the "mobile" pretend platform with Roblox's touch controls,
  // the mobile canvas); an iPhone or iPad (iPadOS says "Macintosh" with touch) got the desktop path. Same for all builds.
  out = out.replace('function _e(){return navigator.userAgent.includes("Android")}',
    'function _e(){return /Android|iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1)}');
  // The picture's size can change while playing (tools/client-scripts/adaptive-quality asks for a smaller one through client/web/boot.js:
  // window.__reggieScale, and __reggieResize makes the engine resize its canvas at the next frame).
  out = out.replace("s.getEffectiveDevicePixelRatio=()=>Math.min(window.devicePixelRatio||1,ue)*ne", "s.getEffectiveDevicePixelRatio=()=>Math.min(window.devicePixelRatio||1,ue)*ne*(window.__reggieScale||1)");
  out = out.replace("let O=!1;new ResizeObserver(()=>{O=!0}).observe(e)", "let O=!1;window.__reggieResize=()=>{O=!0};new ResizeObserver(()=>{O=!0}).observe(e)");
  if (!growable) return out;
  const replaceOnce = (from, to) => {
    const at = out.indexOf(from);
    if (at < 0 || out.indexOf(from, at + 1) >= 0) throw new Error(`WasmPlayer.js: "${from.slice(0, 40)}" not found once; is this another build?`);
    out = out.slice(0, at) + to + out.slice(at + from.length);
  };
  replaceOnce("let ce=new WebAssembly.Memory({initial:P,maximum:P,shared:!0})",
    'let ce=new WebAssembly.Memory({initial:Math.min(P,Math.max(4096,parseInt(i.applicationSettings.FIntWasmMemoryStartPages??"8192"))),maximum:P,shared:!0})');
  replaceOnce("var s={wasmMemory:ce,", "var s={wasmMemory:ce,wasmMemoryMax:te,");
  return out;
}

/** patchPlayer for the player file in webclientDir, matching engineGlueFile. */
export function servedPlayer(webclientDir, env = process.env) {
  return patchPlayer(readFileSync(join(webclientDir, "WasmPlayer.js"), "utf8"), { growable: isGrowableGlue(engineGlueFile(webclientDir, env)) });
}
