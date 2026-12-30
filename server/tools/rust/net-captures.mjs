// Captured client streams (logs/rna/, from rna.mjs's capture) decoded by
// the Node.js code and by the Rust crate (native/net), compared: 0
// differences wanted.
//
//   cargo build --release --manifest-path native/Cargo.toml -p rbx-net --example captures
//   node tools/rust/net-captures.mjs [logs/rna] [--limit n]
//
// For each captured session (its <session>-stream-<id>[-partial].bin files):
//  - each stream decoded on its own: channel header, records, packet ids and
//    lengths, 0x90 protocol sync (parseProtocolSync), 0x8a SUBMIT_TICKET
//    (UserId and ticket length; the ticket only as a hash), 0x83 subpackets
//    (scanData), control lane records;
//  - the whole session replayed frame by frame (js-session.mjs): its streams
//    opened, their bytes sent in chunks, ended (FIN) when complete, any
//    ticket accepted; what the server sent back and every game packet it
//    read are compared.
// Prints only counts. Physics datagrams aren't in these captures (rna.mjs
// captures streams); tools/rust/net-traffic.mjs compares those from a dump.
import { readdirSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const limitAt = args.indexOf("--limit");
const limit = limitAt >= 0 ? Number(args[limitAt + 1]) : Infinity;
const DIR = args.find((a, i) => !a.startsWith("--") && (limitAt < 0 || i !== limitAt + 1)) ?? join(ROOT, "logs", "rna");
const BIN = join(ROOT, "native", "target", "release", "examples", process.platform === "win32" ? "captures.exe" : "captures");

const { runSession } = await import("./js-session.mjs");
const { parseProtocolSync, scanData, packetName } = await import(join(ROOT, "gameserver", "protocol.mjs"));

const hex = (b) => Buffer.from(b).toString("hex");
const fbits = (x) => { const b = Buffer.alloc(8); b.writeDoubleBE(x); return b.toString("hex"); };
/** FNV-1a 32 of a string's UTF-8 bytes, as 8 hex digits. */
function fnv(s) {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from(s, "utf8")) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
function submitTicket(packet) { // rna-game.mjs onPacket, verbatim
  let at = 1, zigzag = 0, shift = 0, byte;
  do { byte = packet[at++]; zigzag += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80 && at < packet.length);
  const ticketUserId = zigzag % 2 ? -(zigzag + 1) / 2 : zigzag / 2;
  const length = packet[at];
  if (!length || length >= 0x80 || packet.length < at + 1 + length) return null;
  return { userId: ticketUserId, ticket: packet.toString("latin1", at + 1, at + 1 + length) };
}

/** One stream's bytes decoded on their own. */
function decodeStream(name, buf) {
  const head = buf.subarray(0, 7);
  const ctrl = buf.length >= 7 && buf[0] === 6 && buf[1] === 1 && buf.subarray(3, 7).toString("latin1") === "ctrl";
  const game = buf.length >= 7 && buf.subarray(0, 7).equals(Buffer.of(6, 1, 4, 0, 0, 0, 1));
  const out = { name, size: buf.length, head: hex(head), channel: game ? "game" : ctrl ? `ctrl${buf[2]}` : "other", ids: "", bytes: 0, rest: 0, sync: [], tickets: [], data: [], lanes: [] };
  let o = Math.min(7, buf.length);
  while (buf.length - o >= 4) {
    const size = buf.readUInt32BE(o) - 0x80000000;
    if (size <= 0 || size > 8 * 1024 * 1024 || buf.length - o < 4 + size) break;
    const p = buf.subarray(o + 4, o + 4 + size);
    o += 4 + size;
    out.ids += p[0].toString(16).padStart(2, "0");
    out.bytes += size;
    if (ctrl) { if (p.length === 10 && p[0] === 2) out.lanes.push([p[1], p.readUInt32BE(2), p.readUInt32BE(6)]); continue; }
    if (!game) continue;
    if (p[0] === 0x90) {
      try { const s = parseProtocolSync(p.subarray(1)); out.sync.push({ marker: s.marker ?? null, schemaVersion: s.schemaVersion, flags: s.flags ?? null, requestedFlags: fnv(s.requestedFlags.join("\u0000")), count: s.requestedFlags.length, joinData: fnv(s.joinData), versionId: s.versionId }); }
      catch { out.sync.push("error"); }
    } else if (p[0] === 0x8a) {
      const t = submitTicket(p);
      out.tickets.push(t && { userId: fbits(t.userId), length: t.ticket.length, ticket: fnv(t.ticket) });
    } else if (p[0] === 0x83) {
      try { out.data.push(scanData(p.subarray(1)).map((s) => [s.id, s.name, s.at])); } catch { out.data.push("error"); }
    }
  }
  out.rest = buf.length - o;
  return out;
}

/** The chunk sizes a stream's bytes are sent in (an LCG both sides share). */
function chunkSizes(length, id) {
  const sizes = [];
  let s = (Math.imul(length, 0x9e3779b1) + id) >>> 0;
  for (let left = length; left > 0;) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; const n = Math.min(left, 1 + (s % 4096)); sizes.push(n); left -= n; }
  return sizes;
}

/** JSON with keys sorted (the Rust side writes them sorted). */
const canon = (v) => JSON.stringify(v, (key, value) => (value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value));

const frame = (type, id, payload = Buffer.alloc(0)) => { const b = Buffer.alloc(5 + payload.length); b[0] = type; b.writeUInt32LE(id, 1); payload.copy(b, 5); return hex(b); };

const sessions = new Map();
for (const name of readdirSync(DIR).sort()) {
  const m = /^(.+)-stream-(\d+)(-partial)?\.bin$/.exec(name);
  if (!m) continue;
  if (!sessions.has(m[1])) sessions.set(m[1], []);
  sessions.get(m[1]).push({ name, id: Number(m[2]), partial: Boolean(m[3]) });
}
const names = [...sessions.keys()].sort().slice(0, limit);

// The Rust side, as a child reading session names and answering one JSON line each.
const child = spawn(BIN, [DIR], { stdio: ["pipe", "pipe", "inherit"] });
child.on("error", (error) => { console.log(`cannot run ${BIN} (${error.message}): build it with cargo build --release -p rbx-net --example captures`); process.exit(1); });
const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();

let files = 0, records = 0, bytes = 0, differences = 0, frames = 0, accepted = 0, sessionsCompared = 0;
const ids = new Map();
const shown = [];
for (const session of names) {
  const streams = sessions.get(session).sort((a, b) => a.id - b.id);
  const decoded = [];
  const steps = [];
  let t = 0;
  for (const s of streams) {
    const buf = readFileSync(join(DIR, s.name));
    files++;
    const d = decodeStream(s.name, buf);
    decoded.push(d);
    records += d.ids.length / 2;
    bytes += buf.length;
    for (let i = 0; i < d.ids.length; i += 2) { const id = parseInt(d.ids.slice(i, i + 2), 16); ids.set(id, (ids.get(id) ?? 0) + 1); }
    steps.push({ t: t++, f: frame(1, s.id) });
    let at = 0;
    for (const n of chunkSizes(buf.length, s.id)) { steps.push({ t: t++, f: frame(2, s.id, buf.subarray(at, at + n)) }); at += n; }
    if (!s.partial) steps.push({ t: t++, f: frame(3, s.id) });
  }
  const out = runSession({ origin: "http://localhost:8080", tickets: [], acceptAny: true, steps });
  // Tickets only as hashes.
  out.tickets = out.tickets.map((line) => { const [ticket, ...rest] = line.split(" "); return [fnv(ticket), ...rest].join(" "); });
  frames += out.frames.length;
  accepted += out.tickets.filter((x) => x.endsWith("true")).length;
  const mine = canon({ session, streams: decoded, out });
  child.stdin.write(session + "\n");
  const { value: line } = await answers.next();
  const theirs = line === undefined ? "" : canon(JSON.parse(line));
  sessionsCompared++;
  if (theirs !== mine) {
    differences++;
    if (shown.length < 3) {
      const a = JSON.parse(mine), b = JSON.parse(theirs || "{}");
      const where = [];
      a.streams.forEach((s, i) => { if (JSON.stringify(s) !== JSON.stringify(b.streams?.[i])) where.push(`stream ${s.name}`); });
      for (const key of ["frames", "packets", "tickets", "game"]) if (JSON.stringify(a.out[key]) !== JSON.stringify(b.out?.[key])) where.push(`replay ${key}`);
      shown.push(`${session}: ${where.join(", ") || "differs"}`);
    }
  }
}
child.stdin.end();
await new Promise((resolve) => child.once("exit", resolve));

console.log(`${sessionsCompared} sessions, ${files} stream files (${(bytes / 1048576).toFixed(1)} MB), ${records} records`);
console.log(`packets: ${[...ids].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${packetName(id)} ${n}`).join(", ")}`);
console.log(`replayed: ${frames} frames from the server, ${accepted} tickets accepted`);
for (const line of shown) console.log(`  differs: ${line}`);
console.log(`${differences} differences`);
process.exit(differences ? 1 : 0);
