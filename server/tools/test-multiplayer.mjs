// Multiplayer check: two headless clients in Mansion Tycoon
// (place 9000001; node tools/places/fetch-place.mjs mansion). Client A walks
// a square (tools/client-scripts/mp-probe), client B joins 10 s later and
// watches. Checks: both load and stay connected, each sees the other with a
// different name, B sees A move (physics relay) and its limbs swing (joints).   npm run test:multiplayer
import { fileURLToPath } from "node:url";
import { spawn, execFile } from "node:child_process";
import { mkdirSync, readFileSync, openSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(ROOT, "logs", "multiplayer");
for (const d of ["a", "b"]) mkdirSync(join(OUT, d), { recursive: true });
try {
  await fetch("http://localhost:8080/", { signal: AbortSignal.timeout(1000) });
  console.log("FAIL  harness      port 8080 is already in use; stop the running host first");
  process.exit(1);
} catch {}
const log = openSync(join(OUT, "server.log"), "w");
const server = spawn("node", ["server.mjs"], { cwd: ROOT, stdio: ["ignore", log, log],
  env: { ...process.env, STARTER_PLAYER_SCRIPTS: "mp-probe,chat-probe,loose-probe" } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch("http://localhost:8080/")).ok) break; } catch {} await wait(500); }
  const client = (dir, linger) => run("node", ["tools/e2e.mjs", "--url", `/?placeId=${process.env.MP_PLACE ?? 9000001}&renderer=webgl&flog=Output`,
    "--wait", "60", "--linger", String(linger), "--out", join(OUT, dir)], { cwd: ROOT, timeout: 200000 }).catch((e) => e);
  const a = client("a", 44);
  await wait(10000);
  const b = client("b", 38);
  await Promise.all([a, b]);
} finally {
  server.kill();
}
const lines = (dir) => readFileSync(join(OUT, dir, "console.txt"), "utf8").split("\n")
  .map((l) => /\[mp\] (.*)$/.exec(l)?.[1]).filter(Boolean);
const A = lines("a"), B = lines("b");
const nameOf = (ls) => /^me (\S+)/.exec(ls.find((l) => l.startsWith("me ")) ?? "")?.[1];
const nameA = nameOf(A), nameB = nameOf(B);
check("load", nameA && nameB, `A is ${nameA}, B is ${nameB}`);
check("names", nameA && nameB && nameA !== nameB, `${nameA} / ${nameB}`);
check("A sees B", A.some((l) => l.startsWith(`see ${nameB} `) && !l.endsWith(" nil")), `${A.filter((l) => l.startsWith(`see ${nameB}`)).length} sightings`);
check("B sees A", B.some((l) => l.startsWith(`see ${nameA} `) && !l.endsWith(" nil")), `${B.filter((l) => l.startsWith(`see ${nameA}`)).length} sightings`);
const seen = B.filter((l) => l.startsWith(`see ${nameA} `)).map((l) => l.split(" ")[2].split(",").map(Number)).filter((p) => p.every(Number.isFinite));
const span = seen.length > 1 ? Math.max(...seen.map((p) => Math.hypot(p[0] - seen[0][0], p[2] - seen[0][2]))) : 0;
check("movement", span > 5, `B saw ${nameA} move ${span.toFixed(1)} studs`);
// Limbs: B samples A's right arm relative to its torso every 0.3 s; with
// joint angles relayed, it swings while A walks.
const arms = new Set(B.filter((l) => l.startsWith(`arm ${nameA} `)).map((l) => Math.round(Number(l.split(" ")[2]))));
check("limbs", arms.size >= 5, `B saw ${nameA}'s arm at ${arms.size} different angles`);
// Chat (3.6): every client sends "hello N from <name>" through TextChatService
// (chat-probe); B must receive A's messages from the server.
const chatOf = (dir) => readFileSync(join(OUT, dir, "console.txt"), "utf8").split("\n")
  .map((l) => /\[chat\] received from (\S+): (.*)$/.exec(l)).filter(Boolean);
const heard = chatOf("b").filter((m) => m[1] === nameA);
check("chat", heard.length > 0, `B received ${heard.length} chat messages from ${nameA}${heard[0] ? ` ("${heard[0][2].trim()}")` : ""}`);
// Loose parts (3.4): A pushes the shared part up; B must see it rise, from
// A's simulation relayed by the server (B does not simulate it itself).
const looseOf = (dir) => readFileSync(join(OUT, dir, "console.txt"), "utf8").split("\n")
  .map((l) => /\[loose\] (.*)$/.exec(l)?.[1]).filter(Boolean);
const looseA = looseOf("a"), looseB = looseOf("b");
if (looseA.includes("pushing")) {
  const heights = looseB.filter((l) => l.startsWith("y ")).map((l) => Number(l.split(" ").at(-1)));
  const rise = heights.length ? Math.max(...heights) - Math.min(...heights) : 0;
  check("loose", rise > 3, `B saw the shared loose part move ${rise.toFixed(1)} studs while A pushed it`);
}
const serverLog = readFileSync(join(OUT, "server.log"), "utf8");
const closes = (serverLog.match(/client close code/g) ?? []).length;
const sessions = (serverLog.match(/rna: session \S+ from /g) ?? []).length;
check("connected", sessions === 2, `${sessions} sessions (a reconnect would add one), ${closes} client closes`);
for (const { name, ok, detail } of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(12)} ${detail}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(failed ? `${failed} of ${checks.length} checks failed (logs in logs/multiplayer/)` : `all ${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
