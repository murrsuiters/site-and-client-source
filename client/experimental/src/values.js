// Values as they travel with RemoteEvents (server/gameserver/variant.mjs says how
// each was found) and in attributes (server/gameserver/attributes.mjs).
import { T, Val } from "./api.js";
import { smallestThree, s15, Writer, Reader } from "./wire.js";

const AXES = {
  2: [1, 0, 0, 0, 1, 0, 0, 0, 1], 3: [1, 0, 0, 0, 0, -1, 0, 1, 0], 5: [1, 0, 0, 0, -1, 0, 0, 0, -1], 6: [1, 0, 0, 0, 0, 1, 0, -1, 0], 7: [0, 1, 0, 1, 0, 0, 0, 0, -1], 9: [0, 0, 1, 1, 0, 0, 0, 1, 0],
  10: [0, -1, 0, 1, 0, 0, 0, 0, 1], 12: [0, 0, -1, 1, 0, 0, 0, -1, 0], 13: [0, 1, 0, 0, 0, 1, 1, 0, 0], 14: [0, 0, -1, 0, 1, 0, 1, 0, 0], 16: [0, -1, 0, 0, 0, -1, 1, 0, 0], 17: [0, 0, 1, 0, -1, 0, 1, 0, 0],
  20: [-1, 0, 0, 0, 1, 0, 0, 0, -1], 21: [-1, 0, 0, 0, 0, 1, 0, 1, 0], 23: [-1, 0, 0, 0, -1, 0, 0, 0, 1], 24: [-1, 0, 0, 0, 0, -1, 0, -1, 0], 25: [0, 1, 0, -1, 0, 0, 0, 0, 1], 27: [0, 0, -1, -1, 0, 0, 0, 1, 0],
  28: [0, -1, 0, -1, 0, 0, 0, 0, -1], 30: [0, 0, 1, -1, 0, 0, 0, -1, 0], 31: [0, 1, 0, 0, 0, -1, -1, 0, 0], 32: [0, 0, 1, 0, 1, 0, -1, 0, 0], 34: [0, -1, 0, 0, 0, 1, -1, 0, 0], 35: [0, 0, -1, 0, -1, 0, -1, 0, 0],
};
const some = (r, n) => Array.from({ length: n }, () => r.f32());

/** by: { find(id), enumAt(index in the server's list) } */
export function readTyped(r, type, by) {
  switch (type) {
    case 0: return null;
    case 2: return r.text(r.varint());
    case 7: return r.varint();
    case 9: return r.u8() !== 0;
    case 10: case 44: return r.zigzag();
    case 11: return r.f32();
    case 12: return r.f64();
    case 13: return new Val(T.UDIM, [r.f32(), r.i32()]);
    case 14: return new Val(T.UDIM2, [[r.f32(), r.i32()], [r.f32(), r.i32()]]);
    case 18: return new Val(T.BRICK, r.u16());
    case 19: return new Val(T.COLOR, some(r, 3));
    case 21: return new Val(T.VECTOR2, some(r, 2));
    case 22: return new Val(T.VECTOR, some(r, 3));
    case 27: {
      const at = some(r, 3), id = r.u8();
      if (id) return new Val(T.CFRAME, [...at, ...(AXES[id] ?? AXES[2])]);
      const a = r.u16() & 0x7fff, packed = r.u32(), k = Math.SQRT2 * 16383;
      return new Val(T.CFRAME, [...at, ...smallestThree([s15(a) / k, s15((packed >>> 15) & 0x7fff) / k, s15(packed & 0x7fff) / k], packed >>> 30)]);
    }
    case 28: return by.find(r.ref());
    case 29: case 30: { const out = []; for (let n = r.varint(); n > 0; n--) out.push(readVariant(r, by)); return out; }
    case 31: { const out = {}; for (let n = r.varint(); n > 0; n--) { const key = r.text(r.varint()); out[key] = readVariant(r, by); } return out; }
    case 35: return new Val(T.NUMBERS, Array.from({ length: r.u32() }, () => some(r, 3)));
    case 38: return new Val(T.COLORS, Array.from({ length: r.u32() }, () => { const v = some(r, 4); r.f32(); return v; }));
  }
  throw new Error(`no value for type ${type} of a remote event`);
}
function readVariant(r, by) {
  const type = r.u8();
  if (type === 7) { const e = by.enumAt(r.u16()), v = r.varint(); return e === null ? v : new Val(T.ENUM, v, e); }
  return readTyped(r, type, by);
}

function cframe(w, v) {
  const [x, y, z, a, b, c, d, e, f, g, h, i] = v, t = a + e + i;
  let q;
  if (t > 0) { const s = 2 * Math.sqrt(1 + t); q = [(h - f) / s, (c - g) / s, (d - b) / s, s / 4]; }
  else if (a > e && a > i) { const s = 2 * Math.sqrt(1 + a - e - i); q = [s / 4, (b + d) / s, (c + g) / s, (h - f) / s]; }
  else if (e > i) { const s = 2 * Math.sqrt(1 + e - a - i); q = [(b + d) / s, s / 4, (f + h) / s, (c - g) / s]; }
  else { const s = 2 * Math.sqrt(1 + i - a - e); q = [(c + g) / s, (f + h) / s, s / 4, (d - b) / s]; }
  const long = Math.hypot(...q) || 1;
  let most = 0;
  q = q.map((n) => n / long);
  for (let n = 1; n < 4; n++) if (Math.abs(q[n]) > Math.abs(q[most])) most = n;
  const k = (q[most] < 0 ? -1 : 1) * Math.SQRT2 * 16383, [m, n, o] = q.filter((_, at) => at !== most).map((s) => Math.round(s * k) & 0x7fff);
  w.f32(x, y, z).u8(0).u16(m).u32(most * 2 ** 30 + n * 32768 + o);
}
/** by: { known(instance), enumOf(our index) -> the server's } */
export function writeVariant(w, v, by, depth = 0) {
  if (depth > 30) throw new Error("tables cannot be cyclic");
  if (v === null || v === undefined) return w.u8(0);
  if (typeof v === "string") return w.u8(2).text(v);
  if (typeof v === "boolean") return w.u8(9, v ? 1 : 0);
  if (typeof v === "number") return w.u8(12).f64(v);
  if (v.className !== undefined) return by.known(v) ? w.u8(28, 1).u32(v.id) : w.u8(0); // the server doesn't know what only exists here
  if (v instanceof Val) {
    switch (v.t) {
      case T.VECTOR: return w.u8(22).f32(...v.v);
      case T.COLOR: return w.u8(19).f32(...v.v);
      case T.CFRAME: w.u8(27); cframe(w, v.v); return w;
      case T.ENUM: { const e = by.enumOf(v.e); return e < 0 ? w.u8(12).f64(v.v) : w.u8(7).u16(e).varint(v.v); }
      case T.VECTOR2: return w.u8(21).f32(...v.v);
      case T.BRICK: return w.u8(18).u16(v.v);
      case T.UDIM: return w.u8(13).f32(v.v[0]).u32(v.v[1]);
      case T.UDIM2: w.u8(14); for (const [s, o] of v.v) w.f32(s).u32(Math.round(o)); return w;
    }
    return w.u8(0);
  }
  if (Array.isArray(v)) { w.u8(30).varint(v.length); for (const e of v) writeVariant(w, e, by, depth + 1); return w; }
  const entries = Object.entries(v);
  w.u8(31).varint(entries.length);
  for (const [k, e] of entries) { w.text(k); writeVariant(w, e, by, depth + 1); }
  return w;
}
/** An event for the server (item 0x19): the parameters by the types its schema gives. */
export function eventPacket(id, event, values, by) {
  const w = new Writer(256).u8(0xf1, 0x19, 1).u32(id).u16(event.id);
  event.types.forEach((type, i) => {
    const v = values[i];
    if (type === 29) { w.varint(v.length); for (const e of v) writeVariant(w, e, by); }
    else if (type === 2) w.text(String(v ?? ""));
    else if (type === 9) w.u8(v ? 1 : 0);
    else if (type === 7) w.varint(Number(v) || 0);
    else if (type === 10 || type === 44) w.zigzag(Number(v) || 0);
    else if (type === 11) w.f32(Number(v) || 0);
    else if (type === 12) w.f64(Number(v) || 0);
    else if (type === 28) { if (v && by.known(v)) w.u8(1).u32(v.id); else w.u8(0); }
    else throw new Error(`can't send a parameter of type ${type}`);
  });
  return w.u8(0).done();
}

// ---- attributes ----------------------------------------------------------------------
const SIDES = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
export function readAttribute(r, api) {
  const text = () => r.text(r.u32()), type = r.u8();
  switch (type) {
    case 0x01: return null;
    case 0x02: return text();
    case 0x03: return r.u8() !== 0;
    case 0x05: return r.f32();
    case 0x06: return r.f64();
    case 0x09: return new Val(T.UDIM, [r.f32(), r.i32()]);
    case 0x0a: return new Val(T.UDIM2, [[r.f32(), r.i32()], [r.f32(), r.i32()]]);
    case 0x0e: return new Val(T.BRICK, r.u32());
    case 0x0f: return new Val(T.COLOR, some(r, 3));
    case 0x10: return new Val(T.VECTOR2, some(r, 2));
    case 0x11: return new Val(T.VECTOR, some(r, 3));
    case 0x14: {
      const at = some(r, 3), id = r.u8();
      if (!id) return new Val(T.CFRAME, [...at, ...some(r, 9)]);
      const a = SIDES[Math.floor((id - 1) / 6)], b = SIDES[(id - 1) % 6], c = [a[1] * b[2] - b[1] * a[2], a[2] * b[0] - b[2] * a[0], a[0] * b[1] - b[0] * a[1]];
      return new Val(T.CFRAME, [...at, ...[0, 1, 2].flatMap((n) => [a[n], b[n], c[n]])]);
    }
    case 0x15: { const name = text(), v = r.u32(); return api.enums.has(name) ? api.enum(name, v) : v; }
    case 0x17: return new Val(T.NUMBERS, Array.from({ length: r.u32() }, () => { const [e, t, v] = some(r, 3); return [t, v, e]; }));
    case 0x19: return new Val(T.COLORS, Array.from({ length: r.u32() }, () => { r.f32(); return some(r, 4); }));
    case 0x1b: return new Val(T.RANGE, some(r, 2));
    case 0x1c: return new Val(T.RECT, some(r, 4));
    case 0x21: { const weight = r.u16(), style = r.u8(), family = text(); text(); return new Val(T.FONT, { family, weight, style }); }
  }
  throw new Error(`attribute type ${type}`);
}
/** All of an instance's attributes: name -> value. */
export function readAttributes(bytes, api) {
  const out = new Map(), r = new Reader(bytes);
  try { for (let n = r.u32(); n > 0; n--) { const name = r.text(r.u32()); out.set(name, readAttribute(r, api)); } } catch {}
  return out;
}
