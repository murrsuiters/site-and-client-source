// Cuts code out of scripts in a binary place file and changes nothing else:
// only the Source chunks of the script classes involved are rewritten.
//
//   node tools/places/patch-sources.mjs <in.rbxl> <out.rbxl> <rules.json>
//
// rules.json: [{ "why": "...", "select": "regex on Source", "expect": 1,
//   "cuts": [{ "pattern": "regex", "with": "replacement text" }] }]
// A rule applies to every Script, LocalScript and ModuleScript whose Source
// matches "select"; there must be exactly "expect" of them, and each cut must
// match exactly once in each. Otherwise nothing is written.
//
// Used 2026-12-04 on GOATED(ECH) V1.2 (tools/places/goatedech-patches.json).
import { readFileSync, writeFileSync } from "node:fs";
import { readChunks, readString, lz4Compress, lz4Block } from "./rbxl-chunks.mjs";

const [input, output, rulesFile] = process.argv.slice(2);
if (!input || !output || !rulesFile) { console.log("usage: node patch-sources.mjs <in.rbxl> <out.rbxl> <rules.json>"); process.exit(2); }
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

const counts = new Map(), scriptClasses = new Set();
for (const c of chunks.filter((c) => c.name === "INST")) {
  const id = c.data.readUInt32LE(0);
  const [name, at] = readString(c.data, 4);
  counts.set(id, c.data.readUInt32LE(at + 1));
  if (/^(Script|LocalScript|ModuleScript)$/.test(name)) scriptClasses.add(id);
}
const hits = rules.map(() => 0);
const replaced = new Map(); // chunk -> new data
for (const c of chunks) {
  if (c.name !== "PROP" || !scriptClasses.has(c.data.readUInt32LE(0))) continue;
  const [prop, after] = readString(c.data, 4);
  if (prop !== "Source") continue;
  if (c.data[after] !== 0x01) throw new Error(`Source stored as type 0x${c.data[after].toString(16)}`);
  let at = after + 1, changed = false;
  const values = [];
  for (let i = 0; i < counts.get(c.data.readUInt32LE(0)); i++) {
    let [source, next] = readString(c.data, at);
    at = next;
    // Sources are UTF-8 bytes; read and write them as such.
    let text = Buffer.from(source, "latin1").toString("utf8");
    rules.forEach((rule, r) => {
      if (!new RegExp(rule.select).test(text)) return;
      hits[r]++;
      for (const cut of rule.cuts) {
        const re = new RegExp(cut.pattern, "g");
        const found = text.match(re)?.length ?? 0;
        if (found !== 1) throw new Error(`"${rule.why}": a cut matched ${found} times`);
        text = text.replace(new RegExp(cut.pattern), () => cut.with);
      }
      changed = true;
    });
    values.push(Buffer.from(text, "utf8"));
  }
  if (at !== c.data.length) throw new Error("Source chunk not read to its end");
  if (changed) replaced.set(c, Buffer.concat([c.data.subarray(0, after + 1), ...values.map((v) => Buffer.concat([u32(v.length), v]))]));
}
rules.forEach((rule, r) => { if (hits[r] !== (rule.expect ?? 1)) throw new Error(`"${rule.why}": ${hits[r]} scripts matched, expected ${rule.expect ?? 1}`); });
const out = [header];
for (const c of chunks) out.push(replaced.has(c) ? stored("PROP", replaced.get(c)) : c.raw);
out.push(tail);
writeFileSync(output, Buffer.concat(out));
console.log(rules.map((rule, r) => `${hits[r]} x ${rule.why}`).join("; "));
console.log(`rewrote ${replaced.size} Source chunks, copied the other ${chunks.length - replaced.size} unchanged`);
