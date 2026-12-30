// Changes properties of chosen instances in a binary place file and nothing
// else: only the PROP chunks of the properties set are rewritten (as
// patch-sources.mjs does for script code).
//
//   node tools/places/patch-props.mjs <in.rbxl> <out.rbxl> <rules.json>
//
// rules.json: [{ "why": "...", "class": "TextLabel", "where": { "Text": "GOAT∑D" },
//   "expect": 1, "set": { "Text": "Reggie's Client", "TextColor3": [r, g, b],
//   "Size": [[scaleX, offsetX], [scaleY, offsetY]] } }]
// "where" picks instances of the class by the current value of string
// properties; there must be exactly "expect" of them, else nothing is
// written. "set" takes strings (Text, Name, ...), Color3s (0-1 each) and
// UDim2s.
//
// Used 2026-12-05 on GOATED(ECH)'s intro (tools/places/goatedech-branding.json).
import { readFileSync, writeFileSync } from "node:fs";
import { readChunks, readString, deinterleave, interleave, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";

const [input, output, rulesFile] = process.argv.slice(2);
if (!input || !output || !rulesFile) { console.log("usage: node patch-props.mjs <in.rbxl> <out.rbxl> <rules.json>"); process.exit(2); }
const rules = JSON.parse(readFileSync(rulesFile, "utf8"));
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

// Classes: id -> { name, count }.
const classes = new Map();
for (const c of chunks.filter((c) => c.name === "INST")) {
  const id = c.data.readUInt32LE(0);
  const [name, at] = readString(c.data, 4);
  classes.set(id, { name, count: c.data.readUInt32LE(at + 1) });
}
const propChunk = (classId, prop) => chunks.find((c) => c.name === "PROP" && c.data.readUInt32LE(0) === classId && readString(c.data, 4)[0] === prop);

// Values of a PROP chunk by type; each codec reads all of a class's values and writes them back.
const rbxFloat = { read: (b) => { const u = b.readUInt32BE(0); const v = Buffer.alloc(4); v.writeUInt32BE(((u >>> 1) | (u << 31)) >>> 0); return v.readFloatBE(0); },
  write: (f) => { const v = Buffer.alloc(4); v.writeFloatBE(f); const u = v.readUInt32BE(0); const o = Buffer.alloc(4); o.writeUInt32BE(((u << 1) | (u >>> 31)) >>> 0); return o; } };
const zigInt = { read: (b) => { const u = b.readUInt32BE(0); return (u >>> 1) ^ -(u & 1); }, write: (n) => { const o = Buffer.alloc(4); o.writeUInt32BE(((n << 1) ^ (n >> 31)) >>> 0); return o; } };
const CODECS = {
  0x01: { // String
    read(buf, at, count) { const out = []; for (let i = 0; i < count; i++) { const [s, next] = readString(buf, at); out.push(Buffer.from(s, "latin1").toString("utf8")); at = next; } return [out, at]; },
    write: (values) => Buffer.concat(values.map((v) => { const b = Buffer.from(String(v), "utf8"); return Buffer.concat([u32(b.length), b]); }))
  },
  0x0c: { // Color3: R, G, B float arrays
    read(buf, at, count) { const parts = [0, 1, 2].map((k) => deinterleave(buf, at + k * count * 4, count, 4).map(rbxFloat.read)); return [parts[0].map((_, i) => [parts[0][i], parts[1][i], parts[2][i]]), at + 12 * count]; },
    write: (values) => Buffer.concat([0, 1, 2].map((k) => interleave(values.map((v) => rbxFloat.write(v[k])), 4)))
  },
  0x07: { // UDim2: X scale, Y scale, X offset, Y offset
    read(buf, at, count) {
      const sx = deinterleave(buf, at, count, 4).map(rbxFloat.read), sy = deinterleave(buf, at + 4 * count, count, 4).map(rbxFloat.read);
      const ox = deinterleave(buf, at + 8 * count, count, 4).map(zigInt.read), oy = deinterleave(buf, at + 12 * count, count, 4).map(zigInt.read);
      return [sx.map((_, i) => [[sx[i], ox[i]], [sy[i], oy[i]]]), at + 16 * count];
    },
    write: (values) => Buffer.concat([interleave(values.map((v) => rbxFloat.write(v[0][0])), 4), interleave(values.map((v) => rbxFloat.write(v[1][0])), 4),
      interleave(values.map((v) => zigInt.write(v[0][1])), 4), interleave(values.map((v) => zigInt.write(v[1][1])), 4)])
  }
};
function decode(chunk, count) {
  const [, after] = readString(chunk.data, 4);
  const type = chunk.data[after];
  const codec = CODECS[type];
  if (!codec) throw new Error(`property type 0x${type.toString(16)} isn't supported`);
  const [values, end] = codec.read(chunk.data, after + 1, count);
  if (end !== chunk.data.length) throw new Error("property chunk not read to its end");
  return { type, after, values };
}

const edits = new Map(); // chunk -> { decoded, codec }
const report = [];
for (const rule of rules) {
  const ids = [...classes].filter(([, c]) => c.name === rule.class).map(([id]) => id);
  const picked = [];
  for (const id of ids) {
    const count = classes.get(id).count;
    let match = Array(count).fill(true);
    for (const [prop, want] of Object.entries(rule.where ?? {})) {
      const chunk = propChunk(id, prop);
      if (!chunk) { match = match.map(() => false); continue; }
      const { values } = decode(chunk, count);
      match = match.map((m, i) => m && values[i] === want);
    }
    match.forEach((m, i) => { if (m) picked.push([id, i]); });
  }
  if (picked.length !== (rule.expect ?? 1)) throw new Error(`"${rule.why}": ${picked.length} instances matched, expected ${rule.expect ?? 1}; nothing written`);
  for (const [id, i] of picked) {
    for (const [prop, value] of Object.entries(rule.set)) {
      const chunk = propChunk(id, prop);
      if (!chunk) throw new Error(`"${rule.why}": ${rule.class} has no stored ${prop}`);
      if (!edits.has(chunk)) edits.set(chunk, decode(chunk, classes.get(id).count));
      edits.get(chunk).values[i] = value;
    }
  }
  report.push(`${picked.length} x ${rule.why}`);
}
const replaced = new Map();
for (const [chunk, { type, after, values }] of edits) replaced.set(chunk, Buffer.concat([chunk.data.subarray(0, after + 1), CODECS[type].write(values)]));
const out = [header];
for (const c of chunks) out.push(replaced.has(c) ? stored("PROP", replaced.get(c)) : c.raw);
out.push(tail);
writeFileSync(output, Buffer.concat(out));
console.log(report.join("; "));
console.log(`rewrote ${replaced.size} property chunks, copied the other ${chunks.length - replaced.size} unchanged`);
