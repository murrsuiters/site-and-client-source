// The real web client against the Rust game server's network layer
//: starts `node server.mjs` with GAME_PROCESSES=1 and
// GAME_ENGINE=rust (or the Node.js game server with --engine node), opens
// http://localhost:<port>/play/<placeId> in headless Chromium, and records
// every frame on the game WebSocket (/rna), both ways, and the page's
// console. It waits for the place to load, walks (WASD and jumps, for
// physics datagrams), then stays in the game --stay seconds, moving now and
// then, and reports any "Error Code" the page shows and any close.
// Writes <out>/<engine>-<place>-frames.jsonl, -console.txt and screenshots
// (loaded, after walking, at the end); prints a summary.
//
//   node tools/rust/net-client.mjs [--engine rust|node] [--place 1818] [--port 8093] [--out dir] [--seconds 120]
//                                  [--walk 9] [--stay 0] [--dump]   (walk / stay this long; dump the client's traffic (Node))
//
// Needs client/engine/webclient/WebClient.wasm (npm run mirror) and Chromium for
// Playwright. Stops the server it started.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, openSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); }
catch { playwright = require(require.resolve("playwright", { paths: ["/opt/node_modules", "/usr/lib/node_modules", "/usr/local/lib/node_modules", join(dirname(process.execPath), "..", "lib", "node_modules")] })); }
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const ENGINE = opt("--engine", "rust");
const PLACE = opt("--place", "1818");
const PORT = Number(opt("--port", 8093));
const OUT = opt("--out", join(ROOT, "logs", "rust-net"));
const SECONDS = Number(opt("--seconds", 120)); // to load
const WALK = Number(opt("--walk", 9)); // seconds of walking once the place has loaded
const STAY = Number(opt("--stay", 0)); // then seconds in the game
mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try { await fetch(`http://127.0.0.1:${PORT}/api/state`, { signal: AbortSignal.timeout(1000) }); console.log(`port ${PORT} is in use: stop that server first`); process.exit(1); } catch {}

const env = { ...process.env, PORT: String(PORT), GAME_PROCESSES: "1", PUBLIC_ORIGIN: "" };
if (ENGINE === "rust") env.GAME_ENGINE = "rust"; else delete env.GAME_ENGINE;
// The Node.js game server dumps what the client sends (datagrams included) for tools/rust/net-traffic.mjs.
if (ENGINE === "node" && args.includes("--dump")) env.CLIENT_TRAFFIC_DUMP = join(OUT, "node-traffic.bin");
const TAG = `${ENGINE}-${PLACE}`;
const log = openSync(join(OUT, `${TAG}-server.log`), "w");
const server = spawn(process.execPath, ["server.mjs"], { cwd: ROOT, env, stdio: ["ignore", log, log] });
let up = false;
for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/api/state`)).ok; } catch { await wait(500); } }
if (!up) { console.log("the server didn't start"); server.kill(); process.exit(1); }

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const consoleLines = [];
const frames = [];
const started = Date.now();
let closeReason = null, closedAt = null;
page.on("console", (m) => {
  const text = m.text();
  consoleLines.push(`${((Date.now() - started) / 1000).toFixed(1)} ${text}`);
  const close = /\[WT\] server closed (\d+) (.*)$/.exec(text);
  if (close) { closeReason = close[2]; closedAt = Date.now(); }
});
page.on("websocket", (ws) => {
  if (!/\/rna/.test(ws.url())) return;
  const t = () => Date.now() - started;
  ws.on("framesent", (f) => frames.push({ t: t(), dir: "c2s", hex: Buffer.isBuffer(f.payload) ? f.payload.toString("hex") : null }));
  ws.on("framereceived", (f) => frames.push({ t: t(), dir: "s2c", hex: Buffer.isBuffer(f.payload) ? f.payload.toString("hex") : null }));
  ws.on("close", () => frames.push({ t: t(), dir: "close" }));
});
await page.goto(`http://localhost:${PORT}/play/${PLACE}?renderer=webgl`);

let loaded = null;
const errors = new Set();
const errorCheck = async () => {
  const text = await page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
  for (const m of text.matchAll(/[^\n]*Error Code[^\n]*/g)) errors.add(m[0].trim());
  for (const l of consoleLines) { const m = /Error Code: ?\d+/.exec(l); if (m) errors.add(m[0]); }
};
const until = started + SECONDS * 1000;
while (Date.now() < until && loaded === null) {
  if (closedAt && Date.now() - closedAt > 8000) break;
  const hidden = await page.evaluate(() => { const o = document.getElementById("loading-overlay"); return !o || o.hidden; }).catch(() => false);
  if (hidden) loaded = (Date.now() - started) / 1000;
  else await wait(500);
}
const walk = async (seconds) => {
  const walkUntil = Date.now() + seconds * 1000;
  for (let step = 0; Date.now() < walkUntil && !closedAt; step++) {
    const key = ["w", "a", "s", "d"][step % 4];
    await page.keyboard.down(key); await wait(1500); await page.keyboard.up(key); await page.keyboard.press("Space"); await wait(300);
  }
};
if (loaded !== null) {
  await wait(3000);
  await page.screenshot({ path: join(OUT, `${TAG}-loaded.png`) }).catch(() => {});
  // Walk: the client's physics datagrams.
  await page.mouse.click(480, 300).catch(() => {});
  await walk(WALK);
  await page.screenshot({ path: join(OUT, `${TAG}-walked.png`) }).catch(() => {});
  // Stay in the game, moving a little every 20 s.
  const stayUntil = Date.now() + STAY * 1000;
  while (Date.now() < stayUntil && !closedAt) {
    await errorCheck();
    await wait(Math.min(20000, Math.max(0, stayUntil - Date.now())));
    await walk(2);
  }
}
await errorCheck();
await page.screenshot({ path: join(OUT, `${TAG}-screenshot.png`) }).catch(() => {});
const overlayText = await page.evaluate(() => document.getElementById("loading-overlay")?.innerText ?? "").catch(() => "");
await browser.close();
await fetch(`http://127.0.0.1:${PORT}/api/shutdown`, { method: "POST" }).catch(() => {});
await Promise.race([new Promise((r) => server.once("exit", r)), wait(40000)]);
if (server.exitCode === null) server.kill();

writeFileSync(join(OUT, `${TAG}-frames.jsonl`), frames.map((f) => JSON.stringify(f)).join("\n") + "\n");
writeFileSync(join(OUT, `${TAG}-console.txt`), consoleLines.join("\n") + "\n");
const datagrams = frames.filter((f) => f.dir === "c2s" && f.hex?.startsWith("05")).length;
const wsClosed = frames.find((f) => f.dir === "close");
console.log(`${ENGINE} ${PLACE}: ${frames.length} frames on /rna (${datagrams} client datagrams)${loaded ? `, place loaded in ${loaded.toFixed(0)} s` : ", the place did not load"}; ` +
  `in the game ${loaded ? ((Date.now() - started) / 1000 - loaded).toFixed(0) : 0} s; ${wsClosed ? `socket closed after ${(wsClosed.t / 1000).toFixed(0)} s` : "connected to the end"}; ` +
  `${errors.size ? `errors shown: ${[...errors].join(" | ")}` : "no Error Code shown"}`);
if (closeReason !== null) console.log(`RNA close from the server after ${((closedAt - started) / 1000).toFixed(1)} s: "${closeReason}"`);
console.log(`page overlay: ${JSON.stringify(overlayText.slice(0, 300))}`);
const engineLines = consoleLines.filter((l) => /disconnect|Disconnected|Lost connection|kick|reason|\[WT\]/i.test(l)).slice(0, 30);
for (const line of engineLines) console.log(`  console ${line.slice(0, 220)}`);
console.log(`written to ${OUT}`);
process.exit(0);
