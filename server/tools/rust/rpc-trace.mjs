// The Rust runtime's answers against the Node.js runtime's.
//
// For each place: the Node.js game process runs it with scripts and
// RPC_TRACE on (gameserver/rpc-trace.mjs: every line between the host and
// luau-host, every call into the runtime from outside, every timer), while
// players join (join-capture.mjs's raw RNA players) and, with --session,
// do things; then native/target/release/trace-replay feeds the same
// inputs to the Rust runtime (native/scripts) in the same order, on the
// same place made ready as reggie-game makes it, and compares every answer.
//
//   node tools/rust/rpc-trace.mjs [--places 1818,9000001] [--players 2] [--dir <traces dir>] [--replay-only]
//   node tools/rust/rpc-trace.mjs --replay <trace.jsonl>
//
// Both runs set RPC_DETERMINISTIC=1 (the JobId and BrickColor.random()
// from a fixed seed); the Rust replay's clock is the trace's. DataStores
// are kept in memory (DATASTORES=memory). Build first: cargo build --release
// -p rbx-scripts (in native/).
import { spawnSync } from "node:child_process";  // (the replay only)
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const REPLAY = join(ROOT, "native", "target", "release", `trace-replay${process.platform === "win32" ? ".exe" : ""}`);

function replay(file) {
  const r = spawnSync(REPLAY, [file, "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  try { return JSON.parse(r.stdout.trim().split("\n").pop()); } catch { return { error: (r.stderr || r.stdout).slice(-2000) }; }
}

function show(file, result) {
  if (result.error) { console.log(`${file}: replay failed: ${result.error}`); return 1; }
  console.log(`${file}: ${result.requests} requests, ${result.lines} lines compared, ${result.differences} differences`);
  for (const line of result.first ?? []) console.log(`  ${line}`);
  return result.differences ? 1 : 0;
}

if (!existsSync(REPLAY)) {
  console.log(`${REPLAY} is not built: cd native && cargo build --release -p rbx-scripts`);
  process.exit(2);
}

const single = arg("replay", null);
if (single) process.exit(show(single, replay(single)));

const dir = arg("dir", join(ROOT, "logs", "rpc-trace"));
mkdirSync(dir, { recursive: true });
const places = arg("places", "1818,9000001,9000002,9000003,1,9000010,9000021").split(",");
const players = Number(arg("players", "1"));
let failed = 0;
for (const place of places) {
  const prefix = join(dir, `node-${place}`);
  if (!process.argv.includes("--replay-only")) {
    for (const f of readdirSync(dir)) if (f.startsWith(`node-${place}-`)) rmSync(join(dir, f));
    // The game process (the server pool's child) reads these when it starts.
    Object.assign(process.env, { RPC_TRACE: prefix, RPC_DETERMINISTIC: "1", DATASTORES: "memory" });
    // The raw players send nothing after joining: they must not time out
    // while the others join (Node.js forgets destroyed place instances when
    // a player leaves, so a later join would get no removals for them:
    // the Node.js runtime's notes). They leave at the end.
    process.env.SESSION_TIMEOUT ??= "600000";
    const { captureJoins } = await import(join(ROOT, "tools", "rust", "join-capture.mjs"));
    const list = Array.from({ length: players }, (_, i) => ({ userId: i + 1, userName: i ? `Player${i + 1}` : "local" }));
    const t0 = Date.now();
    // (Tycoons never go quiet: each player is followed until 5 s after its completion tags.)
    await captureJoins({ engine: "node", place, players: list, quietMs: 3000, afterCompleteMs: 5000 }).catch((error) => console.log(`${place}: ${error.message}`));
    console.log(`${place}: Node.js run with the trace in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  const files = readdirSync(dir).filter((f) => f.startsWith(`node-${place}-`) && f.endsWith(".jsonl")).map((f) => join(dir, f));
  for (const file of files) failed += show(file, replay(file));
}
process.exit(failed ? 1 : 0);
