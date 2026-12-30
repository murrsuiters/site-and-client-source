// rbx-reader stores every property of a parsed instance twice: in
// instance.Properties[name] = { type, value } and again as instance[name].
// The server reads Properties (and its own DataModel), never the second
// copy, which kept NepGame's whole parsed place in memory (about 1.6 GB)
// even after the Properties tables were let go. This makes setProperty
// keep only the first.
//
// It also makes a file's repeated strings one string: rbx-reader creates a
// new string for every instance, and a place repeats the same script
// sources, mesh ids and names thousands of times (NepGame: 69,624 long
// strings with 3,389 different contents). Strings can't be changed, so
// sharing them is safe. withSharedStrings(fn) does this for one parse; the
// table is dropped afterwards, so nothing accumulates between files.
import { createRequire } from "node:module";
import instanceModule from "rbx-reader/dist/Instance.js";
import byteReaderModule from "rbx-reader/dist/ByteReader.js";
import { loadSchema } from "./schema.mjs";

const { Instance } = instanceModule;

// rbx-reader's binary parser loads its attribute decoder, a WebAssembly
// module, as it is loaded itself: about 10 MB in every process. The server
// renames AttributesSerialize while a file is read (rbx-binary.mjs), so the
// decoder only runs when a file is read again without that (a fallback);
// it is loaded then. Everything here takes BinaryParser from this module,
// which puts the stand-in in place first.
const requireCjs = createRequire(import.meta.url);
{
  const path = requireCjs.resolve("rbx-reader/dist/attributes-parser/attributes_parser.js");
  if (!requireCjs.cache[path]) {
    const { Module } = requireCjs("node:module");
    const standIn = new Module(path);
    standIn.filename = path;
    standIn.loaded = true;
    let real = null;
    const load = () => {
      if (!real) { delete requireCjs.cache[path]; real = requireCjs(path); }
      return real;
    };
    standIn.exports = { parse_attrs: (...args) => load().parse_attrs(...args) };
    requireCjs.cache[path] = standIn;
  }
}
const binaryParserModule = requireCjs("rbx-reader/dist/BinaryParser.js");
export const BinaryParser = binaryParserModule?.default ?? binaryParserModule;

// rbx-reader decodes 32-bit floats by hand, dividing the mantissa by
// 0x7FFFFF instead of 0x800000, so every float it reads (positions, sizes,
// physical properties, ...) is a little off (100 read as 100.0000043) and
// subnormal values read as 0. Exact decoding instead: the bits as an IEEE
// float, and for "RBX floats" (sign bit rotated to the end) rotated back first.
const ByteReader = byteReaderModule?.default ?? byteReaderModule;
if (ByteReader && !ByteReader.__exactFloats) {
  const view = new DataView(new ArrayBuffer(4));
  ByteReader.ParseFloat = (bits) => { view.setUint32(0, bits >>> 0); return view.getFloat32(0); };
  ByteReader.ParseRBXFloat = (bits) => { view.setUint32(0, ((bits >>> 1) | (bits << 31)) >>> 0); return view.getFloat32(0); };
  Object.defineProperty(ByteReader, "__exactFloats", { value: true });
}
// Text: rbx-reader turns a string's bytes into characters one by one
// (Latin-1), but the file stores text as UTF-8, and the server writes it
// to clients and the script compiler as UTF-8: "∑CH" reached players as
// "â\u0088\u0091CH". Text properties are decoded as UTF-8 here (when they
// are valid UTF-8). Binary data stored the same way (attributes, tags,
// union and terrain data, and every property the engine's schema sends as
// a binary string, such as BinaryStringValue.Value) keeps its bytes as they
// are; it is read back with Buffer.from(value, "latin1").
export const BINARY_STRINGS = new Set(["AttributesSerialize", "AttributesSerializeRaw", "AttributesReplicate", "Tags", "MeshData", "PhysicsData",
  "ChildData", "SmoothGrid", "PhysicsGrid", "MaterialColors", "ClusterGridV3", "PhysicalConfigData", "ModelMeshData", "LODData"]);
let binaryByClass = null; // "Class.Property" the schema types as binary strings (wire type 8)
export function binaryProperty(className, name) {
  if (BINARY_STRINGS.has(name)) return true;
  if (!binaryByClass) {
    binaryByClass = new Set();
    try {
      const classes = loadSchema();
      for (const [cls, c] of classes instanceof Map ? classes : Object.entries(classes)) {
        const props = c.properties ?? c;
        for (const [prop, p] of props instanceof Map ? props : Object.entries(props)) if (p?.type === 8) binaryByClass.add(`${cls}.${prop}`);
      }
    } catch {}
  }
  return binaryByClass.has(`${className}.${name}`);
}
const HIGH = /[\x80-\xff]/, WIDE = /[^\x00-\xff]/;
export function utf8Text(value) {
  if (!HIGH.test(value) || WIDE.test(value)) return value;
  const raw = Buffer.from(value, "latin1");
  const text = raw.toString("utf8");
  return Buffer.byteLength(text, "utf8") === raw.length && Buffer.from(text, "utf8").equals(raw) ? text : value;
}
let strings = null;
export function withSharedStrings(fn) {
  const outer = strings;
  strings = new Map();
  try { return fn(); } finally { strings = outer; }
}
const shared = (value) => {
  if (strings === null || typeof value !== "string" || value.length < 2) return value;
  const known = strings.get(value);
  if (known !== undefined) return known;
  strings.set(value, value);
  return value;
};
if (Instance && !Instance.prototype.__singleCopy) {
  Instance.prototype.setProperty = function setProperty(name, value, type) {
    if (type === "string" && typeof value === "string" && !binaryProperty(this.Properties?.ClassName?.value, name)) value = utf8Text(value);
    value = shared(value);
    if (!type) {
      if (typeof value === "boolean") type = "bool";
      else if (value instanceof Instance) type = "Instance";
      else throw new TypeError("You need to specify property type since it cannot be inferred");
    }
    let descriptor = this.Properties[name];
    if (descriptor) {
      if (descriptor.type !== type) throw new Error(`Property type mismatch: ${type} !== ${descriptor.type}`);
      if (name === "Parent" && descriptor.value instanceof Instance) {
        const index = descriptor.value.Children.indexOf(this);
        if (index !== -1) descriptor.value.Children.splice(index, 1);
      }
      descriptor.value = value;
    } else {
      descriptor = this.Properties[name] = { type, value };
    }
    if (name === "Parent" && descriptor.value instanceof Instance) descriptor.value.Children.push(this);
  };
  Object.defineProperty(Instance.prototype, "__singleCopy", { value: true });
}
