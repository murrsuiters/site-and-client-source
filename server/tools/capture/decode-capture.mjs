// Decode WebTransport captures (tools/capture/capture.mjs) of a Roblox web
// client session, focusing on how script content is delivered.
//
//   node tools/capture/decode-capture.mjs logs/captures/*.bin [--dump out-dir]
//
// For each captured stream it finds the length-prefixed game records
// (u32be 0x80000000 + length), names the packets, unpacks 0xF1/0x8D
// initial-data blocks, and scans every decompressed block for shared-string
// dictionary entries (key[16] | marker | varint length | content, where key is
// BLAKE2b-128 of content). Each entry found is unwrapped from the RSB1 bytecode
// envelope when possible, and its sizes are reported. With --dump, block and
// entry bytes are written out for closer inspection.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { blake2b } from "hash-wasm";
import { xxh32 } from "../../gameserver/script-codec.mjs";
import { packetName } from "../../gameserver/protocol.mjs";

const args = process.argv.slice(2);
const dumpIndex = args.indexOf("--dump");
const dumpDir = dumpIndex >= 0 ? args.splice(dumpIndex, 2)[1] : null;
const timelineIndex = args.indexOf("--timeline");
const timeline = timelineIndex >= 0 && Boolean(args.splice(timelineIndex, 1));
if (dumpDir) mkdirSync(dumpDir, { recursive: true });
const KIND = { 1: "recv-stream", 2: "send-stream", 3: "recv-datagram", 4: "send-datagram", 5: "session",
  6: "websocket", 7: "ws-recv", 8: "ws-send", 9: "context", 10: "http", 11: "console" };

export function parseCapture(buffer) {
  const records = [];
  for (let p = 0; p + 17 <= buffer.length;) {
    const kind = buffer[p];
    const id = buffer.readUInt32LE(p + 1);
    const t = buffer.readDoubleLE(p + 5);
    const length = buffer.readUInt32LE(p + 13);
    records.push({ kind, id, t, bytes: buffer.subarray(p + 17, p + 17 + length) });
    p += 17 + length;
  }
  return records;
}

/** Find the offset after which the stream is a clean chain of game records. */
export function splitGameRecords(stream) {
  for (let start = 0; start < Math.min(64, stream.length); start++) {
    const packets = [];
    let p = start;
    while (p + 4 <= stream.length) {
      const head = stream.readUInt32BE(p);
      if (head < 0x80000000) break;
      const size = head - 0x80000000;
      if (size === 0 || p + 4 + size > stream.length) break;
      packets.push(stream.subarray(p + 4, p + 4 + size));
      p += 4 + size;
    }
    if (packets.length && p === stream.length) return { header: stream.subarray(0, start), packets };
    if (packets.length >= 3) return { header: stream.subarray(0, start), packets, trailing: stream.length - p };
  }
  return null;
}

function readVarint(buf, p) {
  let value = 0;
  for (let shift = 0; shift <= 28 && p < buf.length; shift += 7) {
    const byte = buf[p++];
    value += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return { value, next: p };
  }
  return null;
}

/** Scan a decompressed block for shared-string entries; verifies each key. */
export async function findSharedStrings(block) {
  const found = [];
  for (let i = 0; i + 18 <= block.length; i++) {
    const marker = block[i + 16];
    if (marker > 1) continue;
    const length = readVarint(block, i + 17);
    if (!length || length.value === 0 || length.next + length.value > block.length) continue;
    const content = block.subarray(length.next, length.next + length.value);
    const key = Buffer.from(await blake2b(content, 128), "hex");
    if (!key.equals(block.subarray(i, i + 16))) continue;
    found.push({ offset: i, marker, key: key.toString("hex"), content });
    i = length.next + length.value - 1;
  }
  return found;
}

/** Undo the RSB1 envelope; returns null when the content is not RSB1. */
export function unwrapRsb1(content) {
  if (content.length < 13) return null;
  const magic = Buffer.from("RSB1", "latin1");
  const key = [0, 1, 2, 3].map((i) => ((content[i] ^ magic[i]) - i * 41) & 0xff);
  const plain = Buffer.from(content.map((byte, i) => byte ^ ((key[i % 4] + i * 41) & 0xff)));
  if (!plain.subarray(0, 4).equals(magic)) return null;
  const expected = key[0] | (key[1] << 8) | (key[2] << 16) | (key[3] * 2 ** 24);
  const hashOk = xxh32(plain, 42) === expected >>> 0;
  const size = plain.readUInt32LE(4);
  let bytecode = null;
  try {
    bytecode = zstdDecompressSync(plain.subarray(8));
  } catch {}
  return { hashOk, size, bytecode };
}

async function describeBlock(block, label, out) {
  const entries = await findSharedStrings(block);
  for (const [n, entry] of entries.entries()) {
    const rsb1 = unwrapRsb1(entry.content);
    let note = "not RSB1";
    if (rsb1) {
      note = `RSB1 hash=${rsb1.hashOk ? "ok" : "BAD"} declared=${rsb1.size} ` +
        (rsb1.bytecode ? `bytecode=${rsb1.bytecode.length}B version=${rsb1.bytecode[0]} types=${rsb1.bytecode[1]}` : "zstd failed");
    }
    out.push(`    shared string @${entry.offset} marker=${entry.marker} content=${entry.content.length}B ${note}`);
    if (dumpDir) {
      writeFileSync(join(dumpDir, `${label}-entry${n}.bin`), entry.content);
      if (rsb1?.bytecode) writeFileSync(join(dumpDir, `${label}-entry${n}.luauc`), rsb1.bytecode);
    }
  }
  return entries.length;
}

export async function decodeFile(path) {
  const out = [`== ${path}`];
  const records = parseCapture(readFileSync(path));
  const streams = new Map();
  for (const record of records) {
    if (record.kind === 5) out.push(`  WebTransport session ${record.bytes.toString()}`);
    if (record.kind === 6) out.push(`  WebSocket #${record.id} ${record.bytes.toString()}`);
    if (record.kind === 1 || record.kind === 2 || record.kind === 7 || record.kind === 8) {
      const key = `${KIND[record.kind]}#${record.id}`;
      streams.set(key, [...(streams.get(key) ?? []), record.bytes]);
    }
  }
  const datagrams = records.filter((r) => r.kind === 3 || r.kind === 4);
  out.push(`  ${streams.size} streams, ${datagrams.length} datagrams`);
  const wsMessages = records.filter((r) => r.kind === 7 || r.kind === 8);
  if (wsMessages.length) {
    out.push(`  ${wsMessages.length} WebSocket messages; first few:`);
    for (const r of wsMessages.slice(0, 8)) out.push(`    ${KIND[r.kind]}#${r.id} ${r.bytes.length}B ${r.bytes.subarray(0, 24).toString("hex")}`);
  }
  let sharedTotal = 0;
  for (const [name, chunks] of streams) {
    const stream = Buffer.concat(chunks);
    const split = splitGameRecords(stream);
    if (!split) {
      out.push(`  ${name}: ${stream.length}B (no game records) head=${stream.subarray(0, 16).toString("hex")}`);
      continue;
    }
    const counts = {};
    for (const packet of split.packets) counts[packetName(packet[0])] = (counts[packetName(packet[0])] ?? 0) + 1;
    out.push(`  ${name}: header=${split.header.toString("hex")} packets ${JSON.stringify(counts)}`);
    for (const [index, packet] of split.packets.entries()) {
      if (packet[0] === 0xf1 && packet[1] === 0x8d && packet.length >= 14) {
        const count = packet.readUInt32LE(2);
        const compressed = packet.readUInt32LE(6);
        const raw = packet.readUInt32LE(10);
        let block = null;
        try {
          block = zstdDecompressSync(packet.subarray(14, 14 + compressed));
        } catch {}
        out.push(`   #${index} initial data: ${count} records, raw ${raw}B${block ? "" : " (zstd failed)"}`);
        if (block) sharedTotal += await describeBlock(block, `${name.replace("#", "-")}-p${index}`, out);
      } else if (packet[0] === 0xf1 && !timeline) {
        out.push(`   #${index} 0xf1 item 0x${packet[1].toString(16)} ${packet.length}B`);
      }
    }
  }
  out.push(`  shared-string entries found: ${sharedTotal}`);
  if (timeline) out.push(...timelineFor(streams));
  return out.join("\n");
}

// Every packet after the initial join, labelled with the CaptureServer step
// marker ("STEP_NN_...") most recently seen, so each step's bytes stand out.
function timelineFor(streams) {
  const out = ["  timeline (packets after the initial data; marker = current CaptureServer step):"];
  let current = "(before steps)";
  for (const [name, chunks] of streams) {
    const split = splitGameRecords(Buffer.concat(chunks));
    if (!split) continue;
    for (const [index, packet] of split.packets.entries()) {
      if (packet[0] === 0x97 || (packet[0] === 0xf1 && packet[1] === 0x8d)) continue;
      const text = packet.toString("latin1");
      const marker = text.match(/STEP_\d\d_[A-Z0-9_]+/);
      if (marker) current = marker[0];
      const item = packet[0] === 0xf1 ? `item 0x${packet[1].toString(16)}` : packetName(packet[0]);
      out.push(`   ${name} #${index} [${current}] ${item} ${packet.length}B ${packet.subarray(0, 40).toString("hex")}`);
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const path of args) console.log(await decodeFile(path));
}
