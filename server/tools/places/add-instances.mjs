// Copies instances (with everything under them) from one binary place file into another, changing nothing else.
// Made for taking morphs from NepGame into GOATED(ECH) (ServerStorage.Morphs.<category>.<morph>), but it copies any named
// children of any parent. Chunks of untouched classes are copied byte for byte; the INST, PROP and PRNT chunks of classes
// that gain instances are rewritten with the new ones appended, shared strings are added to the target's SSTR (and the
// numbers rewritten), references between copied instances are kept and references to anything else become nil.
//
//   node tools/places/add-instances.mjs <target.rbxl> <source.rbxl> <out.rbxl> <spec.json>
//
// spec.json: [{ "why": "...", "from": "ServerStorage.Morphs.4", "to": "ServerStorage.Morphs.4", "names": ["Morph A", ...] }]
//   from / to: the path (Names joined with dots) of the parent in the source / in the target ("" in the source: the file's top-level
//   instances, for a model file (.rbxm) whose root is the thing to copy). Names under "from" that are not
//   there, or already under "to", are skipped and reported (a name twice under "from" copies the first).
//   A name can also be an object { "index": 121, "as": "Mansion" } (or { "name": "Room", "as": "Basement" }): "index" picks the
//   child by its place among the children of "from" (for names that repeat), "as" gives the copy that name under "to".
// Properties the source has and the target's class lacks are left out (defaults apply), as is anything the target has and the
// source lacks, which stops the tool (it has no default to give). A property that is a String in one file and a SharedString in
// the other (Tags) is converted. Stops without writing if it meets a value layout it does not know, and checks the file it wrote.
//
// AFTER the merged place is on the site, its assets must be too (the browser gets meshes, decals and union geometry from the site,
// the host PC pulls union geometry from it): node tools/places/place-assets.mjs <merged.rbxl> --place <id> --apply --upload, then
// node website/tools/server-pack.mjs. Skipping this left Hefty Horse, Nullge and Stitched invisible on the live site (2026-12-07).
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readChunks, readString, readReferents, writeReferents, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";
import { decode, encode } from "./rbxl-values.mjs";

const [targetFile, sourceFile, outFile, specFile] = process.argv.slice(2);
if (!targetFile || !sourceFile || !outFile || !specFile) { console.log("usage: node add-instances.mjs <target.rbxl> <source.rbxl> <out.rbxl> <spec.json>"); process.exit(2); }
const spec = JSON.parse(readFileSync(specFile, "utf8"));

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

// ---- reading a place file ----------------------------------------------------------------------------------------
function load(file) {
  const { header, chunks, tail } = readChunks(readFileSync(file));
  const classes = new Map(); // id -> { id, name, format, count, refs, extra, props: Map name -> { type, chunk } }
  for (const c of chunks.filter((c) => c.name === "INST")) {
    const id = c.data.readUInt32LE(0);
    const [name, at] = readString(c.data, 4);
    const format = c.data[at], count = c.data.readUInt32LE(at + 1);
    classes.set(id, { id, name, format, count, refs: readReferents(c.data, at + 5, count), extra: c.data.subarray(at + 5 + count * 4), props: new Map(), chunk: c });
  }
  for (const c of chunks.filter((c) => c.name === "PROP")) {
    const id = c.data.readUInt32LE(0);
    const [prop, after] = readString(c.data, 4);
    classes.get(id).props.set(prop, { type: c.data[after], at: after + 1, chunk: c });
  }
  const prnt = chunks.find((c) => c.name === "PRNT");
  if (prnt.data[0] !== 0) throw new Error("PRNT version");
  const links = prnt.data.readUInt32LE(1);
  const kids = readReferents(prnt.data, 5, links), parents = readReferents(prnt.data, 5 + links * 4, links);
  // shared strings
  const sstrChunk = chunks.find((c) => c.name === "SSTR");
  const sstr = [];
  if (sstrChunk) {
    const d = sstrChunk.data;
    if (d.readUInt32LE(0) !== 0) throw new Error("SSTR version");
    const n = d.readUInt32LE(4);
    let at = 8;
    for (let i = 0; i < n; i++) { const len = d.readUInt32LE(at + 16); sstr.push({ md5: d.subarray(at, at + 16), data: d.subarray(at + 20, at + 20 + len) }); at += 20 + len; }
    if (at !== d.length) throw new Error("SSTR layout");
  }
  const cache = new Map();
  const cells = (cls, prop) => { // decoded values of one property
    const key = `${cls.id}.${prop}`;
    if (!cache.has(key)) { const p = cls.props.get(prop); cache.set(key, decode(p.type, p.chunk.data, p.at, cls.count)); }
    return cache.get(key);
  };
  const nameOf = new Map(), classOf = new Map(), indexOf = new Map();
  for (const cls of classes.values()) {
    const names = cells(cls, "Name").map((b) => b.subarray(4).toString("latin1"));
    cls.refs.forEach((ref, i) => { nameOf.set(ref, names[i]); classOf.set(ref, cls); indexOf.set(ref, i); });
  }
  const parentOf = new Map(), childrenOf = new Map();
  kids.forEach((k, i) => { parentOf.set(k, parents[i]); if (!childrenOf.has(parents[i])) childrenOf.set(parents[i], []); childrenOf.get(parents[i]).push(k); });
  const pathCache = new Map();
  const pathOf = (ref) => {
    if (ref === -1 || ref === undefined) return "";
    if (!pathCache.has(ref)) { const up = pathOf(parentOf.get(ref)); pathCache.set(ref, up ? `${up}.${nameOf.get(ref)}` : nameOf.get(ref)); }
    return pathCache.get(ref);
  };
  return { header, chunks, tail, classes, prnt, kids, parents, sstr, sstrChunk, cells, nameOf, classOf, indexOf, parentOf, childrenOf, pathOf };
}

const T = load(targetFile), S = load(sourceFile);
const byName = (P) => new Map([...P.classes.values()].map((c) => [c.name, c]));
const targetClasses = byName(T);
let nextRef = 0;
for (const c of T.classes.values()) for (const r of c.refs) if (r >= nextRef) nextRef = r + 1;
let nextClass = 0;
for (const id of T.classes.keys()) if (id >= nextClass) nextClass = id + 1;

// What to copy: roots, then everything under them.
const log = [];
const roots = []; // { ref (source), toParent (target referent) }
const renameRoot = new Map(); // source ref -> the name its copy gets
const pathToRef = (P, path) => { if (path === "") return -1; for (const [ref] of P.nameOf) if (P.pathOf(ref) === path) return ref; return undefined; };
for (const rule of spec) {
  const from = pathToRef(S, rule.from), to = pathToRef(T, rule.to);
  if (from === undefined) throw new Error(`source has no ${rule.from}`);
  if (to === undefined) throw new Error(`target has no ${rule.to}`);
  const present = new Set((T.childrenOf.get(to) ?? []).map((r) => T.nameOf.get(r)));
  const children = S.childrenOf.get(from) ?? [];
  let copied = 0, skippedHave = 0, missing = 0;
  const taken = new Set();
  for (const entry of rule.names) {
    const want = typeof entry === "string" ? { name: entry } : entry;
    const ref = want.index !== undefined ? children[want.index] : children.find((r) => S.nameOf.get(r) === want.name);
    if (want.index !== undefined && want.name !== undefined && ref !== undefined && S.nameOf.get(ref) !== want.name) throw new Error(`child ${want.index} of ${rule.from} is "${S.nameOf.get(ref)}", not "${want.name}"`);
    const name = want.as ?? (ref !== undefined ? S.nameOf.get(ref) : want.name);
    if (present.has(name) || taken.has(name)) { skippedHave++; continue; }
    if (ref === undefined) { missing++; continue; }
    taken.add(name);
    roots.push({ ref, toParent: to });
    if (want.as !== undefined) renameRoot.set(ref, want.as);
    copied++;
  }
  log.push(`${copied} copied from ${rule.from} to ${rule.to}${skippedHave ? `, ${skippedHave} already there` : ""}${missing ? `, ${missing} not in the source` : ""}${rule.why ? ` (${rule.why})` : ""}`);
}
const selected = []; // source referents, parents before children
const parentInTarget = new Map(); // source ref -> parent referent in the target (new numbers once assigned)
for (const r of roots) {
  const stack = [r.ref];
  while (stack.length) {
    const ref = stack.shift();
    selected.push(ref);
    stack.push(...(S.childrenOf.get(ref) ?? []));
  }
}
const refMap = new Map(selected.map((r) => [r, nextRef++]));
for (const r of roots) parentInTarget.set(r.ref, r.toParent);
const selectedSet = new Set(selected);

// Shared strings: the source's, appended to the target's when new. Roblox writes a zero hash for every entry (as both files
// here have), so a string is told apart by what it holds, not by that hash.
const contentKey = (data) => createHash("sha1").update(data).digest("hex");
const targetHash = new Map(T.sstr.map((e, i) => [contentKey(e.data), i]));
const newStrings = [];
const sstrMap = new Map();
const addString = (data) => {
  const key = contentKey(data);
  if (!targetHash.has(key)) { targetHash.set(key, T.sstr.length + newStrings.length); newStrings.push({ md5: Buffer.alloc(16), data }); }
  return targetHash.get(key);
};
const mapShared = (index) => {
  if (!sstrMap.has(index)) { const e = S.sstr[index]; if (!e) throw new Error(`source shared string ${index} missing`); sstrMap.set(index, addString(e.data)); }
  return sstrMap.get(index);
};
const sharedIndex = (cell) => cell.readUInt32BE(0);
const sharedCell = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

// A source property's values for the instances of one class that are selected, in the layout of `type` in the target.
function valuesFor(srcCls, prop, targetType, picks) {
  const sp = srcCls.props.get(prop);
  const cells = S.cells(srcCls, prop);
  const chosen = picks.map((i) => cells[i]);
  if (sp.type === targetType) {
    if (targetType === 0x13) return chosen.map((r) => (refMap.has(r) ? refMap.get(r) : -1));
    if (targetType === 0x1c) return chosen.map((c) => sharedCell(mapShared(sharedIndex(c))));
    if (targetType === 0x22) return chosen.map((c) => (c.s === 1 ? { s: 1, obj: refMap.has(c.obj) ? refMap.get(c.obj) : -1 } : c));
    return chosen;
  }
  if (sp.type === 0x22 && targetType === 0x01) return chosen.map((c) => (c.s === 2 ? c.uri : u32(0))); // Content (a uri) -> String
  if (sp.type === 0x1c && targetType === 0x01) return chosen.map((c) => { const e = S.sstr[sharedIndex(c)]; return Buffer.concat([u32(e.data.length), e.data]); });
  if (sp.type === 0x01 && targetType === 0x1c) return chosen.map((c) => sharedCell(addString(c.subarray(4))));
  throw new Error(`${srcCls.name}.${prop}: ${sp.type} in the source, ${targetType} in the target`);
}

// ---- what each class gains ---------------------------------------------------------------------------------------
const gains = new Map(); // source class -> picks (indices into the source class's instances)
for (const ref of selected) {
  const cls = S.classOf.get(ref);
  if (!gains.has(cls)) gains.set(cls, []);
  gains.get(cls).push(S.indexOf.get(ref));
}
const touched = new Map(); // target class id -> { cls, srcCls, picks }
const created = []; // { id, srcCls, picks }
for (const [srcCls, picks] of gains) {
  if (srcCls.format !== 0 || srcCls.extra.length) throw new Error(`${srcCls.name}: service class or unknown INST layout`);
  const tc = targetClasses.get(srcCls.name);
  if (tc) touched.set(tc.id, { cls: tc, srcCls, picks });
  else created.push({ id: nextClass++, srcCls, picks });
}

const out = [];
const header = Buffer.from(T.header);
header.writeInt32LE(T.header.readInt32LE(16) + created.length, 16);
header.writeInt32LE(T.header.readInt32LE(20) + selected.length, 20);
out.push(header);
let rewritten = 0;
let lastPropIndex = -1;
T.chunks.forEach((c, i) => { if (c.name === "PROP") lastPropIndex = i; });
const newClassChunks = () => {
  const list = [];
  for (const { id, srcCls, picks } of created) {
    const refs = picks.map((i) => refMap.get(srcCls.refs[i]));
    list.push(stored("INST", Buffer.concat([u32(id), str(srcCls.name), Buffer.of(0), u32(refs.length), writeReferents(refs)])));
    for (const [prop, p] of srcCls.props) {
      const type = prop === "Tags" && p.type === 0x1c ? 0x01 : p.type;
      const vals = valuesFor(srcCls, prop, type, picks);
      if (prop === "Name" && renameRoot.size) picks.forEach((i, k) => { const as = renameRoot.get(srcCls.refs[i]); if (as !== undefined) vals[k] = Buffer.concat([u32(Buffer.byteLength(as, "latin1")), Buffer.from(as, "latin1")]); });
      list.push(stored("PROP", Buffer.concat([u32(id), str(prop), Buffer.of(type), encode(type, vals)])));
    }
  }
  return list;
};
// Models saved by a newer Studio keep asset links in "...Content" properties, which the target's older classes call MeshId, TextureId, Texture, AssetId.
// (2026-12-16: the owner's morphs file had every asset link in these; MeshPart, Decal, Texture, SurfaceAppearance, Sound ... added.)
const RENAMES = {"SpecialMesh.MeshId": "MeshContent", "SpecialMesh.TextureId": "TextureContent", "ParticleEmitter.Texture": "TextureContent", "UnionOperation.AssetId": "Content", "IntersectOperation.AssetId": "Content", "MeshPart.MeshId": "MeshContent", "MeshPart.TextureID": "TextureContent", "Decal.Texture": "TextureContent", "Texture.Texture": "TextureContent", "Beam.Texture": "TextureContent", "CharacterMesh.MeshId": "MeshContent", "CharacterMesh.BaseTextureId": "BaseTextureContent", "CharacterMesh.OverlayTextureId": "OverlayTextureContent", "Sound.SoundId": "AudioContent", "ImageLabel.Image": "ImageContent", "ImageButton.Image": "ImageContent", "Shirt.ShirtTemplate": "ShirtTemplateContent", "Pants.PantsTemplate": "PantsTemplateContent", "Decal.ColorMap": "ColorMapContent", "Decal.MetalnessMap": "MetalnessMapContent", "Decal.NormalMap": "NormalMapContent", "Decal.RoughnessMap": "RoughnessMapContent", "Decal.TexturePack": "TexturePackContent", "Texture.ColorMap": "ColorMapContent", "Texture.MetalnessMap": "MetalnessMapContent", "Texture.NormalMap": "NormalMapContent", "Texture.RoughnessMap": "RoughnessMapContent", "Texture.TexturePack": "TexturePackContent", "SurfaceAppearance.ColorMap": "ColorMapContent", "SurfaceAppearance.MetalnessMap": "MetalnessMapContent", "SurfaceAppearance.NormalMap": "NormalMapContent", "SurfaceAppearance.RoughnessMap": "RoughnessMapContent", "SurfaceAppearance.TexturePack": "TexturePackContent", "MaterialVariant.ColorMap": "ColorMapContent", "MaterialVariant.MetalnessMap": "MetalnessMapContent", "MaterialVariant.NormalMap": "NormalMapContent", "MaterialVariant.RoughnessMap": "RoughnessMapContent", "MaterialVariant.TexturePack": "TexturePackContent"};
const renamedUsed = new Set();
const defaulted = new Set();
const cellKey = (c) => (Buffer.isBuffer(c) ? c.toString("hex") : JSON.stringify(c));
T.chunks.forEach((c, index) => {
  if (c.name === "INST" && touched.has(c.data.readUInt32LE(0))) {
    const { cls, srcCls, picks } = touched.get(c.data.readUInt32LE(0));
    const refs = [...cls.refs, ...picks.map((i) => refMap.get(srcCls.refs[i]))];
    out.push(stored("INST", Buffer.concat([u32(cls.id), str(cls.name), Buffer.of(0), u32(refs.length), writeReferents(refs)])));
    rewritten++;
  } else if (c.name === "PROP" && touched.has(c.data.readUInt32LE(0))) {
    const { cls, srcCls, picks } = touched.get(c.data.readUInt32LE(0));
    const [prop, after] = readString(c.data, 4);
    const type = c.data[after];
    const mine = decode(type, c.data, after + 1, cls.count);
    let gained;
    const renamed = RENAMES[`${cls.name}.${prop}`];
    if (prop === "Name" && renameRoot.size) {
      gained = valuesFor(srcCls, prop, type, picks).map((cell, k) => { const as = renameRoot.get(srcCls.refs[picks[k]]); return as === undefined ? cell : Buffer.concat([u32(Buffer.byteLength(as, "latin1")), Buffer.from(as, "latin1")]); });
    } else if (srcCls.props.has(prop)) gained = valuesFor(srcCls, prop, type, picks);
    else if (renamed && srcCls.props.has(renamed) && (srcCls.props.get(renamed).type === type || (srcCls.props.get(renamed).type === 0x22 && type === 0x01))) { gained = valuesFor(srcCls, renamed, type, picks); renamedUsed.add(`${cls.name}.${renamed} -> ${prop}`); }
    else {
      // The source has no such property (it is newer than the source's Studio): the value most of the target's instances have.
      const counts = new Map();
      for (const cell of mine) { const k = cellKey(cell); const e = counts.get(k); if (e) e.n++; else counts.set(k, { n: 1, cell }); }
      const common = type === 0x13 ? -1 : [...counts.values()].sort((a, b) => b.n - a.n)[0].cell;
      gained = picks.map(() => common);
      defaulted.add(`${cls.name}.${prop}`);
    }
    out.push(stored("PROP", Buffer.concat([c.data.subarray(0, after + 1), encode(type, [...mine, ...gained])])));
    rewritten++;
  } else if (c === T.prnt) {
    const nk = [...T.kids], np = [...T.parents];
    for (const ref of selected) { nk.push(refMap.get(ref)); np.push(parentInTarget.has(ref) ? parentInTarget.get(ref) : refMap.get(S.parentOf.get(ref))); }
    out.push(stored("PRNT", Buffer.concat([Buffer.of(0), u32(nk.length), writeReferents(nk), writeReferents(np)])));
    rewritten++;
  } else if (c === T.sstrChunk) {
    out.push(null); // filled in below, once every string is known (the table comes before the instances it serves)
  } else out.push(c.raw);
  if (index === lastPropIndex) for (const chunk of newClassChunks()) out.push(chunk);
});
if (T.sstrChunk) {
  const at = out.indexOf(null);
  if (newStrings.length) {
    const all = [...T.sstr, ...newStrings];
    out[at] = stored("SSTR", Buffer.concat([u32(0), u32(all.length), ...all.map((e) => Buffer.concat([e.md5, u32(e.data.length), e.data]))]));
    rewritten++;
  } else out[at] = T.sstrChunk.raw;
} else if (newStrings.length) throw new Error("the target has no SSTR chunk");
out.push(T.tail);
writeFileSync(outFile, Buffer.concat(out));
console.log(log.join("\n"));
if (defaulted.size) console.log(`properties only the target has, given the value most of its instances have: ${[...defaulted].join(", ")}`);
if (renamedUsed.size) console.log(`newer property names mapped: ${[...renamedUsed].join(", ")}`);
console.log(`added ${selected.length} instances in ${gains.size} classes (${created.length} new to the target: ${created.map((c) => c.srcCls.name).join(", ") || "none"}), ${newStrings.length} new shared strings; rewrote ${rewritten} chunks`);

// ---- checking what was written -----------------------------------------------------------------------------------
const R = load(outFile);
const problems = [];
const seen = new Set();
for (const cls of R.classes.values()) {
  for (const ref of cls.refs) { if (seen.has(ref)) problems.push(`referent ${ref} twice`); seen.add(ref); }
  for (const [prop, p] of cls.props) {
    try { const cells = decode(p.type, p.chunk.data, p.at, cls.count); if (cells.length !== cls.count) problems.push(`${cls.name}.${prop}: ${cells.length} values for ${cls.count} instances`); } catch (e) { problems.push(`${cls.name}.${prop}: ${e.message}`); }
  }
  const missing = [...R.classes.values()].length && ["Name"].filter((p) => !cls.props.has(p));
  if (missing.length) problems.push(`${cls.name} has no Name`);
}
R.kids.forEach((k, i) => { if (!seen.has(k)) problems.push(`parent link for missing instance ${k}`); const p = R.parents[i]; if (p !== -1 && !seen.has(p)) problems.push(`parent ${p} missing`); });
for (const e of R.sstr) if (e.md5.length !== 16) problems.push("shared string hash");
for (const cls of R.classes.values()) for (const [prop, p] of cls.props) if (p.type === 0x1c) for (const c of decode(p.type, p.chunk.data, p.at, cls.count)) if (sharedIndex(c) >= R.sstr.length) problems.push(`${cls.name}.${prop}: shared string ${sharedIndex(c)} out of range`);
if (R.header.readInt32LE(20) !== seen.size) problems.push(`header says ${R.header.readInt32LE(20)} instances, the file has ${seen.size}`);
if (R.header.readInt32LE(16) !== R.classes.size) problems.push(`header says ${R.header.readInt32LE(16)} classes, the file has ${R.classes.size}`);
// every copied instance: same name, class and children count as in the source
for (const ref of selected) {
  const n = refMap.get(ref);
  if (R.nameOf.get(n) !== (renameRoot.get(ref) ?? S.nameOf.get(ref))) problems.push(`name differs for ${S.pathOf(ref)}`);
  if (R.classOf.get(n).name !== S.classOf.get(ref).name) problems.push(`class differs for ${S.pathOf(ref)}`);
  if ((R.childrenOf.get(n) ?? []).length !== (S.childrenOf.get(ref) ?? []).length) problems.push(`children differ for ${S.pathOf(ref)}`);
}
if (problems.length) { console.log(`PROBLEMS in ${outFile} (${problems.length}):`); for (const p of problems.slice(0, 20)) console.log("  " + p); process.exit(1); }
console.log(`checked ${outFile}: ${seen.size} instances, ${R.classes.size} classes, every property decodes with one value per instance, every copied instance has its name, class and children`);
