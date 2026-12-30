// Test vectors for the Rust network crate (native/net):
// runs the Node.js server's own code (gameserver/protocol.mjs, physics.mjs,
// rna.mjs with rna-control.mjs, datagrams.mjs and rna-game.mjs attached,
// physics-sender.mjs, movement-relay.mjs, local-motion.mjs) over many
// generated inputs (zero, negative, large, NaN, long strings, truncated and
// mutated packets, whole sessions frame by frame) and writes each input
// with the exact JS output to native/target/net-vectors.jsonl (about 20 MB,
// not kept in git), one JSON object per line. `cargo test --release` (in
// native/: net/tests/vectors.rs) runs this first, then the Rust code over
// the same inputs, and wants the same bytes and numbers.
//
//   node tools/rust/net-vectors.mjs [--out file] [--seed n]
//
// Numbers that must match bit for bit are written as the hex of their
// IEEE-754 double ("f" values), so -0 and NaN survive JSON. The output is
// deterministic for a seed: rerunning it gives the same file.
import { EventEmitter } from "node:events";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const OUT = opt("--out", join(ROOT, "native", "target", "net-vectors.jsonl"));
const SEED = Number(opt("--seed", 1234));
// A child run that only writes session vectors under other settings (RNA_CONTROL=0, DATAGRAM_PING=0).
const SESSIONS_ONLY = args.includes("--sessions-only");

process.env.JOIN_DUMP = "0";
process.env.LOG_CLIENT_PACKETS = "1";
delete process.env.CLIENT_TRAFFIC_DUMP;
delete process.env.DATAGRAM_REPLAY;
delete process.env.PHYS07;

const gs = (file) => join(ROOT, "gameserver", file);
const protocol = await import(gs("protocol.mjs"));
const physics = await import(gs("physics.mjs"));
const { runSession } = await import("./js-session.mjs");
const { createPhysicsSender } = await import(gs("physics-sender.mjs"));
const { createMovementRelay } = await import(gs("movement-relay.mjs"));
const { attachLocalMotion } = await import(gs("local-motion.mjs"));

// ---------------------------------------------------------------------------
// helpers

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const int = (n) => Math.floor(rng() * n); // 0..n-1
const pick = (list) => list[int(list.length)];
const chance = (p) => rng() < p;
const bytes = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = int(256); return b; };
const hex = (b) => Buffer.from(b).toString("hex");
const f = (x) => { const b = Buffer.alloc(8); b.writeDoubleBE(x); return b.toString("hex"); };
const fs = (list) => (list === null || list === undefined ? null : list.map((v) => (v === null || v === undefined ? null : f(v))));
const unf = (bits) => Buffer.from(bits, "hex").readDoubleBE(0);
const u32le = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u32be = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
const rec = (body) => Buffer.concat([u32be(0x80000000 + body.length), body]);
const lines = [];
const counts = {};
const emit = (k, o) => { lines.push(JSON.stringify({ k, ...o })); counts[k] = (counts[k] ?? 0) + 1; };
const attempt = (fn) => { try { return { ok: fn() }; } catch (error) { return { err: error.code ?? error.name ?? "Error" }; } };

// Interesting doubles: exact powers of two and their neighbours, around the
// encoders' range boundaries (2^k / 1.0001), zeros, NaN, infinities.
function nextUp(x) { const b = Buffer.alloc(8); b.writeDoubleBE(x); let v = b.readBigUInt64BE(0); v += x >= 0 ? 1n : -1n; b.writeBigUInt64BE(v); return b.readDoubleBE(0); }
function nextDown(x) { const b = Buffer.alloc(8); b.writeDoubleBE(x); let v = b.readBigUInt64BE(0); v += x > 0 ? -1n : 1n; b.writeBigUInt64BE(v); return b.readDoubleBE(0); }
function edgyNumber() {
  const k = int(70) - 35;
  const base = 2 ** k;
  switch (int(9)) {
    case 0: return base;
    case 1: return nextUp(base);
    case 2: return nextDown(base);
    case 3: return base / 1.0001;
    case 4: return nextUp(base / 1.0001);
    case 5: return nextDown(base / 1.0001);
    case 6: return pick([0, -0, NaN, Infinity, -Infinity, 1e-6, 1e-7, 5e-324, 1.7976931348623157e308]);
    case 7: return (rng() - 0.5) * 2 ** (int(40) - 10);
    default: return Math.round((rng() - 0.5) * 2 ** int(34));
  }
}
const signed = (x) => (chance(0.5) ? -x : x);

// ---------------------------------------------------------------------------
// JS number semantics the ports rely on

function mathVectors() {
  for (let i = 0; i < 6000; i++) {
    const x = i < 3000 ? Math.abs(edgyNumber()) * (chance(0.02) ? -1 : 1) : rng() * 2 ** (int(60) - 30);
    emit("log2", { x: f(x), y: f(Math.log2(x)) });
  }
  for (let i = 0; i < 2000; i++) {
    const a = signed(edgyNumber()), b = chance(0.1) ? 0 : signed(edgyNumber());
    emit("hypot", { x: [f(a), f(b)], y: f(Math.hypot(a, b)) });
  }
  for (let i = 0; i < 2000; i++) {
    const x = chance(0.3) ? int(2000) / 2 - 500 : signed(edgyNumber());
    emit("round", { x: f(x), y: f(Math.round(x)), i32: x | 0, u32: x >>> 0 });
  }
  emit("round", { x: f(0.49999999999999994), y: f(Math.round(0.49999999999999994)), i32: 0, u32: 0 });
}

// ---------------------------------------------------------------------------
// protocol.mjs

function randomString(maxLength) {
  const n = int(maxLength + 1);
  let s = "";
  for (let i = 0; i < n; i++) {
    const r = rng();
    if (r < 0.7) s += String.fromCharCode(32 + int(95));
    else if (r < 0.85) s += String.fromCodePoint(0x80 + int(0x780));
    else if (r < 0.95) s += String.fromCodePoint(0x800 + int(0xd000 - 0x800));
    else s += String.fromCodePoint(0x10000 + int(0x10000));
  }
  return s;
}

function writerVectors() {
  const weird = () => pick([0, -0, -1, 255, 256, 65535, 65536, 0xffffff, 0x1000000, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 40 + 5, -(2 ** 31), 3.7, -3.7, NaN, Infinity, -Infinity, 1e21]);
  for (let i = 0; i < 400; i++) {
    const w = new protocol.Writer();
    const ops = [];
    const n = 1 + int(12);
    for (let j = 0; j < n; j++) {
      const op = pick(["u8", "u16be", "u24le", "u32be", "u32le", "u64be", "bytes", "varString"]);
      if (op === "bytes") { const b = bytes(int(40)); w.bytes(b); ops.push([op, hex(b)]); }
      else if (op === "varString") { const s = chance(0.05) ? randomString(20000) : randomString(chance(0.2) ? 300 : 20); w.varString(s); ops.push([op, s]); }
      else if (op === "u64be") { const v = chance(0.5) ? BigInt(int(2 ** 31)) * BigInt(int(2 ** 31)) * BigInt(1 + int(4)) : BigInt(int(1000)); const c = v & ((1n << 64n) - 1n); w.u64be(c); ops.push([op, c.toString()]); }
      else { const v = chance(0.4) ? weird() : int(2 ** 32); w[op](v); ops.push([op, f(v)]); }
    }
    emit("writer", { ops, out: hex(w.build()) });
  }
}

function readerVectors() {
  for (let i = 0; i < 1500; i++) {
    let buf;
    if (chance(0.3)) {
      // A well-formed-ish buffer: strings and numbers.
      const w = new protocol.Writer();
      for (let j = int(6); j >= 0; j--) { if (chance(0.5)) w.varString(randomString(chance(0.1) ? 200 : 12)); else w.u32be(int(2 ** 32)); }
      buf = w.build();
      if (chance(0.3)) buf = buf.subarray(0, int(buf.length + 1));
    } else if (chance(0.3)) {
      // Long varint lengths (shifts past 32, negative lengths).
      buf = Buffer.concat([Buffer.from(Array.from({ length: 1 + int(7) }, () => 0x80 | int(128))), Buffer.of(int(128)), bytes(int(30))]);
    } else buf = bytes(int(60));
    const r = new protocol.Reader(buf);
    const ops = [];
    const out = [];
    let error = null;
    for (let j = 0; j < 1 + int(14) && !error; j++) {
      const op = pick(["u8", "u16be", "u24le", "u32be", "u32le", "u64be", "bytes", "varString", "varString", "remaining"]);
      try {
        if (op === "bytes") { const n = chance(0.15) ? -int(80) : int(20); ops.push([op, n]); out.push(hex(r.bytes(n))); }
        else if (op === "remaining") { ops.push([op]); out.push(r.remaining); }
        else {
          ops.push([op]);
          const v = r[op]();
          out.push(v === undefined ? null : typeof v === "bigint" ? v.toString() : v);
        }
      } catch (e) { error = e.code ?? e.name; }
    }
    emit("reader", { buf: hex(buf), ops, out, err: error, offset: r.offset });
  }
}

function dataVectors() {
  for (let i = 0; i < 400; i++) {
    const subs = [];
    for (let j = int(5); j >= 0; j--) {
      const id = pick([0x0b, 0x05, 0x06, 0x02, 0x03, int(256)]);
      let payload;
      if (id === 0x0b) payload = chance(0.4) ? protocol.buildJoinData() : protocol.buildJoinData(Array.from({ length: 1 + int(4) }, () => bytes(int(40))));
      else if (id === 0x05 || id === 0x06) payload = bytes(8);
      else payload = bytes(int(10));
      subs.push({ id, payload });
    }
    const body = protocol.buildData(subs);
    emit("buildData", { subs: subs.map((s) => [s.id, hex(s.payload)]), out: hex(body) });
    let scanned = chance(0.3) ? body.subarray(0, int(body.length + 1)) : chance(0.2) ? bytes(int(30)) : body;
    const res = attempt(() => protocol.scanData(scanned).map((s) => [s.id, s.name, s.at]));
    emit("scanData", { body: hex(scanned), ...res });
  }
}

function joinDataVectors() {
  for (let i = 0; i < 120; i++) {
    const records = chance(0.1) ? [] : Array.from({ length: 1 + int(8) }, () => (chance(0.3) ? Buffer.alloc(int(500), int(3)) : bytes(int(300))));
    const body = protocol.buildJoinData(records);
    emit("joinData", { records: records.map(hex), body: hex(body) });
    let probe = body;
    if (chance(0.3)) probe = body.subarray(0, int(body.length + 1));
    else if (chance(0.15)) { probe = Buffer.from(body); if (probe.length > 12) probe[12 + int(probe.length - 12)] ^= 0xff; }
    const res = attempt(() => { const p = protocol.parseJoinData(probe); return [p.count, hex(p.raw)]; });
    emit("parseJoinData", { body: hex(probe), ...res });
  }
}

function syncVectors() {
  for (let i = 0; i < 500; i++) {
    const base = pick([0, 0xc, 0x50, 0xa0, 0x900, 0xffffffff, int(2 ** 32), int(16) << int(12)]) >>> 0;
    const fields = {
      marker: int(256), schemaVersion: int(2 ** 32), flags: int(256),
      requestedFlags: Array.from({ length: int(5) }, () => randomString(chance(0.1) ? 200 : 15)),
      joinData: chance(0.1) ? protocol.buildJoinDataString({ userId: int(1e6), userName: randomString(10) }) : randomString(chance(0.1) ? 400 : 30),
      versionId: [base, int(2 ** 32), int(2 ** 32), int(2 ** 32), int(2 ** 32)]
    };
    const out = protocol.buildProtocolSync(fields);
    emit("buildSync", { fields, out: hex(out) });
    let probe = out;
    if (chance(0.3)) probe = out.subarray(0, int(out.length + 1));
    else if (chance(0.2)) probe = bytes(int(80));
    const res = attempt(() => { const s = protocol.parseProtocolSync(probe); return { ...s, marker: s.marker ?? null, flags: s.flags ?? null }; });
    emit("parseSync", { payload: hex(probe), ...res });
  }
}

// rna-game.mjs onPacket's SUBMIT_TICKET read, verbatim.
function submitTicket(packet) {
  let at = 1, zigzag = 0, shift = 0, byte;
  do { byte = packet[at++]; zigzag += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80 && at < packet.length);
  const ticketUserId = zigzag % 2 ? -(zigzag + 1) / 2 : zigzag / 2;
  const length = packet[at];
  if (!length || length >= 0x80 || packet.length < at + 1 + length) return null;
  return { userId: ticketUserId, ticket: packet.toString("latin1", at + 1, at + 1 + length) };
}
function zigzagBytes(n) {
  let z = BigInt(n < 0 ? -2 * n - 1 : 2 * n);
  const out = [];
  do { let b = Number(z & 0x7fn); z >>= 7n; if (z) b |= 0x80; out.push(b); } while (z);
  return Buffer.from(out);
}
function ticketPacket(userId, ticket, extra = Buffer.alloc(0)) {
  const t = Buffer.from(ticket, "latin1");
  return Buffer.concat([Buffer.of(0x8a), zigzagBytes(userId), Buffer.of(t.length), t, extra]);
}
function ticketVectors() {
  for (let i = 0; i < 600; i++) {
    let p;
    const r = rng();
    if (r < 0.5) p = ticketPacket(signed(int(2 ** 31)), Buffer.from(bytes(1 + int(80))).toString("latin1"), bytes(int(20)));
    else if (r < 0.6) p = Buffer.concat([Buffer.of(0x8a), Buffer.alloc(1 + int(200), 0x80 | int(128)), bytes(int(10))]);
    else if (r < 0.8) { p = ticketPacket(int(1000), "x".repeat(1 + int(130))); p = p.subarray(0, int(p.length + 1)); }
    else p = Buffer.concat([Buffer.of(0x8a), bytes(int(40))]);
    if (!p.length) p = Buffer.of(0x8a);
    const got = submitTicket(p);
    emit("ticket", { packet: hex(p), out: got && { userId: f(got.userId), ticket: Buffer.from(got.ticket, "latin1").toString("hex") } });
  }
}

// ---------------------------------------------------------------------------
// physics.mjs

const randomQuat = () => { const q = [rng() - 0.5, rng() - 0.5, rng() - 0.5, rng() - 0.5]; const n = Math.hypot(...q) || 1; return q.map((v) => v / n); };
const quatToMatrix = ([x, y, z, w]) => [
  1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
  2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
  2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
function randomRotation() {
  const r = rng();
  if (r < 0.6) return quatToMatrix(randomQuat());
  if (r < 0.7) return pick([[1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 1, 0, 1, 0, -1, 0, 0], [-1, 0, 0, 0, 1, 0, 0, 0, -1], [1, 0, 0, 0, -1, 0, 0, 0, -1], [-1, 0, 0, 0, -1, 0, 0, 0, 1]]);
  if (r < 0.8) { const a = rng() * 1e-3; return quatToMatrix([Math.cos(a), Math.sin(a), 0, 1e-9]); }
  if (r < 0.9) return Array.from({ length: 9 }, () => (rng() - 0.5) * 4);
  return Array.from({ length: 9 }, () => pick([NaN, 0, -0, 1, Infinity]));
}
const randomVector = (scale) => [0, 1, 2].map(() => (chance(0.1) ? pick([0, -0, NaN, Infinity, 2 ** int(20)]) : (rng() - 0.5) * scale));
function randomPosition() {
  const r = rng();
  if (r < 0.3) return [0, 1, 2].map(() => signed(edgyNumber()));
  const scale = 2 ** (int(36) - 4);
  return [0, 1, 2].map(() => (chance(0.05) ? pick([0, -0]) : (rng() - 0.5) * 2 * scale));
}
const recordOut = (r) => r && { flags: r.flags, section: r.section, joints: fs(r.joints), position: fs(r.position), rotation: fs(r.rotation),
  orientationCode: r.orientationCode, velocity: fs(r.velocity), angularVelocity: fs(r.angularVelocity), relativeTo: r.relativeTo, end: r.end };

// A record body as the client writes one (joints, orientation codes, compact velocities).
function clientRecord() {
  const flags = pick([0x20, 0x21, 0x2f, 0x60, 0x40, 0x00, int(256)]);
  const parts = [Buffer.of(0x00, 0x01, flags)];
  if (!(flags & 0x40)) {
    const n = chance(0.05) ? 17 + int(5) : pick([0, 6, 6, 15, int(17)]);
    parts.push(Buffer.of(n));
    for (let i = 0; i < n; i++) parts.push(chance(0.5) ? Buffer.of(0) : Buffer.concat([Buffer.of(2), u32le(int(2 ** 32))]));
  }
  const orientation = pick([0, 0, 1, 6, 10, 13, int(16)]);
  const section = (int(8) << 4) | orientation;
  parts.push(Buffer.of(section));
  try { parts.push(physics.encodePosition(randomPosition().map((v) => (Number.isFinite(v) ? v : 1)))); } catch { parts.push(Buffer.of(0x08, 1, 2, 3, 4)); }
  if (orientation === 0) parts.push(bytes(6));
  const size = flags & 0x40 ? 3 : 5;
  if (!(section & 0x40)) parts.push(bytes(size));
  if (!(section & 0x20)) parts.push(bytes(size));
  parts.push(chance(0.7) ? Buffer.of(0) : chance(0.9) ? Buffer.concat([Buffer.of(1), u32le(int(2 ** 32))]) : Buffer.of(int(256)));
  return Buffer.concat(parts);
}
function physicsDatagram(ids) {
  const head = Buffer.alloc(21);
  head[0] = int(16); head[1] = int(64); head[2] = 0; head[3] = chance(0.95) ? 0x1b : int(256);
  head.writeUInt32LE(int(2 ** 32), 4); head.writeUInt32LE(418, 8); head.writeUInt32LE(int(2 ** 32), 12);
  head[20] = chance(0.95) ? 0xf8 : int(256);
  const parts = [head];
  for (let list = 1 + int(2); list > 0; list--) {
    for (let i = int(4); i >= 0; i--) parts.push(Buffer.of(1), u32le(pick(ids)), clientRecord());
    parts.push(Buffer.of(0));
  }
  let d = Buffer.concat(parts);
  if (chance(0.2)) d = d.subarray(0, int(d.length + 1));
  if (chance(0.15)) { d = Buffer.from(d); d[int(d.length)] ^= 1 << int(8); }
  return d;
}

function physicsVectors() {
  for (let i = 0; i < 3000; i++) {
    const at = int(4);
    const buf = Buffer.concat([bytes(at), Buffer.of(int(256)), bytes(int(10))]);
    const r = physics.decodePosition(buf, at);
    emit("decodePosition", { buf: hex(buf), at, out: r && { p: fs(r.position), len: r.length } });
  }
  for (let i = 0; i < 1500; i++) {
    const b = bytes(6);
    emit("decodeRotation", { buf: hex(b), out: fs(physics.decodeRotation(b, 0)) });
    const v = bytes(5);
    emit("decodeVector5", { buf: hex(v), out: fs(physics.decodeVector5(v, 0)) });
  }
  for (let i = 0; i < 4000; i++) {
    const p = randomPosition();
    const res = attempt(() => hex(physics.encodePosition(p)));
    emit("encodePosition", { p: fs(p), ...res });
  }
  for (let i = 0; i < 3000; i++) {
    const m = randomRotation();
    emit("encodeRotation", { m: fs(m), out: hex(physics.encodeRotation(m)) });
    const v = randomVector(2 ** (int(20) - 4));
    emit("encodeVector5", { v: fs(v), out: hex(physics.encodeVector5(v)) });
  }
  for (let i = 0; i < 2000; i++) {
    let b = clientRecord();
    if (chance(0.2)) b = b.subarray(0, int(b.length + 1));
    if (chance(0.1)) { b = Buffer.from(b); if (b.length) b[int(b.length)] = int(256); }
    const at = int(3);
    const buf = Buffer.concat([bytes(at), b]);
    emit("parseRecord", { buf: hex(buf), at, out: recordOut(physics.parseCharacterRecord(buf, at)) });
  }
  for (let i = 0; i < 1500; i++) {
    const ids = [int(5000), int(5000), 2 ** 32 - 1];
    const d = physicsDatagram(ids);
    const root = chance(0.3) ? null : chance(0.8) ? pick(ids) : int(5000);
    emit("physicsRecords", { d: hex(d), out: physics.parsePhysicsRecords(d).map((r) => ({ id: r.id, ...recordOut(r) })) });
    const got = physics.parsePhysicsDatagram(d, root);
    emit("physicsDatagram", { d: hex(d), root, out: got && { id: got.id, ...recordOut(got) } });
  }
  for (let i = 0; i < 1500; i++) {
    const record = { flags: pick([0x20, 0x21, int(256)]), position: randomPosition(), rotation: chance(0.5) ? randomRotation() : null,
      velocity: chance(0.5) ? randomVector(100) : null, angularVelocity: chance(0.5) ? randomVector(10) : null,
      relativeTo: chance(0.5) ? null : pick([0, int(2 ** 32)]) };
    emit("encodeRecord", { r: { ...record, position: fs(record.position), rotation: fs(record.rotation), velocity: fs(record.velocity), angularVelocity: fs(record.angularVelocity) },
      ...attempt(() => hex(physics.encodeRecord(record))) });
    const a1 = { step: int(2 ** 32), id: int(2 ** 32), classId: int(65536), position: record.position, rotation: record.rotation, velocity: record.velocity,
      angularVelocity: record.angularVelocity, clockOffset: chance(0.5) ? 0x7fffffff : int(2 ** 32) - 2 ** 31 };
    emit("encodeA1", { r: { ...a1, position: fs(a1.position), rotation: fs(a1.rotation), velocity: fs(a1.velocity), angularVelocity: fs(a1.angularVelocity) },
      ...attempt(() => hex(physics.encodeA1Item(a1))) });
  }
  for (let i = 0; i < 300; i++) {
    const records = Array.from({ length: int(4) }, () => ({ id: int(2 ** 32), flags: pick([0x20, 0x21]), position: randomPosition(),
      rotation: chance(0.5) ? randomRotation() : null, velocity: chance(0.5) ? randomVector(50) : null, angularVelocity: null, relativeTo: chance(0.3) ? int(1000) : null }));
    const clock = int(2 ** 32), seq = int(2 ** 32);
    emit("encodeItem", { records: records.map((r) => ({ ...r, position: fs(r.position), rotation: fs(r.rotation), velocity: fs(r.velocity) })), clock, seq,
      ...attempt(() => hex(physics.encodePhysicsItem(records, { clock, seq }))) });
  }
  for (let i = 0; i < 1000; i++) {
    const position = randomPosition(), cframe = [...randomVector(1000), ...randomRotation()], rotation = randomRotation();
    emit("toWorld", { p: fs(position), c: fs(cframe), r: fs(rotation), world: fs(physics.toWorld(position, cframe)), rot: fs(physics.rotationToWorld(rotation, cframe)) });
  }
}

// ---------------------------------------------------------------------------
// Sessions: rna.mjs + rna-game.mjs + datagrams.mjs + rna-control.mjs, frame by frame (js-session.mjs).

const BASE_TIME = 1_700_000_000_000;
const realNow = Date.now;
const realSetInterval = globalThis.setInterval, realClearInterval = globalThis.clearInterval;

const frame = (type, id, payload = Buffer.alloc(0)) => hex(Buffer.concat([Buffer.of(type), id === undefined ? Buffer.alloc(0) : u32le(id), payload]));
function chunks(buf) {
  const out = [];
  for (let at = 0; at < buf.length;) { const n = chance(0.5) ? buf.length - at : 1 + int(Math.min(40, buf.length - at)); out.push(buf.subarray(at, at + n)); at += n; }
  return out;
}
const seqVarint = (n) => (n < 64 ? Buffer.of(n) : Buffer.of(0x40 | (n >> 8), n & 0xff));

function scenario(kind) {
  const steps = [];
  let t = 0;
  const step = (o) => { t += int(3) === 0 ? int(400) : int(30); steps.push({ t, ...o }); };
  const stream = (id, bytes) => { step({ f: frame(1, id) }); for (const c of chunks(bytes)) step({ f: frame(2, id, c) }); };
  const origin = pick(["http://localhost:8080", "http://localhost:8080", "http://127.0.0.1:8080", null]);
  const tickets = [
    { ticket: "good-ticket-1", origin: "http://localhost:8080", placeId: 1818, userId: 1 },
    { ticket: "good-ticket-2", origin: "http://127.0.0.1:8080", placeId: 1818, userId: 2 },
    { ticket: "no-origin", origin: null, placeId: 7, userId: 3 }
  ];
  const dataLane = pick([2, 2, 2, 5, 9]), syncLane = pick([10, 10, 3]), physLanes = [4, 6, 8];
  // Control streams: class 4 with its lanes, class 0 with time sync.
  if (kind !== "nocontrol") {
    const lanes = [rec(Buffer.of(0, 0)), rec(Buffer.concat([Buffer.of(2, 4), u32be(3), u32be(dataLane)]))];
    for (const [i, lane] of physLanes.entries()) lanes.push(rec(Buffer.concat([Buffer.of(2, 4), u32be(5 + i), u32be(lane)])));
    if (chance(0.1)) lanes.push(rec(Buffer.concat([Buffer.of(2, 4), u32be(9), u32be(0xfffffff0)])));
    if (chance(0.1)) lanes.push(rec(Buffer.of(2, 2, 1)));
    if (chance(0.05)) lanes.push(u32be(5));
    stream(0, Buffer.concat([Buffer.of(6, 1, 4), Buffer.from("ctrl"), ...lanes]));
    stream(4, Buffer.concat([Buffer.of(6, 1, 0), Buffer.from("ctrl"), rec(Buffer.of(0, 0)), rec(Buffer.concat([Buffer.of(2, 0), u32be(11), u32be(syncLane)]))]));
    if (chance(0.2)) stream(16, Buffer.concat([Buffer.of(6, 1, 6), Buffer.from("ctrl"), rec(Buffer.of(0, 0)), rec(Buffer.concat([Buffer.of(2, 6), u32be(1), u32be(14)]))]));
    if (chance(0.1)) stream(20, Buffer.concat([Buffer.of(6, 1, 2), Buffer.from("ctrl"), rec(Buffer.concat([Buffer.of(2, 2), u32be(1), u32be(30)]))]));
  }
  // Other channels the client opens.
  if (chance(0.5)) stream(12, Buffer.concat([Buffer.of(6, 1, 4, 0, 0, 0, 10), rec(bytes(1 + int(40)))]));
  // The game channel.
  const game = [];
  const ticket = pick(["good-ticket-1", "good-ticket-2", "no-origin", "bad-ticket", "good-ticket-1"]);
  if (!chance(0.1)) game.push(rec(Buffer.concat([Buffer.of(0x90), bytes(30)])));
  if (!chance(0.1)) game.push(rec(Buffer.concat([Buffer.of(0x92), bytes(8)])));
  if (chance(0.3)) game.push(rec(ticketPacket(1, "bad-ticket")));
  game.push(rec(ticketPacket(pick([1, 2, 3, 99]), ticket, bytes(int(10)))));
  if (chance(0.3)) game.push(rec(ticketPacket(2, "good-ticket-2")));
  for (let i = int(5); i > 0; i--) game.push(rec(Buffer.concat([Buffer.of(pick([0xf1, 0x8f, 0x83, 0x58])), bytes(int(60))])));
  if (chance(0.05)) game.push(u32be(0x80000000));
  if (chance(0.05)) game.push(u32be(0x80000000 + 9 * 1024 * 1024));
  const gameStream = Buffer.concat([Buffer.of(6, 1, 4, 0, 0, 0, 1), ...game]);
  if (chance(0.1)) stream(24, Buffer.concat([Buffer.of(6, 1, 4, 0, 0, 0), bytes(3)]));
  stream(8, gameStream);
  // Datagrams: pings, time sync, physics (whole, fragmented, broken), junk.
  let seq = int(70);
  for (let i = 4 + int(20); i > 0; i--) {
    const r = rng();
    seq = (seq + 1) & 0x3fff;
    if (r < 0.2) step({ f: frame(5, undefined, Buffer.concat([Buffer.of(dataLane), seqVarint(seq), Buffer.of(0, 0xf1, 0x14, 0x10), bytes(12 + int(20))])) });
    else if (r < 0.3) {
      // Time sync: mostly well formed (lane | seq varint | 00 | 01 01 ... u64 client time at body 10), some junk.
      let d;
      if (chance(0.8)) { const body = bytes(42); body[0] = 1; body[1] = 1; if (chance(0.1)) body.fill(0xff, 10, 18); d = Buffer.concat([Buffer.of(syncLane), seqVarint(seq), Buffer.of(0), body]); }
      else { d = Buffer.alloc(45); d[0] = syncLane; bytes(44).copy(d, 1); if (chance(0.1)) d.fill(0xff, 13, 21); }
      step({ f: frame(5, undefined, d) });
    }
    else if (r < 0.55) {
      const item = physicsDatagram([1, 2, 3]).subarray(3);
      const lane = pick(physLanes);
      if (item.length < 60 || chance(0.3)) step({ f: frame(5, undefined, Buffer.concat([Buffer.of(lane), seqVarint(seq), Buffer.of(0), item])) });
      else {
        const pieces = [];
        for (let at = 0; at < item.length;) { const n = 1 + int(item.length - at); pieces.push([at, item.subarray(at, at + n)]); at += n; }
        if (chance(0.3)) pieces.reverse();
        if (chance(0.2)) pieces.pop();
        if (chance(0.1) && pieces.length) pieces.push(pieces[0]);
        for (const [at, data] of pieces) {
          const total = Buffer.of(0x40 | (item.length >> 8), item.length & 0xff);
          const offset = at === 0 ? Buffer.of(0) : at < 0x40 && chance(0.3) ? Buffer.of(at) : Buffer.of(0x40 | (at >> 8), at & 0xff);
          step({ f: frame(5, undefined, Buffer.concat([Buffer.of(lane), seqVarint(seq), total, offset, data])) });
        }
      }
    } else if (r < 0.65) step({ f: frame(5, undefined, Buffer.concat([Buffer.of(pick(physLanes)), seqVarint(seq), Buffer.of(0x40 | int(4)), bytes(int(4))])) });
    else if (r < 0.75) step({ f: frame(5, undefined, bytes(int(8))) });
    else if (r < 0.85) step({ ping: true });
    else if (r < 0.9) step({ f: pick([frame(8, undefined, Buffer.of(int(256), int(256), int(2))), frame(8, undefined, Buffer.of(1, 2)), hex(bytes(int(6))), "", frame(int(256), 4), frame(2, 999, bytes(4)), "0201", frame(3, 12), frame(4, 12, u32le(0))]) });
    else step({ idle: true });
  }
  // Time sync past the 64th reply (its seq takes two bytes there), and client seqs past 63.
  if (kind === "timesync") {
    for (let i = 0; i < 70; i++) { t += 5000; const body = bytes(42); body[0] = 1; body[1] = 1; steps.push({ t, f: frame(5, undefined, Buffer.concat([Buffer.of(syncLane), seqVarint(40 + i), Buffer.of(0), body])) }); }
  }
  // Many fragments that never complete (the pending table's cleanup).
  if (kind === "fragments") {
    for (let i = 0; i < 80; i++) { t += 100; steps.push({ t, f: frame(5, undefined, Buffer.concat([Buffer.of(physLanes[0]), seqVarint(i), Buffer.of(0x41, 0x00, 0x00), bytes(30)])) }); }
  }
  if (chance(0.3)) { t += 31_000; steps.push({ t, idle: true }); }
  if (chance(0.2)) step({ f: frame(6, undefined, Buffer.concat([Buffer.of(0xe8, 0x03), Buffer.from("bye")])) });
  for (let i = 0; i < 3; i++) step({ ping: true });
  return { origin, tickets, steps };
}

function sessionVectors(config, n) {
  for (let i = 0; i < n; i++) {
    const kind = i % 10 === 0 ? "fragments" : i % 17 === 0 ? "nocontrol" : i % 23 === 0 ? "timesync" : "normal";
    const s = scenario(kind);
    emit("session", { config, scenario: s, out: runSession(s) });
  }
}

// ---------------------------------------------------------------------------
// physics-sender.mjs, movement-relay.mjs, local-motion.mjs

function senderVectors() {
  for (let i = 0; i < 200; i++) {
    let now = BASE_TIME;
    Date.now = () => now;
    const server = new Map();
    const entries = [];
    if (chance(0.9)) for (const kind of [3, 1, pick([5, 7, 2]), 6]) { if (chance(0.8)) { const id = int(300); server.set(kind, id); entries.push([kind, id]); } }
    const session = { closed: chance(0.05), rnaChannels: { server }, sent: [], sendDatagram(b) { this.sent.push(hex(b)); } };
    const classes = { Part: 373, MeshPart: 900 };
    const sender = createPhysicsSender(session, { classIdOf: (name) => classes[name] });
    const calls = [];
    for (let j = 0; j < 1 + int(30); j++) {
      now += int(3) === 0 ? int(5000) : int(100);
      const records = Array.from({ length: int(3) + (chance(0.05) ? 70 : 0) }, () => ({
        id: int(2 ** 32), className: pick(["Part", "Part", "MeshPart", "Model"]), position: chance(0.03) ? [NaN, 0, 0] : randomPosition().map((v) => (Number.isFinite(v) ? v % 1e6 : 0)),
        rotation: chance(0.5) ? randomRotation() : undefined, velocity: chance(0.5) ? randomVector(50) : null, angularVelocity: chance(0.3) ? randomVector(5) : undefined }));
      const before = session.sent.length;
      const res = attempt(() => sender.send(records));
      calls.push({ t: now - BASE_TIME, records: records.map((r) => ({ id: r.id, className: r.className, position: fs(r.position), rotation: fs(r.rotation ?? null), velocity: fs(r.velocity ?? null), angularVelocity: fs(r.angularVelocity ?? null) })),
        ...res, sent: session.sent.slice(before) });
    }
    Date.now = realNow;
    emit("sender", { server: entries, closed: session.closed, calls });
  }
}

function relayVectors() {
  for (let n = 0; n < 150; n++) {
    const timerLog = [];
    globalThis.setInterval = (fn, ms) => { timerLog.push(`start ${ms}`); return { unref() {} }; };
    globalThis.clearInterval = () => timerLog.push("stop");
    const out = [];
    const relay = createMovementRelay({
      propertyUpdate: (instance, prop, value) => { if (instance === "bad") throw new Error("no"); return instance === "none" ? null : Buffer.from(`${instance}|${prop}|${Array.isArray(value) ? value.map(f).join(",") : f(value)}`); },
      sendItems: (to, items) => out.push(`items ${to.name} ${items.map((b) => b.toString()).join(";")}`)
    });
    const peers = [];
    const ops = [];
    const steps = 40 + int(120);
    const cluster = chance(0.5) ? 50 : 900;
    for (let s = 0; s < steps; s++) {
      const r = rng();
      if (r < 0.1 || peers.length < 2) {
        const session = new EventEmitter();
        session.closed = false; session.name = `p${peers.length}`;
        const sender = { send: (roots) => { if (roots[0].id === 666) throw new Error("range"); out.push(`root ${session.name} ${roots[0].id}`); return 1; } };
        const entry = relay.add(session, sender);
        peers.push({ session, entry });
        ops.push(["add"]);
      } else if (r < 0.55) {
        const p = int(peers.length);
        const root = { id: chance(0.02) ? 666 : 100 + p + (chance(0.05) ? 1000 : 0), className: "Part",
          position: [0, 1, 2].map(() => (rng() - 0.5) * cluster * (chance(0.1) ? 10 : 1)), rotation: chance(0.8) ? randomRotation().map((v) => (Number.isFinite(v) ? v : 0)) : null,
          velocity: chance(0.7) ? randomVector(10).map((v) => (Number.isFinite(v) ? v : 0)) : null, angularVelocity: chance(0.5) ? [0, rng(), 0] : null };
        if (chance(0.3) && peers[p].last) { root.position = peers[p].last.position.map((v) => v + (rng() - 0.5) * 0.015); root.rotation = peers[p].last.rotation; root.velocity = peers[p].last.velocity; root.angularVelocity = peers[p].last.angularVelocity; root.id = peers[p].last.id; }
        peers[p].last = root;
        relay.update(peers[p].entry, root);
        ops.push(["update", p, { id: root.id, position: fs(root.position), rotation: fs(root.rotation), velocity: fs(root.velocity), angularVelocity: fs(root.angularVelocity) }]);
      } else if (r < 0.7) {
        const p = int(peers.length);
        const instances = Array.from({ length: 6 }, (_, i) => (chance(0.1) ? pick([null, "none", "bad"]) : `m${p}.${i}`));
        const angles = Array.from({ length: int(8) }, () => (chance(0.3) ? null : chance(0.3) ? int(5) * 0.5 : (rng() - 0.5) * 3));
        const epoch = chance(0.9) ? 1 : 2;
        relay.joints(peers[p].entry, instances, angles, epoch);
        ops.push(["joints", p, instances, fs(angles), epoch]);
      } else if (r < 0.74) {
        const p = int(peers.length);
        if (!peers[p].session.closed) {
          peers[p].session.closed = true;
          const emitClose = chance(0.5);
          if (emitClose) peers[p].session.emit("close");
          ops.push(["close", p, emitClose]);
        }
      } else {
        relay.tick();
        ops.push(["tick"]);
      }
    }
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    const { lastTickMs, maxTickMs, ...stats } = relay.stats;
    emit("relay", { ops, out, timers: timerLog, stats });
  }
}

function motionVectors() {
  const { performance } = globalThis;
  const realPerf = performance.now;
  for (let n = 0; n < 100; n++) {
    let now = 1000;
    performance.now = () => now;
    let tick = null;
    globalThis.setInterval = (fn) => { tick = fn; return 1; };
    globalThis.clearInterval = () => {};
    const out = [];
    const session = new EventEmitter();
    session.ws = { send: (b) => out.push(`ws ${hex(b)}`) };
    attachLocalMotion(session, (x, y, z, stride) => out.push(`pose ${fs([x, y, z, stride]).join(",")}`));
    const ops = [];
    for (let s = 0; s < 200; s++) {
      now += chance(0.05) ? 600 : 66.66 + rng();
      if (chance(0.15) || !tick) {
        const input = Buffer.of(pick([0, 127, 129, int(256)]), pick([0, 127, 129, int(256)]), chance(0.2) ? 1 : 0);
        session.emit("localInput", input);
        ops.push(["input", f(now), hex(input)]);
      } else { tick(); ops.push(["tick", f(now)]); }
    }
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    performance.now = realPerf;
    emit("motion", { ops, out });
  }
}

// ---------------------------------------------------------------------------

if (SESSIONS_ONLY) {
  sessionVectors({ control: process.env.RNA_CONTROL !== "0", ping: process.env.DATAGRAM_PING !== "0" }, 40);
  process.stdout.write(lines.join("\n") + "\n");
} else {
mathVectors();
writerVectors();
readerVectors();
dataVectors();
joinDataVectors();
syncVectors();
ticketVectors();
physicsVectors();
sessionVectors({ control: true, ping: true }, 240);
for (const env of [{ RNA_CONTROL: "0" }, { DATAGRAM_PING: "0" }]) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--sessions-only", "--seed", String(SEED + 1)], { env: { ...process.env, ...env }, maxBuffer: 1 << 28 });
  if (child.status !== 0) throw new Error(`child run failed: ${child.stderr}`);
  for (const line of child.stdout.toString().split("\n").filter(Boolean)) { lines.push(line); counts.session++; }
}
senderVectors();
relayVectors();
motionVectors();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, lines.join("\n") + "\n");
const size = lines.reduce((n, l) => n + l.length + 1, 0);
console.log(`${lines.length} vectors (${(size / 1048576).toFixed(1)} MB) -> ${OUT}`);
console.log(Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", "));
}
