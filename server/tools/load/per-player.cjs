// Players join NepGame one by one; after each, the game server collects
// garbage and reports its memory. Then everyone leaves.
const { chromium } = require("playwright"); // node tools/load/per-player.cjs [players] [placeId], with the server running (GAME_PROCESSES=1)
const { execSync } = require("child_process");
const fs = require("fs");
const MAX = Number(process.argv[2] ?? 3);
const place = process.argv[3] ?? "9000010";
const freeMb = () => Math.round(Number(/MemAvailable:\s+(\d+)/.exec(fs.readFileSync("/proc/meminfo", "utf8"))[1]) / 1024);
const scriptsMb = () => { try { return Math.round(Number(execSync("ps -eo rss,args | grep luau-host | grep -v grep | awk '{s+=$1} END {print s}'").toString()) / 1024); } catch { return 0; } };
async function measure(label) {
  const r = await (await fetch("http://localhost:8080/api/servers?gc=1")).json();
  const s = r.servers.find((x) => x.server === place) ?? {};
  const row = { label, players: s.players, processMb: s.memoryMb, heapMb: s.heapMb, buffersMb: s.buffersMb, scriptsMb: scriptsMb(), nodes: s.nodes, destroyed: s.destroyed, listeners: s.listeners, changeListeners: s.changeListeners, clients: s.clients, sessionsAlive: s.sessionsAlive };
  console.log(JSON.stringify(row));
  return row;
}
(async () => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--js-flags=--max-old-space-size=512"] });
  const rows = [await measure("empty")];
  const pages = [];
  for (let n = 1; n <= MAX; n++) {
    if (freeMb() < 3500) { console.log(`stopping: only ${freeMb()} MB free on this machine`); break; }
    const ctx = await browser.newContext({ viewport: { width: 320, height: 240 } });
    const page = await ctx.newPage();
    pages.push(page);
    const t0 = Date.now();
    await page.goto(`http://localhost:8080/play/${place}?renderer=webgl`);
    let ok = false;
    for (let i = 0; i < 200; i++) { if (await page.evaluate(() => { const o = document.getElementById("loading-overlay"); return !o || o.hidden; }).catch(() => false)) { ok = true; break; } await page.waitForTimeout(1000); }
    console.log(`player ${n} ${ok ? "loaded" : "did not load"} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    await page.waitForTimeout(25000); // the join's catch-up and the character settle
    rows.push(await measure(`${n} player(s)`));
  }
  for (const page of pages) await page.context().close();
  await new Promise((r) => setTimeout(r, 40000)); // leaving players are destroyed after 30 s
  rows.push(await measure("everyone left"));
  const first = rows[0], last = rows[rows.length - 2];
  const n = last.players || 0;
  if (n) console.log(`per player: process +${((last.processMb - first.processMb) / n).toFixed(0)} MB (heap +${((last.heapMb - first.heapMb) / n).toFixed(0)} MB, buffers +${((last.buffersMb - first.buffersMb) / n).toFixed(0)} MB), scripts +${((last.scriptsMb - first.scriptsMb) / n).toFixed(0)} MB`);
  await browser.close();
})();
