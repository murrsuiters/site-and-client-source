// Runs the capture test place (tools/capture/test-place) on this server and
// compares its "[test]" output with a stock run on real Roblox servers
// (tools/capture/test-place/expected/stock-v6.txt).
//
//   node tools/testplace.mjs            (or: npm run test:place)
//   node tools/testplace.mjs --compare  (only compare logs/testplace again)
//
// Lines are compared without times, player names and per-second samples
// (mover / me lines). The report lists, per area, which stock lines we
// produce and which we don't, and our lines that stock never printed.
// Needs port 8080 free and WebClient.wasm. Output in logs/testplace/.
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(ROOT, "logs", "testplace");
const EXPECTED = join(ROOT, "tools", "capture", "test-place", "expected", "stock-v6.txt");
mkdirSync(OUT, { recursive: true });

if (!process.argv.includes("--compare")) {
  try {
    await fetch("http://localhost:8080/", { signal: AbortSignal.timeout(1000) });
    console.log("port 8080 is already in use; stop the running host first");
    process.exit(1);
  } catch {}
  const log = openSync(join(OUT, "server.log"), "w");
  const server = spawn("node", ["server.mjs"], { cwd: ROOT, stdio: ["ignore", log, log],
    env: { ...process.env, PLACE_FILE: "tools/capture/test-place/PrivateServerTest.rbxlx" } });
  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch("http://localhost:8080/")).ok) break; } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
    try {
      execFileSync("node", ["tools/e2e.mjs", "--url", "/?placeId=1818&renderer=webgl&flog=Output", "--wait", "60",
        "--linger", "105", "--out", OUT], { cwd: ROOT, timeout: 240000, stdio: "ignore" });
    } catch {}
  } finally {
    server.kill();
  }
}

// --- collect ----------------------------------------------------------------
const ours = [];
for (const line of readFileSync(join(OUT, "server.log"), "utf8").split("\n")) {
  const i = line.indexOf("[luau print] [test]");
  if (i >= 0) ours.push("S " + line.slice(i + 13));
}
for (const line of readFileSync(join(OUT, "console.txt"), "utf8").split("\n")) {
  const i = line.indexOf("[test]");
  if (i >= 0 && !line.includes("[test] relay")) ours.push("C " + line.slice(i).trim());
}
const stock = readFileSync(EXPECTED, "utf8").split("\n").filter(Boolean).map((l) => l.replace(/^\s*[\d.]+s /, ""));

// --- normalize ---------------------------------------------------------------
const nameOf = (lines) => {
  for (const l of lines) { const m = /server PlayerAdded (\S+)/.exec(l); if (m) return m[1]; }
  return null;
};
function normalize(lines) {
  const name = nameOf(lines);
  return lines
    .filter((l) => !/\[test\] (mover t=|me t=|mover seen|server ready)/.test(l))
    .map((l) => (name ? l.split(name).join("Player1") : l)
      .replace(/ at -?[\d.]+/g, "")
      .replace(/PlayerAdded Player1 \d+/, "PlayerAdded Player1 <id>")
      .replace(/\s+$/, ""));
}
const area = (l) => {
  const m = /\[test\] (\S+)/.exec(l);
  const word = m?.[1] ?? "?";
  if (word === "client" || word === "server") {
    const next = /\[test\] \S+ (\S+)/.exec(l)?.[1] ?? "";
    if (/^(dm)$/.test(next)) return "datamodel";
    if (/Event|Function|AskClient|Unreliable|fired|got/.test(l)) return "remotes";
    if (/Character|Died|PlayerAdded|PlayerRemoving|Respawn|character children/.test(l)) return "lifecycle";
    return next;
  }
  return { dm: "datamodel", api: "api", tool: "tool", autorun: "autorun", kill: "lifecycle", reload: "lifecycle",
    velocity: "pads", teleport: "pads", RespawnTime: "lifecycle" }[word] ?? word;
};

const want = normalize(stock), have = normalize(ours);
const pool = new Map();
for (const l of have) pool.set(l, (pool.get(l) ?? 0) + 1);
const byArea = new Map();
const get = (a) => byArea.get(a) ?? byArea.set(a, { ok: [], missing: [], extra: [] }).get(a);
for (const l of want) {
  if (pool.get(l) > 0) { pool.set(l, pool.get(l) - 1); get(area(l)).ok.push(l); }
  else get(area(l)).missing.push(l);
}
const wantSet = new Set(want);
for (const l of new Set(have)) if (!wantSet.has(l)) get(area(l)).extra.push(l);

let okTotal = 0, wantTotal = 0;
const report = [];
for (const [name, r] of [...byArea].sort()) {
  okTotal += r.ok.length; wantTotal += r.ok.length + r.missing.length;
  report.push(`${name.padEnd(10)} ${r.ok.length}/${r.ok.length + r.missing.length}`);
  for (const l of [...new Set(r.missing)].slice(0, 12)) report.push(`   missing ${l}`);
  for (const l of r.extra.slice(0, 8)) report.push(`   ours    ${l}`);
}
report.push(`total      ${okTotal}/${wantTotal} stock lines matched (${ours.length} lines from our run)`);
writeFileSync(join(OUT, "report.txt"), report.join("\n") + "\n");
console.log(report.map((l) => l.slice(0, 170)).join("\n"));
