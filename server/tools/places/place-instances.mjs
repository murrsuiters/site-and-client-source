// Moves and sets up instances already in a binary place file (no scripts needed to put things where they belong).
//
//   node tools/places/place-instances.mjs <in.rbxl> <out.rbxl> <spec.json>
//   node tools/places/place-instances.mjs <in.rbxl> --list <path>       (children of <path>: class, name, position)
//
// spec.json: a list of steps, each naming one instance by its path (Names joined with dots, must be unique):
//   { "path": "ReplicatedStorage.Maps.Beach.UnoTable1", "move": [dx, dy, dz] }
//       adds the offset to every CFrame (and OptionalCFrame, e.g. a Model's pivot) of the instance and everything under it
//   { "path": "...MinutesBoard", "at": [x, y, z], "turnY": 180, "size": [8, 12, 0.4], "color": [20, 20, 28], "material": 272, "shape": 1 }
//       one part: its CFrame becomes the position turned turnY degrees about the world Y axis (0 = front faces -Z), and the
//       other fields (each optional) set its size, Color3uint8, Material and shape (Part shape: 1 block) enum numbers
// Only the PROP chunks it changes are rewritten; everything else is copied byte for byte.
import { readFileSync, writeFileSync } from "node:fs";
import { readChunks, readString, readReferents, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";
import { decode, encode } from "./rbxl-values.mjs";

const [inFile, outFile, specFile] = process.argv.slice(2);
if (!inFile || !outFile || !specFile) { console.log("usage: node place-instances.mjs <in.rbxl> <out.rbxl> <spec.json> | <in.rbxl> --list <path>"); process.exit(2); }

const stored = (name, data) => {
  const packed = lz4Compress(data);
  if (!lz4Block(packed, data.length).equals(data)) throw new Error(`${name}: LZ4 round trip failed`);
  const head = Buffer.alloc(16);
  head.write(name, 0, "latin1");
  head.writeUInt32LE(packed.length, 4);
  head.writeUInt32LE(data.length, 8);
  return Buffer.concat([head, packed]);
};
// the format's floats: big-endian, with the sign bit moved to the lowest bit
const rf = (b) => { const u = b.readUInt32BE(0); const x = Buffer.alloc(4); x.writeUInt32BE(((u >>> 1) | (u << 31)) >>> 0); return x.readFloatBE(0); };
const wf = (f) => { const x = Buffer.alloc(4); x.writeFloatBE(f); const u = x.readUInt32BE(0); const b = Buffer.alloc(4); b.writeUInt32BE(((u << 1) | (u >>> 31)) >>> 0); return b; };

const raw = readFileSync(inFile);
const { chunks, tail } = readChunks(raw);
const classes = new Map();
for (const c of chunks.filter((c) => c.name === "INST")) {
  const id = c.data.readUInt32LE(0);
  const [name, at] = readString(c.data, 4);
  const count = c.data.readUInt32LE(at + 1);
  classes.set(id, { id, name, count, refs: readReferents(c.data, at + 5, count), props: new Map() });
}
for (const c of chunks.filter((c) => c.name === "PROP")) {
  const id = c.data.readUInt32LE(0);
  const [prop, after] = readString(c.data, 4);
  classes.get(id).props.set(prop, { type: c.data[after], at: after + 1, chunk: c });
}
const where = new Map(); // ref -> { cls, index }
for (const cls of classes.values()) cls.refs.forEach((r, i) => where.set(r, { cls, index: i }));
const cache = new Map(); // chunk -> decoded cells (changed ones get rewritten)
const cellsOf = (cls, prop) => {
  const p = cls.props.get(prop);
  if (!p) return null;
  if (!cache.has(p.chunk)) cache.set(p.chunk, { type: p.type, at: p.at, cells: decode(p.type, p.chunk.data, p.at, cls.count), dirty: false });
  return cache.get(p.chunk);
};
const nameOf = new Map();
for (const cls of classes.values()) { const n = cellsOf(cls, "Name"); cls.refs.forEach((r, i) => nameOf.set(r, n.cells[i].subarray(4).toString("latin1"))); }
const prnt = chunks.find((c) => c.name === "PRNT");
const links = prnt.data.readUInt32LE(1);
const kids = readReferents(prnt.data, 5, links), parents = readReferents(prnt.data, 5 + links * 4, links);
const parentOf = new Map(kids.map((k, i) => [k, parents[i]]));
const childrenOf = new Map();
kids.forEach((k, i) => { if (!childrenOf.has(parents[i])) childrenOf.set(parents[i], []); childrenOf.get(parents[i]).push(k); });
const pathCache = new Map();
const pathOf = (ref) => {
  if (ref === -1 || ref === undefined) return "";
  if (!pathCache.has(ref)) { const up = pathOf(parentOf.get(ref)); pathCache.set(ref, (up ? up + "." : "") + nameOf.get(ref)); }
  return pathCache.get(ref);
};
const find = (path) => { const hit = [...nameOf.keys()].filter((r) => pathOf(r) === path); if (hit.length !== 1) throw new Error(`${path}: ${hit.length} instances`); return hit[0]; };
const posOf = (ref) => {
  const { cls, index } = where.get(ref);
  for (const prop of ["CFrame", "WorldPivotData"]) { const v = cellsOf(cls, prop); if (v && v.cells[index].xyz) return v.cells[index].xyz.map(rf).map((n) => n.toFixed(2)).join(","); }
  return "";
};

if (outFile === "--list") {
  for (const k of childrenOf.get(find(specFile)) || []) console.log(`${where.get(k).cls.name}\t${nameOf.get(k)}\t${posOf(k)}\t${(childrenOf.get(k) || []).length} children`);
  process.exit(0);
}

const spec = JSON.parse(readFileSync(specFile, "utf8"));
const subtree = (ref) => { const out = [ref]; for (const k of childrenOf.get(ref) || []) out.push(...subtree(k)); return out; };
for (const step of spec) {
  const ref = find(step.path);
  if (step.move) {
    let moved = 0;
    for (const r of subtree(ref)) {
      const { cls, index } = where.get(r);
      for (const [prop, p] of cls.props) {
        if (p.type !== 0x10 && p.type !== 0x1e) continue;
        const v = cellsOf(cls, prop);
        const c = v.cells[index];
        if (p.type === 0x1e && !c.flag) continue; // no value
        c.xyz = c.xyz.map((b, k) => wf(rf(b) + step.move[k]));
        v.dirty = true; moved++;
      }
    }
    console.log(`${step.path}: moved ${moved} CFrames by ${step.move.join(", ")}`);
  }
  if (step.at) {
    const { cls, index } = where.get(ref);
    const v = cellsOf(cls, "CFrame");
    if (!v) throw new Error(`${step.path}: no CFrame`);
    const t = ((step.turnY || 0) * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
    const m = [cs, 0, sn, 0, 1, 0, -sn, 0, cs]; // rows of the rotation matrix (Y axis turn)
    const rot = Buffer.alloc(37); rot[0] = 0; m.forEach((n, i) => rot.writeFloatLE(Math.abs(n) < 1e-7 ? 0 : n, 1 + i * 4));
    v.cells[index] = { ...v.cells[index], rot, xyz: step.at.map(wf) };
    v.dirty = true;
    if (step.size) { const s = cellsOf(cls, "size"); s.cells[index] = step.size.map(wf); s.dirty = true; }
    if (step.color) { const s = cellsOf(cls, "Color3uint8"); s.cells[index] = step.color; s.dirty = true; }
    if (step.shape !== undefined) { const s = cellsOf(cls, "shape"); const b = Buffer.alloc(4); b.writeUInt32BE(step.shape); s.cells[index] = b; s.dirty = true; }
    if (step.material !== undefined) { const s = cellsOf(cls, "Material"); const b = Buffer.alloc(4); b.writeUInt32BE(step.material); s.cells[index] = b; s.dirty = true; }
    console.log(`${step.path}: set at ${step.at.join(", ")} turned ${step.turnY || 0}`);
  }
}

const out = [raw.subarray(0, 32)];
for (const c of chunks) {
  const v = cache.get(c);
  if (v && v.dirty) out.push(stored("PROP", Buffer.concat([c.data.subarray(0, v.at), encode(v.type, v.cells)])));
  else out.push(c.raw);
}
out.push(tail);
writeFileSync(outFile, Buffer.concat(out));
console.log(`wrote ${outFile}`);
