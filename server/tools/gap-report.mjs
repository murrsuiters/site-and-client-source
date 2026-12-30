// Gap report: joins every installed game with a
// headless player that walks and jumps for a while, then lists what the
// server's scripts ran into, most frequent first:
//   - script errors and warnings (per place),
//   - Roblox API methods scripts called that this server doesn't implement
//     (runtime.stats.missing).
//
//   node tools/gap-report.mjs [placeId ...] [--seconds 40]
//
// Starts its own server (port 8080 must be free) and writes
// logs/gap-report.txt. Needs WebClient.wasm (npm run mirror).
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { listGames } from "../gameserver/portal.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); }
catch { playwright = require(require.resolve("playwright", { paths: ["/opt/node_modules", "/usr/lib/node_modules", "/usr/local/lib/node_modules"] })); }
const { chromium } = playwright;
const args = process.argv.slice(2);
const secondsAt = args.indexOf("--seconds");
const seconds = secondsAt >= 0 ? Number(args[secondsAt + 1]) : 40;
const wanted = args.filter((a, i) => /^\d+$/.test(a) && i !== secondsAt + 1).map(Number);
let installed = [1818];
try { installed = [1818, ...Object.keys(JSON.parse(readFileSync(join(ROOT, "places", "places.json"), "utf8"))).map(Number)]; } catch {}
const places = wanted.length ? wanted : installed;
const names = new Map([[1818, "Crossroads"], ...listGames().map((g) => [g.placeId, g.name])]);
try { for (const [id, file] of Object.entries(JSON.parse(readFileSync(join(ROOT, "places", "places.json"), "utf8")))) if (!names.has(Number(id))) names.set(Number(id), String(file).replace(/\.rbxlx?$/i, "")); } catch {}

mkdirSync(join(ROOT, "logs"), { recursive: true });
const logFile = join(ROOT, "logs", "gap-report-server.log");
try { await fetch("http://localhost:8080/api/state", { signal: AbortSignal.timeout(1000) }); console.log("port 8080 is in use: stop the running server first"); process.exit(1); } catch {}
const log = openSync(logFile, "w");
const server = spawn(process.execPath, ["--max-old-space-size=8192", "--max-semi-space-size=64", "server.mjs"], { cwd: ROOT, stdio: ["ignore", log, log] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { if ((await fetch("http://localhost:8080/api/state")).ok) break; } catch {} await wait(500); }

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const results = [];
for (const place of places) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  let lost = null;
  page.on("console", (m) => { const t = m.text(); if (/Lost connection|disconnected with reason/.test(t) && !lost) lost = t.slice(-90); });
  const started = Date.now();
  await page.goto(`http://localhost:8080/play/${place}?renderer=webgl`);
  let loaded = null;
  for (let i = 0; i < 240 && !lost; i++) {
    const hidden = await page.evaluate(() => { const o = document.getElementById("loading-overlay"); return !o || o.hidden; }).catch(() => false);
    if (hidden) { loaded = (Date.now() - started) / 1000; break; }
    await page.waitForTimeout(1000);
  }
  const until = Date.now() + seconds * 1000;
  await page.mouse.click(480, 300).catch(() => {});
  for (let step = 0; Date.now() < until && !lost; step++) {
    const key = ["w", "a", "s", "d"][step % 4];
    await page.keyboard.down(key); await page.waitForTimeout(2000); await page.keyboard.up(key);
    await page.keyboard.press("Space"); await page.waitForTimeout(500);
  }
  let missing = {};
  try { missing = (await (await fetch("http://localhost:8080/api/game")).json()).serverScripts?.missing ?? {}; } catch {}
  results.push({ place, loaded, lost, missing });
  console.log(`${String(place).padEnd(8)} ${(names.get(place) ?? "").padEnd(22)} ${loaded ? `loaded in ${loaded.toFixed(0)} s` : "did not load"}${lost ? `, DISCONNECTED (${lost})` : ""}`);
  await page.close();
  await wait(3000);
}
await browser.close();
await fetch("http://127.0.0.1:8080/api/shutdown", { method: "POST" }).catch(() => {});
await Promise.race([new Promise((r) => server.once("exit", r)), wait(40000)]);
server.kill();

// Script errors and warnings per place, from the server's log.
const lines = readFileSync(logFile, "utf8").split("\n");
const out = [`Gap report, ${new Date().toISOString()} (${seconds} s per game)`, ""];
for (const { place, loaded, lost, missing } of results) {
  out.push(`== ${place} ${names.get(place) ?? ""}: ${loaded ? `loaded in ${loaded.toFixed(0)} s` : "did not load"}${lost ? `, disconnected: ${lost}` : ""}`);
  // Place 1818's lines carry no place id; the others do.
  const pattern = place === 1818 ? /\[luau (error|warn)\] (.*)$/ : new RegExp(`\\[luau ${place} (error|warn)\\] (.*)$`);
  const counts = new Map();
  for (const line of lines) {
    const m = pattern.exec(line);
    if (!m) continue;
    const key = `${m[1]}: ${m[2].replace(/\b\d{5,}\b/g, "N").slice(0, 200)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [key, n] of [...counts].sort((a, b) => b[1] - a[1])) out.push(`${String(n).padStart(5)}  ${key}`);
  for (const [name, n] of Object.entries(missing).sort((a, b) => b[1] - a[1])) out.push(`${String(n).padStart(5)}  not implemented: ${name}`);
  if (!counts.size && !Object.keys(missing).length) out.push("       nothing");
  out.push("");
}
writeFileSync(join(ROOT, "logs", "gap-report.txt"), out.join("\n"));
console.log(`\n${out.join("\n")}\nwritten to logs/gap-report.txt`);
process.exit(0);
