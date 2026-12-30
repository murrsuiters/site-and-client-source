// The first frames of a real client's join with the Rust and with the
// Node.js game server, side by side (tools/rust/net-client.mjs writes
// <dir>/rust-frames.jsonl and <dir>/node-frames.jsonl). Datagrams are
// counted apart (their timing differs run to run); every other frame is
// compared in order up to the hand-off to the game (the server's reply
// stream headed with the game channel): the server's frames byte for byte,
// the client's by stream, channel header, and record ids and lengths (its
// ticket and protocol sync bytes differ from join to join).
//
//   node tools/rust/net-join-compare.mjs <dir>
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = process.argv[2];
if (!DIR) { console.log("usage: node tools/rust/net-join-compare.mjs <dir>"); process.exit(2); }
const NAMES = { 1: "OPEN", 2: "DATA", 3: "FIN", 4: "RESET", 5: "DATAGRAM", 6: "CLOSE", 7: "OPEN_ACK" };

function describe(file) {
  const frames = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const out = [], datagrams = { c2s: new Map(), s2c: new Map() };
  const pending = new Map();
  let handoff = -1;
  for (const f of frames) {
    if (f.dir === "close") { out.push("socket closed"); continue; }
    if (f.hex === null) { out.push(`${f.dir} text`); continue; }
    const b = Buffer.from(f.hex, "hex");
    const type = NAMES[b[0]] ?? `0x${b[0].toString(16)}`;
    if (type === "DATAGRAM") {
      const key = `lane ${b[1]}`;
      datagrams[f.dir].set(key, (datagrams[f.dir].get(key) ?? 0) + 1);
      continue;
    }
    if (type === "CLOSE") { out.push(`${f.dir} CLOSE code ${b.readUInt16LE(1)}`); continue; }
    if (type !== "DATA") { out.push(`${f.dir} ${type} ${b.length >= 5 ? b.readUInt32LE(1) : "?"}`); continue; }
    const id = b.readUInt32LE(1);
    if (f.dir === "s2c") {
      out.push(`s2c DATA ${id} ${b.subarray(5).toString("hex")}`);
      if (id === 7 && b.subarray(5).equals(Buffer.of(6, 1, 4, 0, 0, 0, 1)) && handoff < 0) handoff = out.length;
      continue;
    }
    // Client data: header, then records (they may span frames).
    const key = `${f.dir}:${id}`;
    let buf = Buffer.concat([pending.get(key) ?? Buffer.alloc(0), b.subarray(5)]);
    const parts = [];
    if (!pending.has(key) && buf.length >= 7 && buf[0] === 6 && buf[1] === 1) { parts.push(`header ${buf.subarray(0, 7).toString("hex")}`); buf = buf.subarray(7); }
    while (buf.length >= 4) {
      const size = buf.readUInt32BE(0) - 0x80000000;
      if (size < 0 || buf.length < 4 + size) break;
      parts.push(size ? `${buf[4].toString(16).padStart(2, "0")}:${size}` : "empty");
      buf = buf.subarray(4 + size);
    }
    pending.set(key, buf);
    out.push(`c2s DATA ${id} ${parts.join(" ") || `(${b.length - 5} bytes)`}`);
  }
  return { out, handoff, datagrams };
}

const rust = describe(join(DIR, "rust-frames.jsonl"));
const node = describe(join(DIR, "node-frames.jsonl"));
// Each direction in its own order (which side's frame passes the other's on the wire is timing).
// The server's side up to its reply stream's header; the client's up to its ticket (0x8a).
const side = (d, dir) => {
  if (dir === "s2c") return d.out.slice(0, d.handoff).filter((l) => l.startsWith(dir));
  const list = d.out.filter((l) => l.startsWith(dir));
  const ticket = list.findIndex((l) => / 8a:/.test(l));
  return ticket >= 0 ? list.slice(0, ticket + 1) : list;
};
// The client's record lengths vary with the player's identity (0x90 join data, 0x92): ids only.
const ids = (l) => l.replace(/([0-9a-f]{2}):\d+/g, "$1");
let differences = 0;
for (const dir of ["s2c", "c2s"]) {
  const a = side(rust, dir), b = side(node, dir);
  const n = Math.max(a.length, b.length);
  let same = 0;
  for (; same < n && ids(a[same] ?? "") === ids(b[same] ?? ""); same++);
  const what = dir === "s2c" ? "server frames (byte for byte)" : "client frames (streams, channel headers, record ids)";
  if (same === n) console.log(`${dir}: the ${n} ${what} up to the ${dir === "s2c" ? "hand-off to the game" : "ticket"} are the same`);
  else { differences++; console.log(`${dir}: ${what} differ at ${same}: Rust "${a[same]}" / Node.js "${b[same]}"`); }
}
console.log(`hand-off to the game (the reply stream headed with the game channel): frame ${rust.handoff} (Rust), ${node.handoff} (Node.js), datagrams aside`);
for (let i = 0; i < Math.max(rust.handoff, node.handoff) + 4; i++) {
  const a = rust.out[i] ?? "", b = node.out[i] ?? "";
  console.log(`${String(i).padStart(3)} ${a === b ? " " : "*"} ${a.slice(0, 80).padEnd(80)} ${a === b ? "" : `| node: ${b.slice(0, 60)}`}`);
}
const show = (m) => [...m].map(([k, n]) => `${k} x${n}`).join(", ");
console.log(`datagrams, Rust:    client ${show(rust.datagrams.c2s)}; server ${show(rust.datagrams.s2c)}`);
console.log(`datagrams, Node.js: client ${show(node.datagrams.c2s)}; server ${show(node.datagrams.s2c)}`);
process.exit(differences ? 1 : 0);
