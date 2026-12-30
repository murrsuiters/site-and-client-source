// Instance attributes as place files save them (the AttributesSerialize
// property), decoded for the server's scripts. rbx-reader's own decoder
// (a wasm module) misreads numbers and gives up on some files, so
// rbx-binary.mjs hands the raw bytes through and they are decoded here.
//
// Format (rbx-dom client/docs/attributes.md): u32 count, then per attribute a
// u32-length name, a type byte and the value:
//   0x02 string   0x03 bool      0x05 float32   0x06 float64   0x09 UDim
//   0x0A UDim2    0x0E BrickColor 0x0F Color3   0x10 Vector2   0x11 Vector3
//   0x14 CFrame   0x15 EnumItem  0x17 NumberSequence 0x19 ColorSequence
//   0x1B NumberRange 0x1C Rect   0x21 Font
// Values come out in the form Luau receives them ({ $v3: [...] }, ...).

import { enumItemName } from "./roblox-api.mjs";

const FACES = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];

/** Map(name -> value as Luau receives it) from AttributesSerialize bytes; empty when unreadable. */
export function decodeAttributes(bytes) {
  const out = new Map();
  if (!bytes || bytes.length < 4) return out;
  let at = 0;
  const u8 = () => bytes[at++];
  const u32 = () => { const v = bytes.readUInt32LE(at); at += 4; return v; };
  const i32 = () => { const v = bytes.readInt32LE(at); at += 4; return v; };
  const f32 = () => { const v = bytes.readFloatLE(at); at += 4; return v; };
  const f64 = () => { const v = bytes.readDoubleLE(at); at += 8; return v; };
  const str = () => { const n = u32(); const s = bytes.toString("utf8", at, at + n); at += n; return s; };
  const vec = (n) => Array.from({ length: n }, f32);
  try {
    const count = u32();
    for (let i = 0; i < count; i++) {
      const name = str();
      const type = u8();
      let value;
      switch (type) {
        case 0x02: value = str(); break;
        case 0x03: value = u8() !== 0; break;
        case 0x05: value = f32(); break;
        case 0x06: value = f64(); break;
        case 0x09: { const s = f32(); value = { $ud: [s, i32()] }; break; }
        case 0x0A: { const xs = f32(), xo = i32(), ys = f32(), yo = i32(); value = { $ud2: [xs, xo, ys, yo] }; break; }
        case 0x0E: value = { $bc: u32() }; break;
        case 0x0F: value = { $c3: vec(3) }; break;
        case 0x10: value = { $v2: vec(2) }; break;
        case 0x11: value = { $v3: vec(3) }; break;
        case 0x14: {
          const position = vec(3);
          const id = u8();
          let rotation;
          if (id === 0) rotation = vec(9);
          else {
            const right = FACES[Math.floor((id - 1) / 6)], up = FACES[(id - 1) % 6];
            const back = [right[1] * up[2] - up[1] * right[2], right[2] * up[0] - up[2] * right[0], right[0] * up[1] - up[0] * right[1]];
            rotation = [0, 1, 2].flatMap((r) => [right[r], up[r], back[r]]);
          }
          value = { $cf: [...position, ...rotation] };
          break;
        }
        case 0x15: { const enumName = str(); const v = u32(); value = { $enum: `${enumName}.${enumItemName(enumName, v) ?? v}`, v }; break; }
        case 0x17: {
          const n = u32();
          value = { $ns: Array.from({ length: n }, () => { const envelope = f32(), time = f32(), v = f32(); return [time, v, envelope]; }) };
          break;
        }
        case 0x19: {
          const n = u32();
          value = { $cs: Array.from({ length: n }, () => { f32(); const time = f32(); return [time, ...vec(3)]; }) };
          break;
        }
        case 0x1B: value = { $nr: vec(2).map((v) => (Number.isFinite(v) ? v : Math.sign(v) * 1e308)) }; break;
        case 0x1C: value = { $rect: vec(4) }; break;
        case 0x21: {
          const weight = bytes.readUInt16LE(at); at += 2;
          const style = u8();
          const family = str();
          str(); // cached face id
          value = { $font: [family, weight, style === 1 ? "Italic" : "Normal"] };
          break;
        }
        default: return out; // unknown type: the rest can't be read
      }
      out.set(name, value);
    }
  } catch { /* truncated: keep what was read */ }
  return out;
}

/** A Luau-form attribute value in the shape the server keeps (what the runtime's #in gives). */
export function plainAttribute(value) {
  if (value === null || typeof value !== "object") return value;
  if (value.$v3) return value.$v3;
  if (value.$c3) return value.$c3;
  if (value.$cf) return value.$cf;
  if (value.$v2) return value.$v2;
  if (value.$ud) return value.$ud;
  if (value.$ud2) { const u = value.$ud2; return [[u[0], u[1]], [u[2], u[3]]]; }
  if ("$bc" in value) return value.$bc;
  if ("$enum" in value) return value.v;
  if (value.$nr) return { Min: value.$nr[0], Max: value.$nr[1] };
  if (value.$ns) return value.$ns.map(([Time, Value, Envelope]) => ({ Time, Value, Envelope }));
  if (value.$cs) return value.$cs.map(([Time, r, g, b]) => ({ Time, Color: [r, g, b], EnvelopeMaybe: 0 }));
  if (value.$rect) return value.$rect;
  if (value.$font) return { family: value.$font[0], weight: value.$font[1], italic: value.$font[2] === "Italic" };
  return value;
}

// ---- encoding (to clients: the AttributesReplicate property and item 0x83) -------
const f32s = (values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeFloatLE(Number(v) || 0, i * 4)); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const lenString = (text) => { const b = Buffer.from(String(text), "utf8"); return Buffer.concat([u32(b.length), b]); };

/** One attribute value (as Luau sends it) in attribute serialization, type byte first; null if it has none. */
export function encodeAttributeValue(value) {
  if (typeof value === "string") return Buffer.concat([Buffer.of(0x02), lenString(value)]);
  if (typeof value === "boolean") return Buffer.of(0x03, value ? 1 : 0);
  if (typeof value === "number") { const b = Buffer.alloc(9); b[0] = 0x06; b.writeDoubleLE(value, 1); return b; }
  if (!value || typeof value !== "object") return null;
  if (value.$ud) { const b = Buffer.alloc(9); b[0] = 0x09; b.writeFloatLE(value.$ud[0], 1); b.writeInt32LE(Math.round(value.$ud[1]), 5); return b; }
  if (value.$ud2) {
    const b = Buffer.alloc(17); b[0] = 0x0a; const u = value.$ud2;
    b.writeFloatLE(u[0], 1); b.writeInt32LE(Math.round(u[1]), 5); b.writeFloatLE(u[2], 9); b.writeInt32LE(Math.round(u[3]), 13);
    return b;
  }
  if ("$bc" in value) return Buffer.concat([Buffer.of(0x0e), u32(value.$bc)]);
  if (value.$c3) return Buffer.concat([Buffer.of(0x0f), f32s(value.$c3)]);
  if (value.$v2) return Buffer.concat([Buffer.of(0x10), f32s(value.$v2)]);
  if (value.$v3) return Buffer.concat([Buffer.of(0x11), f32s(value.$v3)]);
  if (value.$cf) return Buffer.concat([Buffer.of(0x14), f32s(value.$cf.slice(0, 3)), Buffer.of(0), f32s(value.$cf.slice(3, 12))]);
  if (typeof value.$enum === "string") return Buffer.concat([Buffer.of(0x15), lenString(value.$enum.split(".")[0]), u32(Number(value.v) || 0)]);
  if (value.$ns) return Buffer.concat([Buffer.of(0x17), u32(value.$ns.length), ...value.$ns.map(([time, v, envelope]) => f32s([envelope ?? 0, time, v]))]);
  if (value.$cs) return Buffer.concat([Buffer.of(0x19), u32(value.$cs.length), ...value.$cs.map(([time, r, g, b]) => f32s([0, time, r, g, b]))]);
  if (value.$nr) return Buffer.concat([Buffer.of(0x1b), f32s(value.$nr)]);
  if (value.$rect) return Buffer.concat([Buffer.of(0x1c), f32s(value.$rect)]);
  if (value.$font) {
    const head = Buffer.alloc(4); head[0] = 0x21; head.writeUInt16LE(Number(value.$font[1]) || 400, 1); head[3] = value.$font[2] === "Italic" ? 1 : 0;
    return Buffer.concat([head, lenString(value.$font[0] ?? ""), lenString("")]);
  }
  return null;
}

/** A node's attributes (Map name -> value as Luau sends it) as one blob; null when there are none to send. */
export function encodeAttributes(attributes) {
  const parts = [];
  let count = 0;
  for (const [name, value] of attributes ?? []) {
    const encoded = value === null || value === undefined ? null : encodeAttributeValue(value);
    if (!encoded) continue;
    parts.push(lenString(name), encoded);
    count++;
  }
  return count ? Buffer.concat([u32(count), ...parts]) : null;
}
