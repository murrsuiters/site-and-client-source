// A place file read by the Node.js reader exactly as the game server reads
// it (gameserver/place-reader.mjs readPlace: binary files a chunk at a
// time with ServerStorage packed; XML files through readXmlModel), printed
// as a canonical text dump that native/place's `place-dump` prints the same
// way. tools/rust/compare-place.mjs compares the two.
//
//   node tools/rust/place-dump.mjs <file> [--no-pack] [--measure]
//
// One line per instance property, instances in file order (binary: by
// referent; XML: document order), properties sorted by name:
//   <id>\t<ClassName>\t<property>\t<type>\t<value>
// plus, per instance, `.parent` (`@<id>` or `nil`), `.children` (ids in
// order) and `.attrs` (AttributesSerialize decoded by attributes.mjs), and
// a first line `.roots`. Values: numbers as their f64 bits in hex (`NaN`
// for any NaN), strings as JSON, arrays `[..]`, objects `{key:value,..}` in
// key order, references `@<id>`, undefined and null `nil`.
// --no-pack: ServerStorage read into instances too (the packed path checked
// against the plain one). --measure: no dump; time, peak RSS and RSS after a
// full collection with the place held (run with node --expose-gc).
import { openSync, readSync, closeSync, writeSync } from "node:fs";
import instanceModule from "rbx-reader/dist/Instance.js";
import { readPlace, typesOf } from "../../gameserver/place-reader.mjs";
import { PackedRef } from "../../gameserver/packed-storage.mjs";
import { decodeAttributes } from "../../gameserver/attributes.mjs";

const { InstanceRoot } = instanceModule;
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) { console.error("usage: node tools/rust/place-dump.mjs <file> [--no-pack] [--measure]"); process.exit(2); }
const pack = !args.includes("--no-pack");
const measure = args.includes("--measure");

const head = Buffer.alloc(8);
{ const fd = openSync(file, "r"); readSync(fd, head, 0, 8, 0); closeSync(fd); }
const binary = head.toString("latin1") === "<roblox!";

// XML: readXmlModel's getDescendants() adds descendants to their ancestors'
// Children; the tree as read is taken just before that (document order).
let xmlOrder = null;
if (!binary) {
  const getDescendants = InstanceRoot.prototype.getDescendants;
  InstanceRoot.prototype.getDescendants = function () {
    if (!xmlOrder) {
      xmlOrder = [];
      const children = new Map();
      const walk = (instance) => { xmlOrder.push(instance); children.set(instance, [...instance.Children]); for (const child of instance.Children) walk(child); };
      for (const root of this) walk(root);
      xmlOrder.children = children;
      xmlOrder.roots = [...this];
    }
    return getDescendants.call(this);
  };
}

const started = process.hrtime.bigint();
const read = readPlace(file, { pack });
const seconds = Number(process.hrtime.bigint() - started) / 1e9;

if (measure) {
  globalThis.gc?.();
  const rssAfter = process.memoryUsage().rss;
  const peak = process.resourceUsage().maxRSS * 1024;
  console.log(JSON.stringify({ file, reader: "node", seconds: +seconds.toFixed(2), peakMb: +(peak / 1048576).toFixed(1), rssAfterMb: +(rssAfter / 1048576).toFixed(1), heapMb: +(process.memoryUsage().heapUsed / 1048576).toFixed(1), gc: typeof globalThis.gc === "function" }));
  void read;
  process.exit(0);
}

// ---- the instances, by id ------------------------------------------------------

const ids = new Map(); // instance or stub -> id
let order; // [id, instance or stub]
let parents = new Map(), childrenOf = new Map(), roots;
if (binary) {
  order = [];
  read.instances.forEach((instance, ref) => { if (instance) { order.push([ref, instance]); ids.set(instance, ref); } });
  roots = read.result;
} else {
  order = xmlOrder.map((instance, i) => [i, instance]);
  for (const [i, instance] of order) ids.set(instance, i);
  roots = xmlOrder.roots;
  childrenOf = xmlOrder.children;
}

// Packed objects (binary files): their blobs decoded, (blob, local) -> entries.
const packed = read.packed;
const blobEntries = new Map();
const stubAt = new Map(); // `${blob}:${local}` -> stub
if (packed) {
  packed.meshFiles = new Map(); // union geometry from the asset store is not the file's
  for (const [, instance] of order) if (instance instanceof PackedRef) stubAt.set(`${instance.blob}:${instance.local}`, instance);
}
function entriesOf(stub) {
  let decoded = blobEntries.get(stub.blob);
  if (!decoded) { decoded = packed.decode(packed.blobs[stub.blob]); blobEntries.set(stub.blob, decoded); }
  return decoded;
}
// Parents and children of packed objects come from their blobs (children
// in PRNT order: a blob's `order` lists its objects as they were parented).
if (packed) {
  const rootOf = new Map([...packed.rootInstances].map(([instance, blob]) => [blob, instance]));
  for (const blob of packed.blobs) {
    const decoded = entriesOf({ blob: blob.id });
    const owner = blob.owner ? stubAt.get(`${blob.owner.blob}:${blob.owner.local}`) : rootOf.get(blob.id);
    for (let k = 0; k < decoded.order.length; k++) {
      const local = decoded.order[k];
      const child = stubAt.get(`${blob.id}:${local}`);
      const p = decoded.parent[local];
      const parent = p === -1 ? owner : stubAt.get(`${blob.id}:${p}`);
      parents.set(ids.get(child), parent);
      if (!childrenOf.has(parent)) childrenOf.set(parent, []);
      childrenOf.get(parent).push(child);
    }
  }
}

// ---- values ------------------------------------------------------------------------

const view = new DataView(new ArrayBuffer(8));
function num(v) {
  if (Number.isNaN(v)) return "NaN";
  view.setFloat64(0, v);
  return view.getBigUint64(0).toString(16);
}
function refText(v) {
  if (v instanceof PackedRef) {
    const stub = stubAt.get(`${v.blob}:${v.local}`);
    const id = ids.get(stub);
    return id === undefined ? `@?packed${v.blob}:${v.local}` : `@${id}`;
  }
  const id = ids.get(v);
  return id === undefined ? "@?" : `@${id}`;
}
function fmt(v) {
  if (v === undefined || v === null) return "nil";
  switch (typeof v) {
    case "number": return num(v);
    case "string": return JSON.stringify(v);
    case "boolean": return String(v);
    case "bigint": return `big:${v}`;
    default: break;
  }
  if (v instanceof PackedRef || ids.has(v)) return refText(v);
  if (typeof v.ClassName === "string" && v.Children) return refText(v);
  if (Array.isArray(v)) return `[${v.map(fmt).join(",")}]`;
  if (v instanceof Uint8Array) return `bytes:${Buffer.from(v).toString("hex")}`;
  return `{${Object.keys(v).map((k) => `${k}:${fmt(v[k])}`).join(",")}}`;
}
function attrValue(v) {
  if (v && typeof v === "object" && typeof v.$enum === "string") return `{$enum:${JSON.stringify(v.$enum.split(".")[0])},v:${num(v.v)}}`;
  if (v && typeof v === "object" && !Array.isArray(v)) return `{${Object.keys(v).map((k) => `${k}:${fmt(v[k])}`).join(",")}}`;
  return fmt(v);
}

// ---- the dump ----------------------------------------------------------------------

const out = [];
let pending = 0;
function emit(line) {
  out.push(line);
  pending += line.length;
  if (pending > 1 << 20) flush();
}
function flush() {
  if (!out.length) return;
  const text = out.join("\n") + "\n";
  out.length = 0; pending = 0;
  writeAll(text);
}
function writeAll(text) {
  const buffer = Buffer.from(text, "utf8");
  let at = 0;
  while (at < buffer.length) {
    try { at += writeSync(1, buffer, at, buffer.length - at); }
    catch (error) { if (error.code !== "EAGAIN") throw error; }
  }
}

emit(`.roots\t${roots.map((r) => refText(r)).join(",")}`);
const byName = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
for (const [id, instance] of order) {
  let className, props, types;
  if (instance instanceof PackedRef) {
    const decoded = entriesOf(instance);
    const e = decoded.entries[instance.local];
    className = decoded.classNames[instance.local];
    props = [];
    for (let k = 0; k < e.length; k += 2) props.push([e[k], e[k + 1]]);
    types = packed.classTypes.get(className) ?? new Map([["ClassName", "string"], ["Name", "string"]]);
  } else {
    className = instance.ClassName;
    props = [...instance.props.entries()];
    types = typesOf(className);
  }
  const cls = JSON.stringify(className);
  props.sort(byName);
  for (const [name, value] of props) {
    emit(`${id}\t${cls}\t${JSON.stringify(name)}\t${types.get(name) ?? "?"}\t${fmt(value)}`);
    if (name === "AttributesSerialize" && typeof value === "string") {
      const attrs = decodeAttributes(Buffer.from(value, "latin1"));
      emit(`${id}\t${cls}\t.attrs\t\t${[...attrs].map(([k, v]) => `${JSON.stringify(k)}=${attrValue(v)}`).join(";")}`);
    }
  }
  const parent = instance instanceof PackedRef ? parents.get(id) : instance.parent;
  emit(`${id}\t${cls}\t.parent\t\t${parent ? refText(parent) : "nil"}`);
  const children = childrenOf.get(instance) ?? (binary && !(instance instanceof PackedRef) ? instance.Children : null) ?? [];
  if (children.length) emit(`${id}\t${cls}\t.children\t\t${children.map((c) => refText(c)).join(",")}`);
}
flush();
