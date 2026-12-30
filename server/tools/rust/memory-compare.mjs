// The game process's memory on the Node.js and on the Rust server
//: a place's server started through the real server
// pool, its process's resident memory (Linux: /proc/<pid>/status VmRSS)
// once it is ready and has settled, then with one player joined, then two
// (raw RNA players: the whole join, then staying connected).
//
//   node tools/rust/memory-compare.mjs [--place 1] [--engines node,rust] [--settle 30] [--scripts]
//
// Both run with SERVER_SCRIPTS=0 unless --scripts: then the server's
// scripts run, and the Node.js figure is the game process and its luau-host
// processes together (the Rust server has Luau in its process).
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { joinPlayer } from "./join-capture.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPTS = process.argv.includes("--scripts");
if (SCRIPTS) {
  delete process.env.SERVER_SCRIPTS;
  // The raw players send nothing after joining: they must not time out.
  process.env.SESSION_TIMEOUT ??= "600000";
} else process.env.SERVER_SCRIPTS = "0";
process.env.JOIN_DUMP = "0";
process.env.SERVER_IDLE_MS ??= "600000";
const arg = (k, f) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : f; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const place = arg("place", "1");
const settle = Number(arg("settle", 30));
// A process and its children (luau-host), Linux.
const tree = (pid) => {
  let kids = [];
  try { for (const t of readdirSync(`/proc/${pid}/task`)) kids.push(...readFileSync(`/proc/${pid}/task/${t}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number)); } catch {}
  return [pid, ...kids.flatMap(tree)];
};
const status = (pid, field) => tree(pid).reduce((sum, p) => { try { return sum + Number(new RegExp(`${field}:\\s+(\\d+)`).exec(readFileSync(`/proc/${p}/status`, "utf8"))[1]); } catch { return sum; } }, 0);
const rss = (pid) => Math.round(status(pid, "VmRSS") / 1024) || null;
const peak = (pid) => Math.round(status(pid, "VmHWM") / 1024) || null;

const results = [];
for (const engine of arg("engines", "node,rust").split(",")) {
  if (engine === "rust") process.env.GAME_ENGINE = "rust"; else delete process.env.GAME_ENGINE;
  const { createServerPool } = await import(`${ROOT}/gameserver/server-pool.mjs?engine=${engine}`);
  const pool = createServerPool({ entry: join(ROOT, "gameserver", "game-worker.mjs"), log: () => {} });
  const key = String(place);
  const t0 = Date.now();
  await pool.ready(key);
  const ready = (Date.now() - t0) / 1000;
  const worker = pool.workerOfRoute(pool.routeOf(key));
  const pid = worker.child.pid;
  const row = { engine, ready, atReady: rss(pid) };
  // Settled: the lowest of a few readings over the settle time (Node.js frees memory in its own time).
  let low = Infinity;
  for (let s = 0; s < settle; s += 5) { await wait(5000); low = Math.min(low, rss(pid)); }
  row.settled = low;
  const front = createServer();
  front.on("upgrade", (req, socket, head) => pool.proxy(key, req, socket, head));
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  const players = [];
  for (const [i, spec] of [{ userId: 1, userName: "local" }, { userId: 2, userName: "Player2" }].entries()) {
    players.push(await joinPlayer(pool, key, front.address().port, spec, SCRIPTS ? { afterCompleteMs: 5000 } : {}));
    await wait(10000);
    row[`player${i + 1}`] = rss(pid);
  }
  row.peak = peak(pid);
  for (const p of players) p.destroy();
  front.close();
  await pool.shutdown(15000).catch(() => {});
  results.push(row);
  console.log(`${engine} ${place}${SCRIPTS ? " (scripts)" : ""}: ready in ${ready.toFixed(1)} s; RSS ${row.atReady} MB at ready, ${row.settled} MB settled (${settle} s), ${row.player1} MB with one player, ${row.player2} MB with two; peak ${row.peak} MB`);
}
process.exit(0);
