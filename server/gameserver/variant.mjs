// Variant and Tuple values in event items (item 0x19), from the stock v6
// capture: a Tuple is a varint count then Variants; a Variant is a type byte
// (the property wire type) then the value as properties encode it:
//   0x00 nil, 0x02 string (varint length + bytes), 0x09 bool, 0x0a int
//   (zigzag varint), 0x0b float, 0x0c double, 0x16 Vector3 (3 f32), 0x1b
//   CFrame, 0x1c instance (peer byte + u32 id, peer 0 = nil), 0x1e array
//   (varint count + Variants), 0x1f dictionary (varint count + (string key,
//   Variant)).
// Values use the Luau host's marshalled form: numbers, strings, booleans,
// null, { $v3 }, { $cf }, { $i: nodeId }, arrays and plain objects.

export class VariantReader {
  constructor(buffer, offset = 0) { this.b = buffer; this.o = offset; }
  need(n) { if (this.o + n > this.b.length) throw new Error("variant past end"); }
  u8() { this.need(1); return this.b[this.o++]; }
  u32() { this.need(4); const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  f32() { this.need(4); const v = this.b.readFloatLE(this.o); this.o += 4; return v; }
  f64() { this.need(8); const v = this.b.readDoubleLE(this.o); this.o += 8; return v; }
  varint() {
    let value = 0, shift = 0, byte;
    do { byte = this.u8(); value += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80);
    return value;
  }
  string() { const n = this.varint(); this.need(n); const s = this.b.toString("utf8", this.o, this.o + n); this.o += n; return s; }
  ref() { const peer = this.u8(); if (!peer) return null; return this.u32(); }
  u16() { this.need(2); const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
}

// The rotations a CFrame sends as one byte (row by row), keyed by that byte.
const AXIS_ROTATIONS = new Map([
  [0x02, [1, 0, 0, 0, 1, 0, 0, 0, 1]], [0x03, [1, 0, 0, 0, 0, -1, 0, 1, 0]], [0x05, [1, 0, 0, 0, -1, 0, 0, 0, -1]], [0x06, [1, 0, 0, 0, 0, 1, 0, -1, 0]],
  [0x07, [0, 1, 0, 1, 0, 0, 0, 0, -1]], [0x09, [0, 0, 1, 1, 0, 0, 0, 1, 0]], [0x0a, [0, -1, 0, 1, 0, 0, 0, 0, 1]], [0x0c, [0, 0, -1, 1, 0, 0, 0, -1, 0]],
  [0x0d, [0, 1, 0, 0, 0, 1, 1, 0, 0]], [0x0e, [0, 0, -1, 0, 1, 0, 1, 0, 0]], [0x10, [0, -1, 0, 0, 0, -1, 1, 0, 0]], [0x11, [0, 0, 1, 0, -1, 0, 1, 0, 0]],
  [0x14, [-1, 0, 0, 0, 1, 0, 0, 0, -1]], [0x15, [-1, 0, 0, 0, 0, 1, 0, 1, 0]], [0x17, [-1, 0, 0, 0, -1, 0, 0, 0, 1]], [0x18, [-1, 0, 0, 0, 0, -1, 0, -1, 0]],
  [0x19, [0, 1, 0, -1, 0, 0, 0, 0, 1]], [0x1b, [0, 0, -1, -1, 0, 0, 0, 1, 0]], [0x1c, [0, -1, 0, -1, 0, 0, 0, 0, -1]], [0x1e, [0, 0, 1, -1, 0, 0, 0, -1, 0]],
  [0x1f, [0, 1, 0, 0, 0, -1, -1, 0, 0]], [0x20, [0, 0, 1, 0, 1, 0, -1, 0, 0]], [0x22, [0, -1, 0, 0, 0, 1, -1, 0, 0]], [0x23, [0, 0, -1, 0, -1, 0, -1, 0, 0]],
]);

// A CFrame variant: the position (3 floats), a rotation byte (0: a compressed quaternion follows, a u16 and a u32 as the server writes
// CFrame properties; else one of the 24 axis aligned rotations), as [x, y, z, 9 rotation numbers].
function readCFrame(r) {
  const position = [r.f32(), r.f32(), r.f32()].map(round);
  const tag = r.u8();
  if (tag !== 0) {
    const rotation = AXIS_ROTATIONS.get(tag);
    if (!rotation) throw new Error(`unknown CFrame rotation id ${tag}`);
    return [...position, ...rotation];
  }
  const a = r.u16(), packed = r.u32();
  const largest = packed >>> 30, b = (packed >>> 15) & 0x7fff, c = packed & 0x7fff;
  const s15 = (v) => (v >= 0x4000 ? v - 0x8000 : v);
  const kept = [a & 0x7fff, b, c].map((v) => s15(v) / (Math.SQRT2 * 16383));
  const q = [0, 0, 0, 0];
  let k = 0;
  for (let i = 0; i < 4; i++) if (i !== largest) q[i] = kept[k++];
  q[largest] = Math.sqrt(Math.max(0, 1 - kept.reduce((sum, v) => sum + v * v, 0)));
  const length = Math.hypot(...q) || 1;
  const [x, y, z, w] = q.map((v) => v / length);
  return [...position, ...[
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ].map(round)];
}

// A CFrame as bytes (after its type byte): the position, a 0 byte, and the rotation as a compressed quaternion.
function encodeCFrame(value) {
  const [x, y, z, m11, m12, m13, m21, m22, m23, m31, m32, m33] = value;
  let qx, qy, qz, qw;
  const trace = m11 + m22 + m33;
  if (trace > 0) { const s = 0.5 / Math.sqrt(trace + 1); qw = 0.25 / s; qx = (m32 - m23) * s; qy = (m13 - m31) * s; qz = (m21 - m12) * s; }
  else if (m11 > m22 && m11 > m33) { const s = 2 * Math.sqrt(1 + m11 - m22 - m33); qw = (m32 - m23) / s; qx = 0.25 * s; qy = (m12 + m21) / s; qz = (m13 + m31) / s; }
  else if (m22 > m33) { const s = 2 * Math.sqrt(1 + m22 - m11 - m33); qw = (m13 - m31) / s; qx = (m12 + m21) / s; qy = 0.25 * s; qz = (m23 + m32) / s; }
  else { const s = 2 * Math.sqrt(1 + m33 - m11 - m22); qw = (m21 - m12) / s; qx = (m13 + m31) / s; qy = (m23 + m32) / s; qz = 0.25 * s; }
  const length = Math.hypot(qx, qy, qz, qw) || 1;
  const q = [qx / length, qy / length, qz / length, qw / length];
  let largest = 0;
  for (let i = 1; i < 4; i++) if (Math.abs(q[i]) > Math.abs(q[largest])) largest = i;
  const scale = (q[largest] < 0 ? -1 : 1) * Math.SQRT2 * 16383;
  const [a, b, c] = q.filter((_, i) => i !== largest).map((v) => Math.round(v * scale) & 0x7fff);
  const packed = Buffer.alloc(7);
  packed.writeUInt16LE(a, 1);
  packed.writeUInt32LE(((largest * 2 ** 30) + (b << 15) + c) >>> 0, 3);
  const position = Buffer.alloc(12);
  [x, y, z].forEach((v, i) => position.writeFloatLE(v, i * 4));
  return Buffer.concat([position, packed]);
}

const round = (v) => Math.round(v * 1e6) / 1e6;

// The deepest nesting of arrays, dictionaries and tuples a client may send, and the keys no
// client dictionary may have: "$i", "$v3", ... are how the scripts' side marks an Instance or a
// Vector3 (a client's dictionary with one would hand the script any node of the server), and
// "__proto__" would change the dictionary's own prototype.
const MAX_DEPTH = 32;
const forbiddenKey = (key) => key.startsWith("$") || key === "__proto__";

/** One value of a typed parameter (event signature types). */
export function readTyped(r, type, nodeOf) {
  r.depth = (r.depth ?? 0) + 1;
  try {
    if (r.depth > MAX_DEPTH) throw new Error("variant nested too deep");
    return readTypedInner(r, type, nodeOf);
  } finally { r.depth--; }
}
function readTypedInner(r, type, nodeOf) {
  switch (type) {
    case 0: return null;
    case 2: return r.string();
    case 9: return r.u8() !== 0;
    case 10: { const z = r.varint(); return z % 2 ? -(z + 1) / 2 : z / 2; }
    case 7: return r.varint();
    case 11: return round(r.f32());
    case 12: return r.f64();
    case 22: return { $v3: [r.f32(), r.f32(), r.f32()].map(round) };
    case 27: return { $cf: readCFrame(r) };
    case 19: return { $c3: [r.f32(), r.f32(), r.f32()].map(round) };
    case 28: { const id = r.ref(); const node = id === null ? null : nodeOf(id); return node ? { $i: node.id } : null; }
    case 29: return readTuple(r, nodeOf);
    case 30: { const n = r.varint(); const out = []; for (let i = 0; i < n; i++) out.push(readVariant(r, nodeOf)); return out; }
    case 31: {
      const n = r.varint();
      const out = {};
      for (let i = 0; i < n; i++) { const key = r.string(); const value = readVariant(r, nodeOf); if (!forbiddenKey(key)) out[key] = value; }
      return out;
    }
    default: throw new Error(`no variant decoder for type ${type}`);
  }
}
export function readVariant(r, nodeOf) {
  const type = r.u8();
  // In a Variant, type 7 is an EnumItem: the enum's index (u16), then the item's value (varint). The value is what a script gets.
  if (type === 7) { r.u16(); return r.varint(); }
  return readTyped(r, type, nodeOf);
}
export function readTuple(r, nodeOf) {
  const n = r.varint();
  const out = [];
  for (let i = 0; i < n; i++) out.push(readVariant(r, nodeOf));
  return out;
}

function varint(value) {
  const bytes = [];
  do { let byte = value % 128; value = Math.floor(value / 128); if (value) byte |= 0x80; bytes.push(byte); } while (value);
  return Buffer.from(bytes);
}
const str = (s) => { const b = Buffer.from(String(s), "utf8"); return Buffer.concat([varint(b.length), b]); };
const f32s = (values) => { const b = Buffer.alloc(4 * values.length); values.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; };

/** idOf(nodeId) -> the client's instance id, or undefined if the client doesn't have it. */
export function encodeVariant(value, idOf) {
  if (value === null || value === undefined) return Buffer.of(0);
  if (typeof value === "string") return Buffer.concat([Buffer.of(2), str(value)]);
  if (typeof value === "boolean") return Buffer.of(9, value ? 1 : 0);
  if (typeof value === "number") { const b = Buffer.alloc(9); b[0] = 12; b.writeDoubleLE(value, 1); return b; }
  if (Array.isArray(value)) return Buffer.concat([Buffer.of(30), varint(value.length), ...value.map((v) => encodeVariant(v, idOf))]);
  if (value.$v3) return Buffer.concat([Buffer.of(22), f32s(value.$v3)]);
  if ("$i" in value) {
    const id = idOf(value.$i);
    if (id === undefined) return Buffer.of(0);
    const b = Buffer.alloc(6); b[0] = 28; b[1] = 1; b.writeUInt32LE(id, 2); return b;
  }
  // An EnumItem whose enum's index in the schema enum list is known: 07 | u16 enum index | varint value (stock capture v8).
  if ("$enumIndex" in value) { const b = Buffer.alloc(3); b[0] = 7; b.writeUInt16LE(value.$enumIndex, 1); return Buffer.concat([b, varint(Number(value.v))]); }
  if ("$enum" in value) { const b = Buffer.alloc(9); b[0] = 12; b.writeDoubleLE(value.v, 1); return b; }
  // int64: 2C | zigzag varint (stock: TextChatMessage timestamp).
  if ("$i64" in value) { const n = Number(value.$i64); return Buffer.concat([Buffer.of(44), varint(n < 0 ? -2 * n - 1 : 2 * n)]); }
  if (Array.isArray(value.$cf) && value.$cf.length === 12) return Buffer.concat([Buffer.of(27), encodeCFrame(value.$cf)]);
  if (Array.isArray(value.$c3) && value.$c3.length === 3) return Buffer.concat([Buffer.of(19), f32s(value.$c3)]);
  if (value.$cf || value.$c3 || value.$bc || value.$ud2 || value.$ud) return Buffer.of(0); // not yet encoded
  const entries = Object.entries(value);
  return Buffer.concat([Buffer.of(31), varint(entries.length), ...entries.flatMap(([k, v]) => [str(k), encodeVariant(v, idOf)])]);
}
export function encodeTuple(values, idOf) {
  return Buffer.concat([varint(values.length), ...values.map((v) => encodeVariant(v, idOf))]);
}
export function encodeTyped(type, value, idOf) {
  switch (type) {
    case 29: return encodeTuple(value, idOf);
    // Dictionary parameter: varint count | (string key | variant)* (stock capture v8).
    case 31: {
      const entries = Object.entries(value ?? {});
      return Buffer.concat([varint(entries.length), ...entries.flatMap(([k, v]) => [str(k), encodeVariant(v, idOf)])]);
    }
    case 10: { const n = Number(value); return varint(n < 0 ? -2 * n - 1 : 2 * n); }
    case 2: return str(value);
    case 9: return Buffer.of(value ? 1 : 0);
    case 44: { const n = Number(value); return varint(n < 0 ? -2 * n - 1 : 2 * n); }
    case 7: return varint(Number(value));
    case 28: {
      const id = value && "$i" in value ? idOf(value.$i) : undefined;
      if (id === undefined) return Buffer.of(0);
      const b = Buffer.alloc(5); b[0] = 1; b.writeUInt32LE(id, 1); return b;
    }
    default: throw new Error(`no encoder for event parameter type ${type}`);
  }
}
