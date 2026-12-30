// Replication schema CLI.
//   node tools/schema.mjs <ClassName>            class id, properties, events
//   node tools/schema.mjs --id <classId>         class by id
//   node tools/schema.mjs --global <propertyId>  a 0x93 (global) property id
//   node tools/schema.mjs --search <text>        classes and properties matching
//   node tools/schema.mjs --diff <other.bin>     compare with another schema
//   node tools/schema.mjs --stats
// --schema <file.bin> reads another 0x97 packet (e.g. one extracted from a
// stock capture) instead of gameserver/schema/version-1ef59424f70d4932.bin.
import { readFileSync } from "node:fs";
import { readDescriptors } from "../gameserver/world-replication.mjs";
import { schemaIndex } from "../gameserver/dump.mjs";

const TYPES = { 2: "string", 7: "enum", 9: "bool", 10: "int", 11: "float", 12: "double", 18: "u16", 20: "Color3uint8",
  22: "Vector3", 27: "CFrame", 28: "Ref", 33: "Content", 34: "NetworkOwner", 44: "int64", 47: "SharedString", 49: "string(short)", 61: "Content?" };
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const load = (file) => readDescriptors(readFileSync(file));
const file = opt("schema") ?? new URL("../gameserver/schema/version-1ef59424f70d4932.bin", import.meta.url);
const descriptors = load(file);
const schema = schemaIndex(descriptors);
const globalStart = new Map();
schema.global.forEach((p, i) => { if (!globalStart.has(p.className)) globalStart.set(p.className, i); });
const typeName = (t) => `${t}${TYPES[t] ? ` ${TYPES[t]}` : ""}`;

function showClass(name) {
  const d = descriptors.get(name);
  if (!d) { console.log(`no class ${name}`); return; }
  console.log(`${name}: class id ${d.id}, ${d.properties.length} properties, global ids from ${globalStart.get(name)}`);
  for (const p of d.properties) console.log(`  ${String(p.index).padStart(3)}  global ${String(globalStart.get(name) + d.properties.indexOf(p)).padStart(5)}  ${p.name.padEnd(32)} ${typeName(p.type)}`);
  if (d.events?.size) console.log(`  events: ${[...d.events].join(", ")}`);
}

if (opt("id")) {
  const c = schema.byId.get(Number(opt("id")));
  c ? showClass(c.name) : console.log(`no class id ${opt("id")}`);
} else if (opt("global")) {
  const g = schema.global[Number(opt("global"))];
  console.log(g ? `global ${opt("global")}: ${g.className}.${g.name} (index ${g.index}, ${typeName(g.type)})` : "no such global property id");
} else if (opt("search")) {
  const q = opt("search").toLowerCase();
  for (const [name, d] of descriptors) {
    if (name.toLowerCase().includes(q)) console.log(`class ${name} (id ${d.id})`);
    for (const p of d.properties) if (p.name.toLowerCase().includes(q)) console.log(`  ${name}.${p.name} (index ${p.index}, ${typeName(p.type)})`);
  }
} else if (opt("diff")) {
  const other = load(opt("diff"));
  const onlyHere = [...descriptors.keys()].filter((n) => !other.has(n));
  const onlyThere = [...other.keys()].filter((n) => !descriptors.has(n));
  let moved = 0, changed = 0;
  for (const [name, d] of descriptors) {
    const o = other.get(name);
    if (!o) continue;
    if (o.id !== d.id) moved++;
    const a = d.properties.map((p) => `${p.index}:${p.name}:${p.type}`).join("|"), b = o.properties.map((p) => `${p.index}:${p.name}:${p.type}`).join("|");
    if (a !== b) { changed++; if (changed <= 10) console.log(`properties differ: ${name}`); }
  }
  console.log(`classes: ${descriptors.size} here, ${other.size} there; only here ${onlyHere.length} (${onlyHere.slice(0, 8).join(", ")}), only there ${onlyThere.length} (${onlyThere.slice(0, 8).join(", ")})`);
  console.log(`class ids that differ: ${moved}; classes whose property lists differ: ${changed}`);
} else if (args.includes("--stats")) {
  console.log(`${descriptors.size} classes, ${schema.global.length} properties`);
  const byType = {};
  for (const p of schema.global) byType[typeName(p.type)] = (byType[typeName(p.type)] ?? 0) + 1;
  for (const [t, n] of Object.entries(byType).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${t}`);
} else if (args[0] && !args[0].startsWith("--")) {
  showClass(args[0]);
} else {
  console.log("usage: node tools/schema.mjs <ClassName> | --id N | --global N | --search text | --diff other.bin | --stats [--schema file.bin]");
}
