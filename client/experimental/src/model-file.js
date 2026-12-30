// Reads Roblox's model files (.rbxm, and .rbxmx in XML), as far as
// animations need: classes, names, parents and the plain property types.
import { unzip } from "./wire.js";

const decoder = new TextDecoder();
function lz4(src, size) {
  const out = new Uint8Array(size);
  let i = 0, o = 0;
  while (i < src.length) {
    const token = src[i++];
    let n = token >> 4;
    if (n === 15) { let b; do { b = src[i++]; n += b; } while (b === 255); }
    out.set(src.subarray(i, i + n), o); i += n; o += n;
    if (i >= src.length) break;
    const back = src[i] | (src[i + 1] << 8); i += 2;
    n = (token & 15) + 4;
    if ((token & 15) === 15) { let b; do { b = src[i++]; n += b; } while (b === 255); }
    for (let from = o - back; n > 0; n--) out[o++] = out[from++];
  }
  return out;
}
const ROT = { 2: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
/** The rotation behind a CFrame's one-byte id: the right and up sides it is made of. */
function rotation(id) {
  if (ROT[id]) return ROT[id];
  const S = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]], a = S[Math.floor((id - 1) / 6)] ?? S[0], b = S[(id - 1) % 6] ?? S[1];
  const c = [a[1] * b[2] - b[1] * a[2], a[2] * b[0] - b[2] * a[0], a[0] * b[1] - b[0] * a[1]];
  return (ROT[id] = [0, 1, 2].flatMap((n) => [a[n], b[n], c[n]]));
}
/** [{ className, parent, children, p }], the ones at the top. */
export function readModel(bytes) {
  if (decoder.decode(bytes.subarray(0, 8)) !== "<roblox!") return readXml(decoder.decode(bytes));
  const all = new Map(), types = new Map(), roots = [];
  let v = new DataView(bytes.buffer, bytes.byteOffset), at = 32;
  while (at + 16 <= bytes.length) {
    const name = decoder.decode(bytes.subarray(at, at + 4)), packed = v.getUint32(at + 4, true), size = v.getUint32(at + 8, true), body = bytes.subarray(at + 16, at + 16 + (packed || size));
    at += 16 + (packed || size);
    if (name === "END\0") break;
    const data = !packed ? body : body[0] === 0x28 && body[1] === 0xb5 && body[2] === 0x2f && body[3] === 0xfd ? unzip(body, size) : lz4(body, size);
    const d = new DataView(data.buffer, data.byteOffset);
    let o = 0;
    const u32 = () => { o += 4; return d.getUint32(o - 4, true); }, text = () => { const n = u32(); o += n; return decoder.decode(data.subarray(o - n, o)); };
    const words = (n) => { const a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = ((data[o + i] << 24) | (data[o + n + i] << 16) | (data[o + 2 * n + i] << 8) | data[o + 3 * n + i]) >>> 0; o += n * 4; return a; };
    const ints = (n) => Int32Array.from(words(n), (x) => (x >>> 1) ^ -(x & 1)), floats = (n) => Float32Array.from(words(n), (x) => { TMP.setUint32(0, ((x >>> 1) | (x << 31)) >>> 0); return TMP.getFloat32(0); });
    const refs = (n) => { const a = ints(n); for (let i = 1; i < n; i++) a[i] += a[i - 1]; return a; };
    if (name === "INST") {
      const type = u32(), className = text(); o++;
      const list = [...refs(u32())].map((id) => { const i = { className, parent: null, children: [], p: {} }; all.set(id, i); return i; });
      types.set(type, list);
    } else if (name === "PROP") {
      const list = types.get(u32()) ?? [], key = text(), type = data[o++], n = list.length;
      let values = null;
      if (type === 1) values = list.map(() => text());
      else if (type === 2) values = list.map(() => data[o++] !== 0);
      else if (type === 3) values = [...ints(n)];
      else if (type === 4) values = [...floats(n)];
      else if (type === 5) values = list.map(() => { o += 8; return d.getFloat64(o - 8, true); });
      else if (type === 14) { const [x, y, z] = [floats(n), floats(n), floats(n)]; values = list.map((_, i) => [x[i], y[i], z[i]]); }
      else if (type === 16) { const r = list.map(() => { const id = data[o++]; if (id) return rotation(id); const m = []; for (let k = 0; k < 9; k++) { m.push(d.getFloat32(o, true)); o += 4; } return m; }), [x, y, z] = [floats(n), floats(n), floats(n)]; values = list.map((_, i) => [x[i], y[i], z[i], ...r[i]]); }
      else if (type === 18) values = [...words(n)];
      if (values) list.forEach((i, k) => { i.p[key] = values[k]; });
    } else if (name === "PRNT") {
      o++;
      const n = u32(), child = refs(n), parent = refs(n);
      for (let k = 0; k < n; k++) { const i = all.get(child[k]), up = all.get(parent[k]); if (up) { i.parent = up; up.children.push(i); } else roots.push(i); }
    }
  }
  return roots;
}
const TMP = new DataView(new ArrayBuffer(4));
function readXml(text) {
  const doc = new DOMParser().parseFromString(text, "text/xml");
  const read = (e, parent) => {
    const i = { className: e.getAttribute("class"), parent, children: [], p: {} };
    for (const c of e.children) {
      if (c.tagName === "Item") i.children.push(read(c, i));
      else if (c.tagName === "Properties") for (const q of c.children) {
        const name = q.getAttribute("name"), s = q.textContent.trim();
        i.p[name] = q.tagName === "bool" ? s === "true" : q.tagName === "string" ? q.textContent : /CoordinateFrame/.test(q.tagName) ? ["X", "Y", "Z", "R00", "R01", "R02", "R10", "R11", "R12", "R20", "R21", "R22"].map((n) => Number(q.querySelector(n)?.textContent ?? 0)) : /^(float|double|int|token)/.test(q.tagName) ? Number(s) : s;
      }
    }
    return i;
  };
  return [...doc.documentElement.children].filter((c) => c.tagName === "Item").map((c) => read(c, null));
}
