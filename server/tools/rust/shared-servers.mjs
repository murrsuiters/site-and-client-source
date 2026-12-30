// Two servers of one place in one Rust process (K.9): a player joins each
// (raw RNA players, join-capture.mjs), and the two joins are compared. The
// servers count wire ids on their own, so the second server's join should
// be the first's, apart from what the scripts changed in between; and the
// process memory with both.
//   node tools/rust/shared-servers.mjs [--place 1] [--no-scripts]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { joinPlayer } from "./join-capture.mjs";
import { compareCaptures, compareContent } from "./join-compare.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const place = arg("place", "1");
process.env.RUST_PLACES = place;
delete process.env.GAME_ENGINE;
process.env.SERVER_IDLE_MS = "600000";
process.env.DATASTORES ??= "memory";
// With the place's scripts (join-compare.mjs turns them off when it is loaded).
if (!process.argv.includes("--no-scripts")) delete process.env.SERVER_SCRIPTS;
const { createServerPool } = await import("../../gameserver/server-pool.mjs");
const pool = createServerPool({ entry: "gameserver/game-worker.mjs", log: () => {} });
let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };
const rss = (pid) => Number(readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/)[1]) / 1024;

const keys = [place, `${place}:2`];
const joins = [];
const fronts = [];
try {
  for (const [i, key] of keys.entries()) {
    check(await pool.ready(key), `server ${key} ready`);
    const worker = pool.workerOfRoute(pool.routeOf(key));
    check(worker.engine === "rust", `server ${key} on Rust`);
    if (i === 1) check(worker === pool.workerOfRoute(pool.routeOf(keys[0])), "both servers in one process");
    const front = createServer();
    front.on("upgrade", (req, socket, head) => pool.proxy(key, req, socket, head));
    await new Promise((r) => front.listen(0, "127.0.0.1", r));
    fronts.push(front);
    const p = await joinPlayer(pool, key, front.address().port, { userId: 1, userName: "local" });
    const complete = p.records.some((r) => r[0] === 0xf1 && r[1] === 0x72);
    check(complete && !p.rnaClose, `a player joins server ${key}: ${p.records.length} records, complete at ${p.completeMs} ms`);
    joins.push(p);
  }
  const same = compareCaptures(joins[0].records, joins[1].records, { labels: keys });
  const content = compareContent(joins[0].records, joins[1].records, { labels: keys });
  console.log(`  records: ${same.sameRecords}/${same.total} identical; items ${content.total}, only first ${content.onlyA}, only second ${content.onlyB}`);
  for (const l of content.lines.slice(0, 6)) console.log(`    ${l.slice(0, 200)}`);
  check(content.onlyA + content.onlyB < content.total * 0.05, "the two joins carry the same world (under 5% of items differ: the scripts' moving parts)");
  const worker = pool.workerOfRoute(pool.routeOf(place));
  console.log(`  process memory with both servers and a player in each: ${rss(worker.child.pid).toFixed(0)} MB`);
} finally {
  for (const p of joins) p.destroy();
  for (const f of fronts) f.close();
  await pool.shutdown(20000).catch(() => {});
}
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
