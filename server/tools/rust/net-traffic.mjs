// A real client's traffic, datagrams included, through the Node.js and the
// Rust session and the physics decoders, compared.
// The input is a CLIENT_TRAFFIC_DUMP file the Node.js game server wrote
// (gameserver/traffic-dump.mjs: stream data with its stream id, datagrams,
// game packets; tools/rust/net-client.mjs --engine node --dump makes one).
// Each game process's part of the file is a session (its clock restarts);
// it's replayed frame by frame at its own times (js-session.mjs and the
// Rust session), any ticket accepted, and every whole physics packet the
// session hands the game is decoded (parsePhysicsRecords, and
// parsePhysicsDatagram without a root) by both. Prints counts; 0
// differences wanted.
//
//   cargo build --release --manifest-path native/Cargo.toml -p rbx-net --example captures
//   node tools/rust/net-traffic.mjs <dump.bin>
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FILE = process.argv[2];
if (!FILE) { console.log("usage: node tools/rust/net-traffic.mjs <CLIENT_TRAFFIC_DUMP file>"); process.exit(2); }
const BIN = join(ROOT, "native", "target", "release", "examples", process.platform === "win32" ? "captures.exe" : "captures");
const { runSession } = await import("./js-session.mjs");
const physics = await import(join(ROOT, "gameserver", "physics.mjs"));

const hex = (b) => Buffer.from(b).toString("hex");
const fbits = (x) => { const b = Buffer.alloc(8); b.writeDoubleBE(x); return b.toString("hex"); };
const fs = (list) => (list === null || list === undefined ? null : list.map((v) => (v === null || v === undefined ? null : Number.isNaN(v) ? "NaN" : fbits(v))));
const recordOut = (r) => r && { id: r.id, flags: r.flags, section: r.section, joints: fs(r.joints), position: fs(r.position), rotation: fs(r.rotation),
  orientationCode: r.orientationCode, velocity: fs(r.velocity), angularVelocity: fs(r.angularVelocity), relativeTo: r.relativeTo, end: r.end };
const canon = (v) => JSON.stringify(v, (key, value) => (value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value));
const frame = (type, id, payload = Buffer.alloc(0)) => hex(Buffer.concat([Buffer.of(type), id === undefined ? Buffer.alloc(0) : (() => { const b = Buffer.alloc(4); b.writeUInt32LE(id); return b; })(), payload]));

// The dump, split into sessions where the clock restarts.
const buf = readFileSync(FILE);
const sessions = [];
let current = null, prev = Infinity;
for (let o = 0; o < buf.length;) {
  const kind = buf[o], ms = buf.readDoubleLE(o + 1), n = buf.readUInt32LE(o + 9);
  const payload = buf.subarray(o + 13, o + 13 + n);
  o += 13 + n;
  if (ms < prev) { current = { start: ms, steps: [], open: new Set(), datagrams: 0, streamBytes: 0 }; sessions.push(current); }
  prev = ms;
  const t = Math.floor(ms - current.start);
  if (kind === 3) {
    const id = payload.readUInt32LE(0);
    if (!current.open.has(id)) { current.open.add(id); current.steps.push({ t, f: frame(1, id) }); }
    current.steps.push({ t, f: frame(2, id, payload.subarray(4)) });
    current.streamBytes += payload.length - 4;
  } else if (kind === 2) {
    current.steps.push({ t, f: frame(5, undefined, payload) });
    current.datagrams++;
  }
}

const scenarios = sessions.map((s) => ({ origin: "http://localhost:8080", tickets: [], acceptAny: true, steps: s.steps }));
const mine = scenarios.map((scenario) => {
  const out = runSession(scenario);
  out.tickets = out.tickets.map((line) => line.split(" ").slice(1).join(" ")); // the ticket itself isn't kept
  const decoded = out.game.filter((g) => g.startsWith("phys ")).map((g) => {
    const d = Buffer.from(g.slice(5), "hex");
    return { records: physics.parsePhysicsRecords(d).map(recordOut), first: recordOut(physics.parsePhysicsDatagram(d, null)) };
  });
  return { out, decoded };
});

const child = spawnSync(BIN, ["--scenarios"], { input: scenarios.map((s) => JSON.stringify(s)).join("\n") + "\n", maxBuffer: 1 << 28 });
if (child.error || child.status !== 0) { console.log(`cannot run ${BIN}: ${child.error?.message ?? child.stderr}`); process.exit(1); }
const theirs = child.stdout.toString().split("\n").filter(Boolean).map((l) => JSON.parse(l));

let differences = 0, physicsPackets = 0, records = 0, datagrams = 0;
mine.forEach((m, i) => {
  datagrams += sessions[i].datagrams;
  physicsPackets += m.decoded.length;
  records += m.decoded.reduce((n, d) => n + d.records.length, 0);
  const t = theirs[i];
  for (const key of ["frames", "packets", "tickets", "game"]) {
    if (canon(m.out[key]) !== canon(t?.out?.[key])) { differences++; console.log(`  session ${i}: ${key} differ`); }
  }
  if (canon(m.decoded) !== canon(t?.decoded)) { differences++; console.log(`  session ${i}: physics decode differs`); }
});
for (const [i, s] of sessions.entries()) console.log(`session ${i}: ${s.steps.length} frames (${s.datagrams} datagrams, ${s.streamBytes} stream bytes), ${mine[i].out.frames.length} frames back, ${mine[i].out.packets.length} game packets, ${mine[i].decoded.length} physics packets`);
console.log(`${sessions.length} sessions, ${datagrams} datagrams, ${physicsPackets} physics packets, ${records} assembly records decoded`);
console.log(`${differences} differences`);
process.exit(differences ? 1 : 0);
