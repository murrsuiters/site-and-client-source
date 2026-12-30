// Join dump: decodes every game packet the server
// sends to a client, independently of the encoder, into one JSON line per
// record or item:
//   logs/joins/join-<session>.jsonl   (JOIN_DUMP=0 turns it off)
// Lines: { kind: "schema" | "globals" | "record" | "shared" | "property" |
// "tag" | "packet", ... }. Record lines carry the class, the parent id and
// every property with its schema name and decoded value, so the dump also
// checks the encoder: anything it can't decode is reported, not skipped.
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";

/** Delete all but the newest `keep` dumps in logs/joins (each is up to 64 MB and a busy host makes one per join). */
export function pruneJoinDumps(keep = 20, dir = new URL("../logs/joins/", import.meta.url)) {
  try {
    const files = readdirSync(dir).filter((f) => /^join-.*\.(bin|jsonl)$/.test(f))
      .map((f) => ({ f, t: statSync(new URL(f, dir)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(keep)) { try { unlinkSync(new URL(f, dir)); } catch {} }
    return Math.max(0, files.length - keep);
  } catch { return 0; }
}

export class ByteReader {
  constructor(buffer) { this.b = buffer; this.o = 0; }
  get left() { return this.b.length - this.o; }
  need(n) { if (this.o + n > this.b.length) throw new Error(`read past end at ${this.o} (+${n} of ${this.b.length})`); }
  u8() { this.need(1); return this.b[this.o++]; }
  u16() { this.need(2); const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { this.need(4); const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  f32() { this.need(4); const v = this.b.readFloatLE(this.o); this.o += 4; return v; }
  f64() { this.need(8); const v = this.b.readDoubleLE(this.o); this.o += 8; return v; }
  bytes(n) { this.need(n); const v = this.b.subarray(this.o, this.o + n); this.o += n; return v; }
  varint() { let v = 0n, s = 0n, byte; do { byte = this.u8(); v |= BigInt(byte & 0x7f) << s; s += 7n; } while (byte & 0x80); return v; }
  varString() { const n = Number(this.varint()); return this.bytes(n).toString("utf8"); }
  ref() { const peer = this.u8(); if (peer === 0) return null; return { peer, id: this.u32() }; }
}

const round = (v) => Math.round(v * 10000) / 10000;

/** CFrame property: 3 f32 position, then 7 bytes: u8 0, u16 a, u32 (largest << 30 | b << 15 | c). */
function readCFrame(r) {
  const position = [r.f32(), r.f32(), r.f32()].map(round);
  const tag = r.u8();
  const a = r.u16(), packed = r.u32();
  const largest = packed >>> 30, b = (packed >>> 15) & 0x7fff, c = packed & 0x7fff;
  const s15 = (v) => (v >= 0x4000 ? v - 0x8000 : v);
  const kept = [a & 0x7fff, b, c].map((v) => s15(v) / (Math.SQRT2 * 16383));
  const q = [0, 0, 0, 0];
  let k = 0;
  for (let i = 0; i < 4; i++) if (i !== largest) q[i] = kept[k++];
  q[largest] = Math.sqrt(Math.max(0, 1 - kept.reduce((sum, v) => sum + v * v, 0)));
  const [x, y, z, w] = q;
  const rotation = [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)
  ].map(round);
  return tag === 0 ? [...position, ...rotation] : { position, tag, rotation };
}

/** Value of one property, by schema wire type (inverse of encodeProperty). */
export function readValue(r, type) {
  switch (type) {
    case 2: return r.varString();
    case 7: case 34: return Number(r.varint());
    case 8: { const n = Number(r.varint()); r.bytes(n); return { binary: n }; }
    case 9: return r.u8() !== 0;
    case 10: case 44: { const z = r.varint(); return Number(z & 1n ? -(z + 1n) / 2n : z / 2n); }
    case 11: return round(r.f32());
    case 12: return r.f64();
    case 18: return r.u16();
    case 20: return [...r.bytes(3)];
    case 19: return [r.f32(), r.f32(), r.f32()].map(round);
    case 54: { const weight = r.u16(), style = r.u8(); const family = r.bytes(r.u32()).toString("utf8"); const face = r.bytes(r.u32()).toString("utf8"); return { family, weight, style, face }; }
    case 21: return [r.f32(), r.f32()].map(round);
    case 40: return [r.f32(), r.f32(), r.f32(), r.f32()].map(round);
    case 13: return [round(r.f32()), r.b.readInt32LE((r.o += 4) - 4)];
    case 14: return [[round(r.f32()), r.b.readInt32LE((r.o += 4) - 4)], [round(r.f32()), r.b.readInt32LE((r.o += 4) - 4)]];
    case 41: { const custom = r.u8(); return custom ? { custom: [r.f32(), r.f32(), r.f32(), r.f32(), r.f32()].map(round) } : { custom: false }; }
    case 22: return [r.f32(), r.f32(), r.f32()].map(round);
    case 27: return readCFrame(r);
    case 28: { const ref = r.ref(); return ref ? { ref: ref.id } : null; }
    case 46: case 47: return { sharedKey: r.bytes(16).toString("hex") };
    case 49: { let n = r.u8(); if (n === 127) n = Number(r.varint()); return r.bytes(n).toString("utf8"); }
    case 61: { const flag = r.u8(); return flag ? { content: r.varString() } : { content: null }; }
    // NumberRange: min, max; NumberSequence: u32 count, then time, value,
    // envelope; ColorSequence: u32 count, then time, r, g, b, envelope (as
    // world-replication.mjs encodes them).
    case 37: return [r.f32(), r.f32()].map(round);
    case 35: { const n = r.u32(); return Array.from({ length: n }, () => [r.f32(), r.f32(), r.f32()].map(round)); }
    case 38: { const n = r.u32(); return Array.from({ length: n }, () => [r.f32(), r.f32(), r.f32(), r.f32(), r.f32()].map(round)); }
    default: throw new Error(`no decoder for wire type ${type}`);
  }
}

/** Schema helpers: by class id, and the flattened global property list (0x93 ids). */
export function schemaIndex(descriptors) {
  const byId = new Map();
  const global = [];
  for (const [name, descriptor] of [...descriptors].sort((a, b) => a[1].id - b[1].id)) {
    byId.set(descriptor.id, { name, ...descriptor });
    for (const property of descriptor.properties) global.push({ className: name, ...property });
  }
  return { byId, global };
}

/** Records of one decompressed initial-data block, then its shared-string entries. */
export function decodeBlock(raw, count, schema) {
  const r = new ByteReader(raw);
  const out = [];
  for (let n = 0; n < count; n++) {
    const start = r.o;
    const ref = r.ref();
    const classId = r.u16();
    const descriptor = schema.byId.get(classId);
    if (!descriptor) { out.push({ kind: "error", at: start, error: `unknown class id ${classId}` }); return out; }
    const properties = {};
    let current = null;
    try {
      for (let index = r.u8(); index !== 0xff; index = r.u8()) {
        const property = descriptor.properties.find((p) => p.index === index);
        if (!property) throw new Error(`${descriptor.name} has no property index ${index}`);
        current = { property, at: r.o };
        properties[property.name] = readValue(r, property.type);
      }
      const parent = r.ref();
      out.push({ kind: "record", id: ref?.id ?? null, className: descriptor.name, name: properties.Name ?? null,
        parent: parent?.id ?? null, properties });
    } catch (error) {
      out.push({ kind: "error", at: start, id: ref?.id, className: descriptor.name, error: error.message, partial: properties,
        property: current && `${current.property.name}:${current.property.type}`, next: current ? raw.subarray(current.at, current.at + 40).toString("hex") : null });
      return out;
    }
  }
  while (r.left >= 18) {
    const key = r.bytes(16).toString("hex");
    const marker = r.u8();
    const length = Number(r.varint());
    r.bytes(length);
    out.push({ kind: "shared", key, marker, length });
  }
  if (r.left) out.push({ kind: "error", error: `${r.left} trailing bytes after the block` });
  return out;
}

/** One game packet (the record body sent on the reply stream). */
export function decodePacket(packet, schema) {
  const id = packet[0];
  if (id === 0x97) return [{ kind: "schema", bytes: packet.length }];
  if (id === 0x81) {
    const r = new ByteReader(packet);
    r.u8();
    const settings = [...r.bytes(7)];
    const clientPeer = r.u8();
    const word = r.u32();
    const count = r.u8();
    const services = [];
    for (let i = 0; i < count; i++) {
      const ref = r.ref();
      const classId = r.u16();
      const extra = [r.u8(), r.u8()];
      services.push({ id: ref?.id, className: schema.byId.get(classId)?.name ?? classId, extra });
    }
    return [{ kind: "globals", settings, clientPeer, word, services }];
  }
  if (id !== 0xf1) return [{ kind: "packet", id, bytes: packet.length }];
  const r = new ByteReader(packet);
  r.u8();
  const out = [];
  while (r.left) {
    const item = r.u8();
    if (item === 0x00) break;
    if (item === 0x8d) {
      const count = r.u32(), compressed = r.u32(), rawLength = r.u32();
      const raw = zstdDecompressSync(r.bytes(compressed));
      if (raw.length !== rawLength) out.push({ kind: "error", error: `block size ${raw.length} != ${rawLength}` });
      out.push(...decodeBlock(raw, count, schema));
    } else if (item === 0x93) {
      const ref = r.ref();
      const globalId = r.u16();
      const zero = r.u8();
      const property = schema.global[globalId];
      if (!property) { out.push({ kind: "error", error: `unknown global property ${globalId}` }); break; }
      const value = readValue(r, property.type);
      out.push({ kind: "property", id: ref?.id, className: property.className, property: property.name, value, ...(zero ? { zero } : {}) });
    } else if (item === 0x83) {
      // Attribute change: ref, name, value length, type byte + value.
      const ref = r.ref();
      const name = r.varString();
      const value = r.bytes(Number(r.varint()));
      const type = value[0];
      const decoded = type === 2 ? value.toString("utf8", 5) : type === 3 ? value[1] !== 0 : type === 6 ? value.readDoubleLE(1)
        : type === 17 ? [0, 1, 2].map((i) => round(value.readFloatLE(1 + i * 4))) : value.toString("hex");
      out.push({ kind: "attribute", id: ref?.id, name, type, value: decoded });
    } else if (item === 0x75) {
      const count = r.u32();
      for (let i = 0; i < count; i++) out.push({ kind: "delete", id: r.ref()?.id });
    } else if (item === 0x72) {
      out.push({ kind: "tag", tag: r.u32() });
    } else {
      out.push({ kind: "item", item, bytes: r.left + 1 });
      break;
    }
  }
  return out;
}

/** Per-session dump writer. */
export function createJoinDump(sessionId, schema, dir = new URL("../logs/joins/", import.meta.url)) {
  if (process.env.JOIN_DUMP === "0") return { packet() {} };
  mkdirSync(dir, { recursive: true });
  const file = new URL(`join-${sessionId}.jsonl`, dir);
  let sequence = 0, written = 0;
  // A big join (NepGame: 357k records) would spend seconds decoding it all;
  // the first JOIN_DUMP_LINES records are enough to debug a join.
  const limit = Number(process.env.JOIN_DUMP_LINES || 20000);
  return {
    file,
    packet(body) {
      if (written >= limit) {
        if (written === limit) { appendFileSync(file, JSON.stringify({ kind: "truncated", after: limit }) + "\n"); written++; }
        return;
      }
      let lines;
      try { lines = decodePacket(body, schema); } catch (error) { lines = [{ kind: "error", error: error.message }]; }
      const seq = sequence++;
      appendFileSync(file, lines.map((line) => JSON.stringify({ packet: seq, ...line })).join("\n") + "\n");
      written += lines.length;
    }
  };
}
