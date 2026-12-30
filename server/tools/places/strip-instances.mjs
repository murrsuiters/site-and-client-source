// Removes instances (with everything under them) from a binary place file
// and changes nothing else: chunks of untouched classes are copied byte for
// byte. Rewrites the INST and PROP chunks of classes that lose instances,
// the parent table, references to removed instances (set to nil) and the
// header's instance count. Stops without writing if it meets a value layout
// it does not know.
//
//   node tools/places/strip-instances.mjs <in.rbxl> <out.rbxl> <rules.json>
//
// rules.json: [{ "why": "...", "class": "Script", "source": "regex", "name": "regex" }]
// A rule matches an instance of that class (Script also matches LocalScript
// and ModuleScript when "class" is "*Script"; "*" matches any class) whose
// Source / Name match. Two more keys narrow a rule to one place in the tree:
//   "names": ["exact", "names"]   the instance's Name is one of these
//   "keepIndexes": [3, 121]       with "under": only the children of the parent that sit at these places (0-based, in the file's
//                                  order among the parent's children) stay; every other child that matches the rule goes
//   "under": "regex"              the full path of its parent (Names joined
//                                  with dots, e.g. "ServerStorage.Morphs.4")
//                                  matches this
//
// Used 2026-12-04 to take three infected free-model scripts out of
// GOATED(ECH) V1.2 (tools/places/goatedech-viruses.json).
import { readFileSync, writeFileSync } from "node:fs";
import { readChunks, readString, deinterleave, interleave, readReferents, writeReferents, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";

const [input, output, rulesFile] = process.argv.slice(2);
if (!input || !output || !rulesFile) { console.log("usage: node strip-instances.mjs <in.rbxl> <out.rbxl> <rules.json>"); process.exit(2); }
const rules = JSON.parse(readFileSync(rulesFile, "utf8"));
const { header, chunks, tail } = readChunks(readFileSync(input));
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const str = (s) => Buffer.concat([u32(Buffer.byteLength(s, "latin1")), Buffer.from(s, "latin1")]);
const stored = (name, data) => {
  const packed = lz4Compress(data);
  if (!lz4Block(packed, data.length).equals(data)) throw new Error(`${name}: LZ4 round trip failed`);
  const head = Buffer.alloc(16);
  head.write(name, 0, "latin1");
  head.writeUInt32LE(packed.length, 4);
  head.writeUInt32LE(data.length, 8);
  return Buffer.concat([head, packed]);
};

// Classes: id -> { name, count, refs, at (INST chunk) }.
const classes = new Map();
for (const c of chunks.filter((c) => c.name === "INST")) {
  const id = c.data.readUInt32LE(0);
  const [name, at] = readString(c.data, 4);
  const format = c.data[at], count = c.data.readUInt32LE(at + 1);
  const refs = readReferents(c.data, at + 5, count);
  classes.set(id, { name, count, refs, chunk: c, format, extra: c.data.subarray(at + 5 + count * 4) });
}
const strings = (c) => { // a string PROP chunk's values
  const [, after] = readString(c.data, 4);
  let at = after + 1;
  const out = [];
  const count = classes.get(c.data.readUInt32LE(0)).count;
  for (let i = 0; i < count; i++) { const [s, next] = readString(c.data, at); out.push(s); at = next; }
  return out;
};
const propChunk = (classId, prop) => chunks.find((c) => c.name === "PROP" && c.data.readUInt32LE(0) === classId && readString(c.data, 4)[0] === prop);

// Parent table.
const prnt = chunks.find((c) => c.name === "PRNT");
if (prnt.data[0] !== 0) throw new Error("PRNT version");
const links = prnt.data.readUInt32LE(1);
const kids = readReferents(prnt.data, 5, links), parents = readReferents(prnt.data, 5 + links * 4, links);
const childrenOf = new Map();
kids.forEach((k, i) => { const p = parents[i]; if (!childrenOf.has(p)) childrenOf.set(p, []); childrenOf.get(p).push(k); });

// Names and parents, for the rules that look at where an instance sits.
const nameOf = new Map();
for (const [id, cls] of classes) { const names = strings(propChunk(id, "Name")); cls.refs.forEach((ref, i) => nameOf.set(ref, names[i])); }
const parentOf = new Map();
kids.forEach((k, i) => parentOf.set(k, parents[i]));
const pathCache = new Map();
const pathOf = (ref) => {
  if (ref === -1 || ref === undefined) return "";
  if (!pathCache.has(ref)) { const up = pathOf(parentOf.get(ref)); pathCache.set(ref, up ? `${up}.${nameOf.get(ref)}` : nameOf.get(ref)); }
  return pathCache.get(ref);
};

// What the rules pick, then everything under it.
const picked = new Set();
const report = [];
for (const rule of rules) {
  const classTest = rule.class === "*" ? () => true : rule.class === "*Script" ? (n) => /^(Script|LocalScript|ModuleScript)$/.test(n) : (n) => n === rule.class;
  const exact = rule.names ? new Set(rule.names) : null;
  let hits = 0;
  for (const [id, cls] of classes) {
    if (!classTest(cls.name)) continue;
    const names = strings(propChunk(id, "Name"));
    const sources = rule.source ? strings(propChunk(id, "Source")) : null;
    cls.refs.forEach((ref, i) => {
      if (rule.name && !new RegExp(rule.name).test(names[i])) return;
      if (exact && !exact.has(names[i])) return;
      if (rule.under && !new RegExp(rule.under).test(pathOf(parentOf.get(ref)))) return;
      if (rule.keepIndexes && rule.keepIndexes.includes((childrenOf.get(parentOf.get(ref)) ?? []).indexOf(ref))) return;
      if (rule.source && !new RegExp(rule.source).test(sources[i])) return;
      picked.add(ref); hits++;
    });
  }
  report.push(`${hits} x ${rule.why}`);
}
const gone = new Set();
const stack = [...picked];
while (stack.length) { const r = stack.pop(); if (gone.has(r)) continue; gone.add(r); stack.push(...(childrenOf.get(r) ?? [])); }

// A property's values without the removed instances, by value type.
function filterValues(type, data, at, keep, count, prop) {
  const kept = (list) => list.filter((_, i) => keep[i]);
  const fixed = { 0x03: 4, 0x04: 4, 0x0b: 4, 0x12: 4, 0x1b: 8, 0x1c: 4, 0x1f: 16, 0x21: 8 };
  const check = (end) => { if (end !== data.length) throw new Error(`${prop}: ${data.length - end} bytes left over`); };
  if (fixed[type]) { check(at + count * fixed[type]); return interleave(kept(deinterleave(data, at, count, fixed[type])), fixed[type]); }
  if (type === 0x05) { check(at + count * 8); const v = []; for (let i = 0; i < count; i++) v.push(data.subarray(at + i * 8, at + i * 8 + 8)); return Buffer.concat(kept(v)); }
  if (type === 0x0c || type === 0x0e || type === 0x0d || type === 0x06 || type === 0x07 || type === 0x18 || type === 0x08) {
    // Several interleaved arrays of 4-byte numbers: Color3 3, Vector3 3, Vector2 2, UDim 2, UDim2 4, Rect 4, Ray 6.
    const arrays = { 0x0c: 3, 0x0e: 3, 0x0d: 2, 0x06: 2, 0x07: 4, 0x18: 4, 0x08: 6 }[type];
    if (type === 0x08) { check(at + count * 24); const v = []; for (let i = 0; i < count; i++) v.push(data.subarray(at + i * 24, at + i * 24 + 24)); return Buffer.concat(kept(v)); }
    check(at + count * 4 * arrays);
    const out = [];
    for (let k = 0; k < arrays; k++) out.push(interleave(kept(deinterleave(data, at + k * count * 4, count, 4)), 4));
    return Buffer.concat(out);
  }
  if (type === 0x1a) { // Color3uint8: three byte arrays
    check(at + count * 3);
    return Buffer.concat([0, 1, 2].map((k) => Buffer.from(kept([...data.subarray(at + k * count, at + (k + 1) * count)]))));
  }
  if (type === 0x14) { // Vector3int16: 6 bytes each, plain
    check(at + count * 6); const v = []; for (let i = 0; i < count; i++) v.push(data.subarray(at + i * 6, at + i * 6 + 6)); return Buffer.concat(kept(v));
  }
  if (type === 0x02 || type === 0x09 || type === 0x0a) { check(at + count); return Buffer.from(kept([...data.subarray(at)])); }
  if (type === 0x01 || type === 0x1d) { // strings (and bytecode / ProtectedString), one after another
    const values = [];
    for (let i = 0; i < count; i++) { const n = data.readUInt32LE(at); values.push(data.subarray(at, at + 4 + n)); at += 4 + n; }
    check(at);
    return Buffer.concat(kept(values));
  }
  if (type === 0x19) { // PhysicalProperties: 00 / 01 + 5 floats; newer files 02 / 03 + 6 floats
    const values = [];
    for (let i = 0; i < count; i++) { const f = data[at]; const size = f & 1 ? (f & 2 ? 25 : 21) : 1; values.push(data.subarray(at, at + size)); at += size; }
    check(at);
    return Buffer.concat(kept(values));
  }
  if (type === 0x13) { // references: interleaved deltas, re-encoded after dropping
    check(at + count * 4);
    return writeReferents(kept(readReferents(data, at, count)).map((r) => (gone.has(r) ? -1 : r)));
  }
  if (type === 0x15 || type === 0x16) { // NumberSequence / ColorSequence: u32 count, then keypoints
    const per = type === 0x15 ? 12 : 20;
    const values = [];
    for (let i = 0; i < count; i++) { const n = data.readUInt32LE(at); values.push(data.subarray(at, at + 4 + n * per)); at += 4 + n * per; }
    check(at);
    return Buffer.concat(kept(values));
  }
  if (type === 0x17) { check(at + count * 8); const v = []; for (let i = 0; i < count; i++) v.push(data.subarray(at + i * 8, at + i * 8 + 8)); return Buffer.concat(kept(v)); }
  if (type === 0x22) { // Content: source types (interleaved i32), then uri strings, object references, external references
    const sources = deinterleave(data, at, count, 4).map((b) => b.readUInt32BE(0));
    let o = at + count * 4;
    const uriCount = data.readUInt32LE(o); o += 4;
    const uris = [];
    for (let i = 0; i < uriCount; i++) { const n = data.readUInt32LE(o); uris.push(data.subarray(o, o + 4 + n)); o += 4 + n; }
    const objCount = data.readUInt32LE(o); o += 4;
    const objs = readReferents(data, o, objCount); o += objCount * 4;
    const extCount = data.readUInt32LE(o); o += 4;
    const exts = readReferents(data, o, extCount); o += extCount * 4;
    check(o);
    if (sources.some((s) => s > 2)) throw new Error(`${prop}: Content source type not known`);
    const keptSources = [], keptUris = [], keptObjs = [];
    let ui = 0, oi = 0;
    sources.forEach((s, i) => {
      const value = s === 1 ? uris[ui++] : s === 2 ? objs[oi++] : null;
      if (!keep[i]) return;
      keptSources.push(s);
      if (s === 1) keptUris.push(value);
      if (s === 2) keptObjs.push(gone.has(value) ? -1 : value);
    });
    if (extCount) throw new Error(`${prop}: Content with external references not handled`);
    return Buffer.concat([interleave(keptSources.map((s) => { const b = Buffer.alloc(4); b.writeUInt32BE(s); return b; }), 4),
      u32(keptUris.length), ...keptUris, u32(keptObjs.length), writeReferents(keptObjs), u32(0)]);
  }
  if (type === 0x20) { // Font: family string, u16 weight, u8 style, cached face id string
    const values = [];
    for (let i = 0; i < count; i++) {
      const start = at;
      at += 4 + data.readUInt32LE(at); at += 3; at += 4 + data.readUInt32LE(at);
      values.push(data.subarray(start, at));
    }
    check(at);
    return Buffer.concat(kept(values));
  }
  if (type === 0x10 || type === 0x1e) { // CFrame / OptionalCFrame
    const opt = type === 0x1e;
    let o = at;
    if (opt) { if (data[o] !== 0x10) throw new Error(`${prop}: OptionalCFrame layout`); o++; }
    const rot = [];
    for (let i = 0; i < count; i++) { const id = data[o]; const len = id === 0 ? 37 : 1; rot.push(data.subarray(o, o + len)); o += len; }
    const xyz = [0, 1, 2].map((k) => deinterleave(data, o + k * count * 4, count, 4)); o += count * 12;
    let flags = null;
    if (opt) { if (data[o] !== 0x02) throw new Error(`${prop}: OptionalCFrame flags`); flags = data.subarray(o + 1, o + 1 + count); o += 1 + count; }
    check(o);
    const parts = [...kept(rot), ...xyz.map((a) => interleave(kept(a), 4))];
    return opt ? Buffer.concat([Buffer.of(0x10), ...parts, Buffer.of(0x02), Buffer.from(kept([...flags]))]) : Buffer.concat(parts);
  }
  throw new Error(`${prop}: value type 0x${type.toString(16)} not handled`);
}

// Classes that lose instances.
const touched = new Map(); // class id -> keep[]
for (const [id, cls] of classes) {
  const keep = cls.refs.map((r) => !gone.has(r));
  if (keep.some((k) => !k)) {
    if (cls.format !== 0 || cls.extra.length) throw new Error(`${cls.name}: service class or unknown INST layout`);
    if (keep.every((k) => !k)) throw new Error(`${cls.name}: every instance would go (not handled)`);
    touched.set(id, keep);
  }
}
const out = [];
const h = Buffer.from(header);
h.writeInt32LE(header.readInt32LE(20) - gone.size, 20);
out.push(h);
let rewritten = 0;
for (const c of chunks) {
  if (c.name === "INST" && touched.has(c.data.readUInt32LE(0))) {
    const id = c.data.readUInt32LE(0), cls = classes.get(id), keep = touched.get(id);
    const refs = cls.refs.filter((_, i) => keep[i]);
    out.push(stored("INST", Buffer.concat([u32(id), str(cls.name), Buffer.of(0), u32(refs.length), writeReferents(refs)])));
    rewritten++;
  } else if (c.name === "PROP") {
    const id = c.data.readUInt32LE(0), cls = classes.get(id);
    const [prop, after] = readString(c.data, 4);
    const type = c.data[after];
    const keep = touched.get(id) ?? cls.refs.map(() => true);
    // Untouched classes are copied as they are, unless a reference points at a removed instance.
    const refsGone = type === 0x13 && readReferents(c.data, after + 1, cls.count).some((r) => gone.has(r));
    if (!touched.has(id) && !refsGone) { out.push(c.raw); continue; }
    out.push(stored("PROP", Buffer.concat([c.data.subarray(0, after + 1), filterValues(type, c.data, after + 1, keep, cls.count, `${cls.name}.${prop}`)])));
    rewritten++;
  } else if (c === prnt) {
    const k2 = [], p2 = [];
    kids.forEach((k, i) => { if (!gone.has(k)) { k2.push(k); p2.push(parents[i]); } });
    out.push(stored("PRNT", Buffer.concat([Buffer.of(0), u32(k2.length), writeReferents(k2), writeReferents(p2)])));
    rewritten++;
  } else out.push(c.raw);
}
out.push(tail);
writeFileSync(output, Buffer.concat(out));
console.log(report.join("; "));
console.log(`removed ${gone.size} instances (${picked.size} picked and what is under them) from ${touched.size} classes; rewrote ${rewritten} chunks, copied ${chunks.length - rewritten} unchanged`);
