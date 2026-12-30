// rbx-reader (1.5) predates newer binary property types and silently drops
// them. Since 2024 Roblox saves asset properties (MeshId, TextureID,
// ShirtTemplate, ...) as type 0x22 Content, so newer models (avatar items,
// recent places) lost every mesh and texture id. upgradeBinary() rewrites
// Content PROP chunks as plain string chunks (URIs; "" for none or an object
// reference) before rbx-reader sees the file, and newer Font and
// PhysicalProperties values (below). parse() does both.
import { withSharedStrings, BinaryParser } from "./rbx-reader-patch.mjs"; // parsed instances keep one copy of their properties
import { planPacking, withPacking } from "./packed-storage.mjs";
import { zstdDecompressSync } from "node:zlib";
import { createRequire } from "node:module";
import { readXmlModel } from "./place-reader.mjs";

const MAGIC = Buffer.from("<roblox!", "latin1");
const requireCjs = createRequire(import.meta.url);

/**
 * rbx-reader's parseBuffer, without its XML attempt for binary files. Its
 * own parseBuffer hands every file to the XML parser first (jsdom: about 50
 * MB of code in every process that loads it, and a full text copy of the
 * file, GOATED(ECH): 460 MB of garbage, before each binary parse). Binary files go
 * straight to the binary parser here; XML files (.rbxlx, .rbxmx) load the
 * XML parser when one is first read.
 */
export function parseBuffer(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(MAGIC)) {
    const { result, instances } = BinaryParser.parse(buffer);
    return { result, instances };
  }
  // XML (.rbxlx, .rbxmx): place-reader.mjs reads it as rbx-reader's XML
  // parser does, without its DOM (jsdom). XML_READER=rbx-reader uses that one.
  if (process.env.XML_READER === "rbx-reader") {
    const xml = requireCjs("rbx-reader/dist/XmlParser.js");
    return (xml?.default ?? xml).parse(buffer);
  }
  return readXmlModel(buffer);
}

// into: a scratch buffer to decompress into (its first size bytes are the result).
export function lz4Block(input, size, into = null) {
  const out = into && into.length >= size ? into.subarray(0, size) : Buffer.alloc(size);
  let i = 0, o = 0;
  while (i < input.length) {
    const token = input[i++];
    let literal = token >> 4;
    if (literal === 15) { let b; do { b = input[i++]; literal += b; } while (b === 255); }
    input.copy(out, o, i, i + literal); i += literal; o += literal;
    if (i >= input.length) break;
    const offset = input[i] | (input[i + 1] << 8); i += 2;
    let match = token & 15;
    if (match === 15) { let b; do { b = input[i++]; match += b; } while (b === 255); }
    match += 4;
    for (let k = 0; k < match; k++, o++) out[o] = out[o - offset];
  }
  return out;
}

// scratch: { buffer } reused for LZ4 chunks (the data is only valid until the
// next call); without it each chunk gets its own buffer.
function chunkData(buffer, at, scratch = null) {
  const compressed = buffer.readUInt32LE(at + 4), size = buffer.readUInt32LE(at + 8);
  const start = at + 16;
  if (!compressed) return { data: buffer.subarray(start, start + size), end: start + size };
  const raw = buffer.subarray(start, start + compressed);
  if (raw.readUInt32BE(0) === 0x28b52ffd) return { data: zstdDecompressSync(raw), end: start + compressed };
  if (scratch && !(scratch.buffer?.length >= size)) scratch.buffer = Buffer.allocUnsafeSlow(Math.max(size, 1 << 20));
  return { data: lz4Block(raw, size, scratch?.buffer), end: start + compressed };
}

/** An LZ4 block holding data as one run of literals (valid LZ4, no compression). */
function lz4Literals(data) {
  const head = [];
  if (data.length < 15) head.push(data.length << 4);
  else {
    head.push(0xf0);
    let rest = data.length - 15;
    while (rest >= 255) { head.push(255); rest -= 255; }
    head.push(rest);
  }
  return Buffer.concat([Buffer.from(head), data]);
}

// Interleaved, zigzag-rotated int32 array (the binary format's integer arrays).
function interleavedInt32(data, at, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const v = ((data[at + i] << 24) | (data[at + count + i] << 16) | (data[at + 2 * count + i] << 8) | data[at + 3 * count + i]) >>> 0;
    out.push((v >>> 1) ^ -(v & 1));
  }
  return out;
}

// Content (0x22): source types (interleaved i32 per instance: 0 none, 1 uri,
// 2 object), then u32 uri count + strings, then object references.
function contentToStrings(data, instances) {
  let at = 4;
  const nameLength = data.readUInt32LE(at); at += 4 + nameLength;
  if (data[at] !== 0x22) return null;
  const head = data.subarray(0, at);
  at += 1;
  const kinds = interleavedInt32(data, at, instances); at += 4 * instances;
  const uriCount = data.readUInt32LE(at); at += 4;
  if (uriCount !== kinds.filter((k) => k === 1).length) return null;
  const uris = [];
  for (let i = 0; i < uriCount; i++) { const n = data.readUInt32LE(at); at += 4; uris.push(data.subarray(at, at + n)); at += n; }
  const parts = [head, Buffer.of(0x01)];
  let next = 0;
  for (const kind of kinds) {
    const value = kind === 1 ? uris[next++] : Buffer.alloc(0);
    const length = Buffer.alloc(4); length.writeUInt32LE(value.length);
    parts.push(length, value);
  }
  return Buffer.concat(parts);
}

// Font (0x20, not known to rbx-reader): per instance a family string, u16
// weight, u8 style and a cached face id string. Rewritten as string values
// holding JSON ({ family, weight, italic }), which the replication encoder
// and the server runtime read.
function fontsToStrings(data, instances) {
  let at = 4;
  const nameLength = data.readUInt32LE(at); at += 4 + nameLength;
  if (data[at] !== 0x20) return null;
  const head = data.subarray(0, at);
  at += 1;
  const parts = [head, Buffer.of(0x01)];
  for (let i = 0; i < instances; i++) {
    const familyLength = data.readUInt32LE(at); at += 4;
    const family = data.toString("utf8", at, at + familyLength); at += familyLength;
    const weight = data.readUInt16LE(at); at += 2;
    const style = data[at]; at += 1;
    const faceLength = data.readUInt32LE(at); at += 4 + faceLength;
    const value = Buffer.from(JSON.stringify({ family, weight, italic: style === 1 }), "utf8");
    const length = Buffer.alloc(4); length.writeUInt32LE(value.length);
    parts.push(length, value);
  }
  return at === data.length ? Buffer.concat(parts) : null;
}

// PhysicalProperties (0x19): the file has 00 (default) or 01 + five plain
// little-endian floats (Density, Friction, Elasticity, FrictionWeight,
// ElasticityWeight); files from recent Studio write 02 (default) or 03 + six
// (the sixth is AcousticAbsorption). rbx-reader only knows 00 / 01, and reads
// the floats as "RBX floats" (sign bit rotated to the end), so every custom
// value came out wrong (a density of 2e-38), and with the newer layout every
// value after the first in a chunk was misaligned too. Rewritten as 00 / 01
// with each float rotated the way rbx-reader expects; AcousticAbsorption is
// left out.
function physicalPropertiesForReader(data, instances) {
  let at = 4;
  const nameLength = data.readUInt32LE(at); at += 4 + nameLength;
  if (data[at] !== 0x19) return null;
  const parts = [data.subarray(0, at + 1)];
  at += 1;
  let custom = false;
  for (let i = 0; i < instances; i++) {
    const flag = data[at];
    if (flag === 0 || flag === 2) { parts.push(Buffer.of(0)); at += 1; continue; }
    if (flag !== 1 && flag !== 3) return null;
    const value = Buffer.alloc(21);
    value[0] = 1;
    for (let k = 0; k < 5; k++) {
      const bits = data.readUInt32LE(at + 1 + k * 4);
      value.writeUInt32LE(((bits << 1) | (bits >>> 31)) >>> 0, 1 + k * 4);
    }
    parts.push(value);
    at += flag === 3 ? 25 : 21;
    custom = true;
  }
  return at === data.length && (custom || parts.length > 1) ? Buffer.concat(parts) : null;
}

// Vector3int16 (0x14; TerrainRegion.ExtentsMin / ExtentsMax): three
// little-endian int16 per instance, not interleaved. rbx-reader skips the
// type (the values came out undefined), so it is rewritten as a Vector3
// (0x0E: interleaved "RBX floats", all X, then Y, then Z), which it reads
// as [x, y, z]; the runtime gives scripts Vector3int16 by the API's type.
function vector3int16ToVector3(data, instances) {
  let at = 4;
  const nameLength = data.readUInt32LE(at); at += 4 + nameLength;
  if (data[at] !== 0x14 || data.length !== at + 1 + 6 * instances) return null;
  const head = Buffer.from(data.subarray(0, at + 1));
  head[at] = 0x0e;
  const out = Buffer.alloc(12 * instances);
  const view = new DataView(new ArrayBuffer(4));
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < instances; i++) {
      view.setFloat32(0, data.readInt16LE(at + 1 + 6 * i + 2 * axis));
      const bits = view.getUint32(0);
      const rbx = ((bits << 1) | (bits >>> 31)) >>> 0;
      for (let b = 0; b < 4; b++) out[axis * 4 * instances + b * instances + i] = (rbx >>> (24 - 8 * b)) & 255;
    }
  }
  return Buffer.concat([head, out]);
}

// AttributesSerialize is renamed while rbx-reader reads the file, so its
// attribute decoder (which misreads numbers and fails on some files) leaves the
// bytes alone; parse() puts the name back and attributes.mjs decodes them.
const ATTRIBUTES = "AttributesSerialize", ATTRIBUTES_RAW = "AttributesSerializeRaw";
function renameProperty(data, from, to) {
  const nameLength = data.readUInt32LE(4);
  if (data.toString("latin1", 8, 8 + nameLength) !== from) return null;
  const head = Buffer.alloc(8);
  data.copy(head, 0, 0, 4);
  head.writeUInt32LE(Buffer.byteLength(to, "latin1"), 4);
  return Buffer.concat([head, Buffer.from(to, "latin1"), data.subarray(8 + nameLength)]);
}

/**
 * One PROP chunk's data as upgradeBinary() rewrites it (newer types as
 * rbx-reader reads them, AttributesSerialize renamed), or null if it stays
 * as it is. instances: how many objects the chunk's class has.
 */
export function upgradeChunk(data, instances) {
  try { return instances ? contentToStrings(data, instances) ?? fontsToStrings(data, instances) ?? physicalPropertiesForReader(data, instances) ?? vector3int16ToVector3(data, instances) ?? renameProperty(data, ATTRIBUTES, ATTRIBUTES_RAW) : null; } catch { return null; }
}

/** The file with Content properties as strings; the same buffer when there are none. */
export function upgradeBinary(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32 || !buffer.subarray(0, 8).equals(MAGIC)) return buffer;
  const counts = new Map(); // class group id -> instance count
  const chunks = [];
  // Chunks decompressed into one reused buffer (nothing below keeps `data`):
  // a buffer per chunk was 176 MB of short-lived allocations for GOATED(ECH).
  const scratch = {};
  let changed = false, at = 32;
  while (at + 16 <= buffer.length) {
    const name = buffer.toString("latin1", at, at + 4);
    const { data, end } = chunkData(buffer, at, scratch);
    let out = null;
    if (name === "INST") {
      const nameLength = data.readUInt32LE(4);
      counts.set(data.readUInt32LE(0), data.readUInt32LE(8 + nameLength + 1));
    } else if (name === "PROP") {
      out = upgradeChunk(data, counts.get(data.readUInt32LE(0)));
    }
    if (out) {
      changed = true;
      // Written as an LZ4 block of literals: rbx-reader reads uncompressed
      // chunks from the wrong place (its reader ignores the view's offset).
      const packed = lz4Literals(out);
      const header = Buffer.alloc(16);
      header.write("PROP", 0, "latin1"); header.writeUInt32LE(packed.length, 4); header.writeUInt32LE(out.length, 8);
      chunks.push(header, packed);
    } else chunks.push(buffer.subarray(at, end));
    at = end;
    if (name === "END\0") break;
  }
  if (!changed) return buffer;
  if (at < buffer.length) chunks.push(buffer.subarray(at));
  return Buffer.concat([buffer.subarray(0, 32), ...chunks]);
}

/** rbx-reader's parseBuffer, with newer property types upgraded first. */
// rbx-reader's ByteReader.Array() reads from the start of the underlying
// ArrayBuffer and ignores the Buffer's byteOffset: a Buffer that is a view
// into a larger allocation (Node does this for some reads and concats, more
// often on newer versions) fails with "Invalid RBXM/RBXL file" or parses
// garbage. Hand it a copy that owns its memory from offset 0.
export function ownBuffer(buffer) {
  const bytes = Buffer.isBuffer(buffer) || buffer instanceof Uint8Array ? buffer : Buffer.from(buffer);
  if (bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.length) return Buffer.from(bytes.buffer, 0, bytes.length);
  return Buffer.from(Uint8Array.from(bytes).buffer);
}

// pack: ServerStorage is not parsed into objects but kept packed
// (packed-storage.mjs); the result's `packed` is the PackedStore.

export function parse(input, { pack = false } = {}) {
  const buffer = ownBuffer(input);
  let upgraded = buffer;
  try { upgraded = ownBuffer(upgradeBinary(buffer)); } catch { upgraded = buffer; }
  let plan = null;
  if (pack) { const scratch = {}; try { plan = planPacking(upgraded, { readChunk: (b, at) => chunkData(b, at, scratch) }); } catch (error) { console.log(`[place] not packed: ${error.message}`); } }
  let parsed;
  // Repeated strings of the file become one string each (rbx-reader-patch.mjs).
  try { parsed = withSharedStrings(() => withPacking(plan, () => parseBuffer(upgraded))); }
  catch (error) { if (upgraded === buffer) throw error; return withSharedStrings(() => parseBuffer(buffer)); }
  if (plan) parsed.packed = plan.finish();
  for (const instance of parsed.instances ?? []) {
    const raw = instance?.Properties?.[ATTRIBUTES_RAW];
    if (!raw) continue;
    delete instance.Properties[ATTRIBUTES_RAW];
    instance.Properties[ATTRIBUTES] = raw;
  }
  return parsed;
}

/** How many PROP chunks of each type id a file has that rbx-reader does not know (diagnostics). */
export function unknownTypes(buffer) {
  const found = {};
  if (!buffer.subarray(0, 8).equals(MAGIC)) return found;
  let at = 32;
  while (at + 16 <= buffer.length) {
    const name = buffer.toString("latin1", at, at + 4);
    const { data, end } = chunkData(buffer, at);
    if (name === "PROP") {
      const n = data.readUInt32LE(4); const type = data[8 + n]; const prop = data.toString("latin1", 8, 8 + n);
      if (type > 31) (found[`0x${type.toString(16)}`] ??= new Set()).add(prop);
    }
    at = end;
    if (name === "END\0") break;
  }
  return Object.fromEntries(Object.entries(found).map(([k, v]) => [k, [...v]]));
}
