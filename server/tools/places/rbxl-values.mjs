// A PROP chunk's values as one "cell" per instance, and back (shared by the tools that copy instances between place files).
//   decode(type, data, at, count) -> cells        (data: the chunk's bytes, at: where the values start)
//   encode(type, cells)           -> Buffer       (the values, as the chunk stores them)
// A cell is whatever one instance's value is made of (bytes, or a number for references), so cells can be dropped, appended,
// moved between files, and rewritten (references, shared string numbers). encode(decode(x)) is x for every layout handled;
// tools/places/add-instances.mjs checks that on every property of both files before it writes anything.
// The layouts are the binary place format's: interleaved arrays of big-endian 4 byte numbers for most types, values one after
// another for strings and the variable ones. A type not listed here makes decode throw.
import { deinterleave, interleave, readReferents, writeReferents } from "./rbxl-chunks.mjs";

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const FIXED = { 0x03: 4, 0x04: 4, 0x0b: 4, 0x12: 4, 0x1b: 8, 0x1c: 4, 0x1f: 16, 0x21: 8 }; // interleaved, one array of N byte values
const ARRAYS = { 0x0c: 3, 0x0e: 3, 0x0d: 2, 0x06: 2, 0x07: 4, 0x18: 4 }; // several interleaved arrays of 4 byte numbers
const PLAIN = { 0x05: 8, 0x08: 24, 0x14: 6, 0x17: 8 }; // values one after another, always this many bytes

export const TYPE_NAMES = { 0x01: "String", 0x02: "Bool", 0x03: "Int32", 0x04: "Float", 0x05: "Double", 0x06: "UDim", 0x07: "UDim2", 0x08: "Ray", 0x09: "Faces", 0x0a: "Axes", 0x0b: "BrickColor", 0x0c: "Color3", 0x0d: "Vector2", 0x0e: "Vector3", 0x10: "CFrame", 0x12: "Enum", 0x13: "Ref", 0x14: "Vector3int16", 0x15: "NumberSequence", 0x16: "ColorSequence", 0x17: "NumberRange", 0x18: "Rect", 0x19: "PhysicalProperties", 0x1a: "Color3uint8", 0x1b: "Int64", 0x1c: "SharedString", 0x1d: "Bytecode", 0x1e: "OptionalCFrame", 0x1f: "UniqueId", 0x20: "Font", 0x21: "SecurityCapabilities", 0x22: "Content" };

export function decode(type, data, at, count) {
  const end = (o) => { if (o !== data.length) throw new Error(`${data.length - o} bytes left over`); };
  if (FIXED[type]) { end(at + count * FIXED[type]); return deinterleave(data, at, count, FIXED[type]); }
  if (PLAIN[type]) {
    const w = PLAIN[type];
    end(at + count * w);
    return Array.from({ length: count }, (_, i) => data.subarray(at + i * w, at + (i + 1) * w));
  }
  if (ARRAYS[type]) {
    const k = ARRAYS[type];
    end(at + count * 4 * k);
    const parts = Array.from({ length: k }, (_, j) => deinterleave(data, at + j * count * 4, count, 4));
    return Array.from({ length: count }, (_, i) => parts.map((p) => p[i]));
  }
  if (type === 0x1a) { end(at + count * 3); return Array.from({ length: count }, (_, i) => Buffer.of(data[at + i], data[at + count + i], data[at + 2 * count + i])); }
  if (type === 0x02 || type === 0x09 || type === 0x0a) { end(at + count); return Array.from({ length: count }, (_, i) => Buffer.of(data[at + i])); }
  if (type === 0x01 || type === 0x1d) {
    const cells = [];
    for (let i = 0; i < count; i++) { const n = data.readUInt32LE(at); cells.push(data.subarray(at, at + 4 + n)); at += 4 + n; }
    end(at);
    return cells;
  }
  if (type === 0x19) {
    const cells = [];
    for (let i = 0; i < count; i++) { const f = data[at]; const size = f & 1 ? (f & 2 ? 25 : 21) : 1; cells.push(data.subarray(at, at + size)); at += size; }
    end(at);
    return cells;
  }
  if (type === 0x13) { end(at + count * 4); return readReferents(data, at, count); }
  if (type === 0x15 || type === 0x16) {
    const per = type === 0x15 ? 12 : 20;
    const cells = [];
    for (let i = 0; i < count; i++) { const n = data.readUInt32LE(at); cells.push(data.subarray(at, at + 4 + n * per)); at += 4 + n * per; }
    end(at);
    return cells;
  }
  if (type === 0x20) {
    const cells = [];
    for (let i = 0; i < count; i++) {
      const start = at;
      at += 4 + data.readUInt32LE(at); at += 3; at += 4 + data.readUInt32LE(at);
      cells.push(data.subarray(start, at));
    }
    end(at);
    return cells;
  }
  if (type === 0x22) {
    // source numbers (interleaved), then the uri strings, the object references and the external references
    const sources = deinterleave(data, at, count, 4).map((b) => b.readUInt32BE(0));
    let o = at + count * 4;
    const uriCount = data.readUInt32LE(o); o += 4;
    const uris = [];
    for (let i = 0; i < uriCount; i++) { const n = data.readUInt32LE(o); uris.push(data.subarray(o, o + 4 + n)); o += 4 + n; }
    const objCount = data.readUInt32LE(o); o += 4;
    const objs = readReferents(data, o, objCount); o += objCount * 4;
    const extCount = data.readUInt32LE(o); o += 4;
    o += extCount * 4;
    end(o);
    if (extCount) throw new Error("Content with external references");
    if (sources.some((s) => s > 2)) throw new Error("Content source type not known");
    let ui = 0, oi = 0;
    // (source type 2 is a uri, 1 an object: a model saved by Studio in 2026 has one uri string per value of type 2 and none of type 1)
    return sources.map((s) => (s === 2 ? { s, uri: uris[ui++] } : s === 1 ? { s, obj: objs[oi++] } : { s }));
  }
  if (type === 0x10 || type === 0x1e) {
    const opt = type === 0x1e;
    let o = at;
    if (opt) { if (data[o] !== 0x10) throw new Error("OptionalCFrame layout"); o++; }
    const rot = [];
    for (let i = 0; i < count; i++) { const id = data[o]; const len = id === 0 ? 37 : 1; rot.push(data.subarray(o, o + len)); o += len; }
    const xyz = [0, 1, 2].map((k) => deinterleave(data, o + k * count * 4, count, 4)); o += count * 12;
    let flags = null;
    if (opt) { if (data[o] !== 0x02) throw new Error("OptionalCFrame flags"); flags = data.subarray(o + 1, o + 1 + count); o += 1 + count; }
    end(o);
    return rot.map((r, i) => ({ rot: r, xyz: [xyz[0][i], xyz[1][i], xyz[2][i]], flag: opt ? flags[i] : 0 }));
  }
  throw new Error(`value type 0x${type.toString(16)} not handled`);
}

export function encode(type, cells) {
  if (FIXED[type]) return interleave(cells, FIXED[type]);
  if (PLAIN[type] || type === 0x01 || type === 0x1d || type === 0x19 || type === 0x15 || type === 0x16 || type === 0x20) return Buffer.concat(cells);
  if (ARRAYS[type]) return Buffer.concat(Array.from({ length: ARRAYS[type] }, (_, j) => interleave(cells.map((c) => c[j]), 4)));
  if (type === 0x1a) return Buffer.concat([0, 1, 2].map((k) => Buffer.from(cells.map((c) => c[k]))));
  if (type === 0x02 || type === 0x09 || type === 0x0a) return Buffer.concat(cells);
  if (type === 0x13) return writeReferents(cells);
  if (type === 0x22) {
    const sources = cells.map((c) => { const b = Buffer.alloc(4); b.writeUInt32BE(c.s); return b; });
    const uris = cells.filter((c) => c.s === 2).map((c) => c.uri);
    const objs = cells.filter((c) => c.s === 1).map((c) => c.obj);
    return Buffer.concat([interleave(sources, 4), u32(uris.length), ...uris, u32(objs.length), writeReferents(objs), u32(0)]);
  }
  if (type === 0x10 || type === 0x1e) {
    const opt = type === 0x1e;
    const parts = [...cells.map((c) => c.rot), ...[0, 1, 2].map((k) => interleave(cells.map((c) => c.xyz[k]), 4))];
    return opt ? Buffer.concat([Buffer.of(0x10), ...parts, Buffer.of(0x02), Buffer.from(cells.map((c) => c.flag))]) : Buffer.concat(parts);
  }
  throw new Error(`value type 0x${type.toString(16)} not handled`);
}
