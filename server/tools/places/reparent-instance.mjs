// Moves one instance (with everything under it) to another parent in a binary place file and changes nothing else: only the
// parent table (PRNT) is rewritten. Made 2026-12-17 to move ReplicatedStorage.Maps to ServerStorage without copying 46,000 instances.
//
//   node tools/places/reparent-instance.mjs <in.rbxl> <out.rbxl> <path of the instance> <path of the new parent>
//
// Paths are Names joined with dots ("ReplicatedStorage.Maps", "ServerStorage"); each must name exactly one instance.
import { readFileSync, writeFileSync } from "node:fs";
import { readChunks, readString, readReferents, writeReferents, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";

const [input, output, fromPath, toPath] = process.argv.slice(2);
if (!input || !output || !fromPath || !toPath) { console.log("usage: node reparent-instance.mjs <in.rbxl> <out.rbxl> <path> <new parent path>"); process.exit(2); }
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
const classes = new Map();
for (const c of chunks.filter((c) => c.name === "INST")) {
  const id = c.data.readUInt32LE(0);
  const [name, at] = readString(c.data, 4);
  const count = c.data.readUInt32LE(at + 1);
  classes.set(id, { name, count, refs: readReferents(c.data, at + 5, count) });
}
const strings = (c) => { const [, after] = readString(c.data, 4); let at = after + 1; const out = []; const count = classes.get(c.data.readUInt32LE(0)).count; for (let i = 0; i < count; i++) { const [s, next] = readString(c.data, at); out.push(s); at = next; } return out; };
const nameOf = new Map();
for (const c of chunks.filter((c) => c.name === "PROP")) {
  const [prop] = readString(c.data, 4);
  if (prop !== "Name") continue;
  const cls = classes.get(c.data.readUInt32LE(0));
  strings(c).forEach((n, i) => nameOf.set(cls.refs[i], n));
}
const prnt = chunks.find((c) => c.name === "PRNT");
const links = prnt.data.readUInt32LE(1);
const kids = readReferents(prnt.data, 5, links), parents = readReferents(prnt.data, 5 + links * 4, links);
const parentOf = new Map(kids.map((k, i) => [k, parents[i]]));
const pathOf = (ref) => (ref === -1 || ref === undefined ? "" : (pathOf(parentOf.get(ref)) ? pathOf(parentOf.get(ref)) + "." : "") + nameOf.get(ref));
const find = (path) => { const hit = [...nameOf.keys()].filter((r) => pathOf(r) === path); if (hit.length !== 1) throw new Error(`${path}: ${hit.length} instances`); return hit[0]; };
const from = find(fromPath), to = find(toPath);
parents[kids.indexOf(from)] = to;
const next = stored("PRNT", Buffer.concat([Buffer.of(0), u32(links), writeReferents(kids), writeReferents(parents)]));
writeFileSync(output, Buffer.concat([header, ...chunks.map((c) => (c === prnt ? next : c.raw)), tail]));
console.log(`moved ${fromPath} to ${toPath}`);
