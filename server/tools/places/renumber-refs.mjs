// Renumbers every instance of a binary place file 0, 1, 2 ... in order (referents in the INST and PRNT chunks, Ref properties and Content
// properties that point at an instance), changing nothing else. Roblox Studio refuses a file whose referents are not below the instance
// count in its header ("Invalid id N/M while deserializing instances"): taking instances out (strip-instances) leaves gaps, and an instance
// added after that (add-instances, add-scripts) gets a number past the count.
//
//   node tools/places/renumber-refs.mjs <in.rbxl> <out.rbxl>
import { readFileSync, writeFileSync } from "node:fs";
import { readChunks, readString, readReferents, writeReferents, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";
import { decode, encode } from "./rbxl-values.mjs";

const [input, output] = process.argv.slice(2);
if (!input || !output) { console.log("usage: node renumber-refs.mjs <in.rbxl> <out.rbxl>"); process.exit(2); }
const { header, chunks, tail } = readChunks(readFileSync(input));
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

const counts = new Map(); // class id -> instance count
const all = [];
for (const c of chunks.filter((c) => c.name === "INST")) {
  const id = c.data.readUInt32LE(0);
  const [, at] = readString(c.data, 4);
  const count = c.data.readUInt32LE(at + 1);
  counts.set(id, count);
  for (const r of readReferents(c.data, at + 5, count)) all.push(r);
}
const sorted = [...all].sort((a, b) => a - b);
const map = new Map(sorted.map((r, i) => [r, i]));
if (map.size !== all.length) throw new Error("a referent is used twice");
const to = (r) => (r === -1 ? -1 : map.has(r) ? map.get(r) : -1);
let changed = 0;
const out = [header];
for (const c of chunks) {
  if (c.name === "INST") {
    const [, at] = readString(c.data, 4);
    const count = c.data.readUInt32LE(at + 1);
    const refs = readReferents(c.data, at + 5, count).map(to);
    const extra = c.data.subarray(at + 5 + count * 4);
    out.push(stored("INST", Buffer.concat([c.data.subarray(0, at + 5), writeReferents(refs), extra])));
    changed++;
  } else if (c.name === "PRNT") {
    const n = c.data.readUInt32LE(1);
    const kids = readReferents(c.data, 5, n).map(to), parents = readReferents(c.data, 5 + n * 4, n).map(to);
    out.push(stored("PRNT", Buffer.concat([Buffer.of(0), u32(n), writeReferents(kids), writeReferents(parents)])));
    changed++;
  } else if (c.name === "PROP" && (c.data[readString(c.data, 4)[1]] === 0x13 || c.data[readString(c.data, 4)[1]] === 0x22)) {
    const id = c.data.readUInt32LE(0);
    const [, after] = readString(c.data, 4);
    const type = c.data[after];
    const cells = decode(type, c.data, after + 1, counts.get(id));
    const next = type === 0x13 ? cells.map(to) : cells.map((x) => (x && x.s === 1 ? { ...x, obj: to(x.obj) } : x));
    out.push(stored("PROP", Buffer.concat([c.data.subarray(0, after + 1), encode(type, next)])));
    changed++;
  } else out.push(c.raw);
}
out.push(tail);
const h = Buffer.from(header);
if (h.readInt32LE(20) !== all.length) { console.log(`header said ${h.readInt32LE(20)} instances, the file has ${all.length}: fixed`); out[0] = h; h.writeInt32LE(all.length, 20); }
writeFileSync(output, Buffer.concat(out));
console.log(`${all.length} instances renumbered 0..${all.length - 1} (the highest was ${sorted[sorted.length - 1]}); ${changed} chunks rewritten`);
