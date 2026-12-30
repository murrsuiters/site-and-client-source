// Removes MaterialVariant instances by name from a binary place file and
// changes nothing else: every other chunk is copied byte for byte. Rewrites
// MaterialVariant's INST and PROP chunks, the PRNT chunk and the header's
// instance count (rewritten chunks LZ4-compressed, as the original's; checked by decoding).
//   node tools/places/strip-materials.mjs <in.rbxl> <out.rbxl> <names.json>
// (names: tools/places/unused-materials.mjs). Used 2026-12-03 on GOATED(ECH)
// V1.2: 184 of 196 removed, every other class identical, assets 1,254 -> 674 MB.
import { readFileSync, writeFileSync } from "node:fs";
import { readChunks, readString, deinterleave, interleave, readReferents, writeReferents, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";

const [input, output, namesFile] = process.argv.slice(2);
const remove = new Set(JSON.parse(readFileSync(namesFile, "utf8")));
const file = readFileSync(input);
const { header, chunks, tail } = readChunks(file);
const str = (s) => { const b = Buffer.from(s, "latin1"); const n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]); };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const stored = (name, data) => {
  const packed = lz4Compress(data);
  if (!lz4Block(packed, data.length).equals(data)) throw new Error(`${name}: LZ4 round trip failed`);
  const head = Buffer.alloc(16);
  head.write(name, 0, "latin1");
  head.writeUInt32LE(packed.length, 4);
  head.writeUInt32LE(data.length, 8);
  return Buffer.concat([head, packed]);
};

// The class and which of its instances go.
const instChunk = chunks.find((c) => c.name === "INST" && readString(c.data, 4)[0] === "MaterialVariant");
const classId = instChunk.data.readUInt32LE(0);
const [, afterName] = readString(instChunk.data, 4);
const format = instChunk.data[afterName];
const count = instChunk.data.readUInt32LE(afterName + 1);
if (format !== 0 || instChunk.data.length !== afterName + 5 + count * 4) throw new Error("unexpected INST layout");
const refs = readReferents(instChunk.data, afterName + 5, count);
const nameChunk = chunks.find((c) => c.name === "PROP" && c.data.readUInt32LE(0) === classId && readString(c.data, 4)[0] === "Name");
let at = readString(nameChunk.data, 4)[1] + 1;
const names = [];
for (let i = 0; i < count; i++) { const [s, next] = readString(nameChunk.data, at); names.push(s); at = next; }
const keep = names.map((n) => !remove.has(n));
const gone = new Set(refs.filter((_, i) => !keep[i]));
const kept = (list) => list.filter((_, i) => keep[i]);
const left = keep.filter(Boolean).length;

// A property's values without the removed instances, by value type.
function filterValues(type, data, at, prop) {
  const fixed = { 0x03: 4, 0x04: 4, 0x0b: 4, 0x12: 4, 0x1b: 8, 0x1c: 4, 0x1f: 16, 0x21: 8 };
  if (fixed[type]) {
    if (data.length - at !== count * fixed[type]) throw new Error(`${prop}: size`);
    return interleave(kept(deinterleave(data, at, count, fixed[type])), fixed[type]);
  }
  if (type === 0x0c || type === 0x0e || type === 0x0d) { // Color3, Vector3, Vector2: arrays of interleaved floats
    const arrays = type === 0x0d ? 2 : 3;
    if (data.length - at !== count * 4 * arrays) throw new Error(`${prop}: size`);
    const out = [];
    for (let k = 0; k < arrays; k++) out.push(interleave(kept(deinterleave(data, at + k * count * 4, count, 4)), 4));
    return Buffer.concat(out);
  }
  if (type === 0x02 || type === 0x09 || type === 0x0a) { // one byte each
    if (data.length - at !== count) throw new Error(`${prop}: size`);
    return Buffer.from(kept([...data.subarray(at)]));
  }
  if (type === 0x01) { // strings, one after another
    const values = [];
    for (let i = 0; i < count; i++) { const n = data.readUInt32LE(at); values.push(data.subarray(at, at + 4 + n)); at += 4 + n; }
    if (at !== data.length) throw new Error(`${prop}: size`);
    return Buffer.concat(kept(values));
  }
  if (type === 0x19) { // PhysicalProperties: a flag byte, then floats when custom
    const values = [];
    for (let i = 0; i < count; i++) {
      const flag = data[at];
      // 00 default, 01 + 5 floats; newer files: 02 default, 03 + 6 floats (acoustic absorption added).
      const size = flag & 1 ? (flag & 2 ? 25 : 21) : 1;
      values.push(data.subarray(at, at + size)); at += size;
    }
    if (at !== data.length) throw new Error(`${prop}: PhysicalProperties layout not as expected`);
    return Buffer.concat(kept(values));
  }
  if (type === 0x22) { // Content: source types (interleaved i32), then uri, object and external lists
    const sources = deinterleave(data, at, count, 4);
    const rest = data.subarray(at + count * 4);
    if (sources.some((s) => s.readUInt32BE(0) !== 0) || !rest.equals(Buffer.alloc(rest.length))) throw new Error(`${prop}: Content with values; not handled`);
    return Buffer.concat([interleave(kept(sources), 4), rest]);
  }
  throw new Error(`${prop}: value type 0x${type.toString(16)} not handled`);
}

const out = [];
const h = Buffer.from(header);
h.writeInt32LE(header.readInt32LE(20) - gone.size, 20);
out.push(h);
let rewritten = 0;
for (const c of chunks) {
  if (c === instChunk) {
    out.push(stored("INST", Buffer.concat([u32(classId), str("MaterialVariant"), Buffer.of(0), u32(left), writeReferents(kept(refs))])));
    rewritten++;
  } else if (c.name === "PROP" && c.data.readUInt32LE(0) === classId) {
    const [prop, after] = readString(c.data, 4);
    const type = c.data[after];
    out.push(stored("PROP", Buffer.concat([c.data.subarray(0, after + 1), filterValues(type, c.data, after + 1, prop)])));
    rewritten++;
  } else if (c.name === "PRNT") {
    if (c.data[0] !== 0) throw new Error("PRNT version");
    const n = c.data.readUInt32LE(1);
    const kids = readReferents(c.data, 5, n), parents = readReferents(c.data, 5 + n * 4, n);
    if (parents.some((p) => gone.has(p))) throw new Error("a removed MaterialVariant has children");
    const k2 = [], p2 = [];
    kids.forEach((k, i) => { if (!gone.has(k)) { k2.push(k); p2.push(parents[i]); } });
    out.push(stored("PRNT", Buffer.concat([Buffer.of(0), u32(k2.length), writeReferents(k2), writeReferents(p2)])));
    rewritten++;
  } else out.push(c.raw);
}
out.push(tail);
writeFileSync(output, Buffer.concat(out));
console.log(`removed ${gone.size} of ${count} MaterialVariants (kept ${left}); rewrote ${rewritten} chunks, copied ${chunks.length - rewritten} unchanged`);
