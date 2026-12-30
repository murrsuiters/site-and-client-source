// Makes gameserver/fixtures/roblox-api.json from Roblox's Full API dump: the
// classes (superclass, properties with their types and defaults, methods,
// events, callbacks) and enums (items and values) the server runtime answers
// scripts with (gameserver/roblox-api.mjs).
//
//   node tools/api/reduce-api-dump.mjs [Full-API-Dump.json] [rbx-dom database.json]
//
// Without files it downloads the dump of Roblox's last public Studio build
// (0.712; later builds' version ids are hidden) and rbx-dom's reflection
// database (rojo-rbx/rbx-dom, MIT; 0.745, close to the 0.748 client). The
// database adds what the dump lacks: each concrete class's defaults (the dump
// has none for properties of abstract classes such as BasePart or
// GuiObject), the names properties are saved under in place files (Size as
// "size"), and properties and enum items newer than 0.712.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SOURCE = "https://setup.rbxcdn.com/version-cdda02ef6a294442-Full-API-Dump.json";
const RBXDOM = "https://raw.githubusercontent.com/rojo-rbx/rbx-dom/master/rbx_dom_lua/src/database.json";
const dump = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")) : await (await fetch(SOURCE)).json();
const dom = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], "utf8")) : await (await fetch(RBXDOM)).json();

const NO_DEFAULT = /^__api_dump_/;
const classes = {};
for (const c of dump.Classes) {
  const entry = { s: c.Superclass === "<<<ROOT>>>" ? null : c.Superclass };
  const tags = new Set((c.Tags ?? []).filter((t) => typeof t === "string"));
  if (tags.has("Service")) entry.service = 1;
  if (tags.has("NotCreatable")) entry.nc = 1;
  const p = {}, f = [], v = [], e = [], cb = [];
  for (const m of c.Members) {
    const mtags = new Set((m.Tags ?? []).filter((t) => typeof t === "string"));
    if (m.MemberType === "Property") {
      // [category initial, type name, default?, flags]: C class, D data type, E enum, P primitive.
      const row = [m.ValueType.Category[0], m.ValueType.Name];
      const def = typeof m.Default === "string" && !NO_DEFAULT.test(m.Default) ? m.Default : null;
      let flags = "";
      if (mtags.has("ReadOnly")) flags += "r";
      if (mtags.has("NotReplicated")) flags += "n";
      if (mtags.has("Deprecated")) flags += "d";
      if (def !== null || flags) row.push(def);
      if (flags) row.push(flags);
      p[m.Name] = row;
    } else if (m.MemberType === "Function") {
      f.push(m.Name);
      // No return value: a method this server can skip without breaking the caller.
      if (!m.ReturnType || m.ReturnType.Name === "null" || m.ReturnType.Name === "void") v.push(m.Name);
    }
    else if (m.MemberType === "Event") e.push(m.Name);
    else if (m.MemberType === "Callback") cb.push(m.Name);
  }
  if (Object.keys(p).length) entry.p = p;
  if (f.length) entry.f = f;
  if (v.length) entry.v = v;
  if (e.length) entry.e = e;
  if (cb.length) entry.cb = cb;
  classes[c.Name] = entry;
}
const enums = {};
for (const en of dump.Enums) enums[en.Name] = Object.fromEntries(en.Items.map((i) => [i.Name, i.Value]));

// ---- rbx-dom: newer enum items, newer properties, saved names, defaults ----------
for (const [name, en] of Object.entries(dom.Enums ?? {})) {
  enums[name] ??= {};
  for (const [item, value] of Object.entries(en.items ?? en.Items ?? {})) if (!(item in enums[name])) enums[name][item] = value;
}
const WEIGHTS = enums.FontWeight ?? {};
const FACES = ["Right", "Top", "Back", "Left", "Bottom", "Front"], AXES = ["X", "Y", "Z"];
const frame = (v) => (v ? [...v.position, ...v.orientation.flat()] : undefined);
/** An rbx-dom value as rbx-reader stores it (what the server runtime keeps); undefined to leave out. */
function convert(kind, v) {
  switch (kind) {
    case "Bool": case "String": case "Float32": case "Float64": case "Int32": case "Int64": case "Enum": case "BrickColor":
    case "Vector3": case "Vector2": case "Color3": case "UDim": case "UDim2": case "Vector3int16": case "Vector2int16": case "ContentId":
      return v;
    case "Color3uint8": return v.map((c) => c / 255);
    case "CFrame": case "OptionalCFrame": return frame(v);
    case "NumberRange": return { Min: v[0], Max: v[1] };
    case "NumberSequence": return v.keypoints.map((k) => ({ Time: k.time, Value: k.value, Envelope: k.envelope ?? 0 }));
    case "ColorSequence": return v.keypoints.map((k) => ({ Time: k.time, Color: k.color, EnvelopeMaybe: 0 }));
    case "Rect": return [...v[0], ...v[1]];
    case "Font": return { Family: v.family, Weight: WEIGHTS[v.weight] ?? 400, Style: v.style ?? "Normal" };
    case "PhysicalProperties": {
      const c = v?.Custom;
      return c ? { CustomPhysics: true, Density: c.density, Friction: c.friction, Elasticity: c.elasticity, FrictionWeight: c.frictionWeight, ElasticityWeight: c.elasticityWeight } : null;
    }
    case "Faces": return Object.fromEntries(FACES.map((f) => [f, v.includes(f)]));
    case "Axes": return Object.fromEntries(AXES.map((a) => [a, v.includes(a)]));
    case "Content": return v === "None" || v == null ? "" : typeof v === "string" ? v : v.Uri ?? "";
    case "Ray": return [v.origin, v.direction];
    default: return undefined; // Attributes, Tags, SharedString, SecurityCapabilities, ...
  }
}
const declaring = (className, prop) => {
  for (let c = className; c; c = classes[c]?.s) if (classes[c]?.p?.[prop]) return classes[c].p[prop];
  return null;
};
let added = 0, saved = 0, defaults = 0;
for (const [name, c] of Object.entries(dom.Classes)) {
  const entry = classes[name] ??= { s: c.Superclass ?? null };
  for (const [prop, info] of Object.entries(c.Properties ?? {})) {
    const serial = info.Kind?.Canonical?.Serialization?.SerializesAs;
    let row = entry.p?.[prop];
    if (!row && info.Kind?.Canonical && info.Scriptability !== "None") {
      const t = info.DataType;
      const category = t.Enum ? "E" : t.Value === "Ref" ? "C" : ["Bool", "Int32", "Int64", "Float32", "Float64", "String"].includes(t.Value) ? "P" : "D";
      const type = t.Enum ?? { Bool: "bool", Int32: "int", Int64: "int64", Float32: "float", Float64: "double", String: "string", Ref: "Instance", Color3uint8: "Color3" }[t.Value] ?? t.Value;
      const tags = new Set(info.Tags ?? []);
      row = [category, type, null, (info.Scriptability === "Read" || tags.has("ReadOnly") ? "r" : "") + (tags.has("NotReplicated") ? "n" : "")];
      (entry.p ??= {})[prop] = row;
      added++;
    }
    if (row && serial && serial !== prop) { while (row.length < 4) row.push(row.length === 2 ? null : ""); row[4] = serial; saved++; }
  }
  // This class's defaults, where the declaring class's has none.
  for (const [prop, value] of Object.entries(c.DefaultProperties ?? {})) {
    const row = declaring(name, prop);
    if (!row || row[2] != null) continue;
    const kind = Object.keys(value)[0];
    const converted = convert(kind, value[kind]);
    if (converted === undefined) continue;
    (entry.d ??= {})[prop] = converted;
    defaults++;
  }
}
console.log(`rbx-dom: ${added} newer properties, ${saved} saved names, ${defaults} class defaults`);
const out = { source: SOURCE, defaults: RBXDOM, classes, enums };
const file = join(ROOT, "gameserver", "fixtures", "roblox-api.json");
writeFileSync(file, JSON.stringify(out));
console.log(`${Object.keys(classes).length} classes, ${Object.keys(enums).length} enums -> ${file} (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`);
