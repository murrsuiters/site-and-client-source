// Place files read a chunk at a time.
//
// rbx-binary.mjs parse() reads the whole file into memory, makes an
// upgraded copy of it, and rbx-reader then builds an object per instance
// with a table per instance of { type, value } per property (GOATED(ECH):
// 49,000 instances and 2.1 million such entries, 186 MB, plus the parse's
// garbage: the process peaked at 1.2 GB for a 38 MB file). Crossroads is an
// XML file, which rbx-reader parses through a DOM (jsdom: 470 MB for 4 MB).
//
// readPlace() gives the same result without that:
//  - a binary file is read from disk one chunk at a time (decompressed into
//    one reused buffer); each property chunk is upgraded on its own
//    (rbx-binary.mjs upgradeChunk) and decoded by rbx-reader's own property
//    reader, so values are exactly what parse() gives; ServerStorage goes
//    into packed blobs as before (packed-storage.mjs);
//  - an XML file is read by a small XML reader here, which gives the values
//    rbx-reader's XML parser gives (its quirks included);
//  - instances are PlaceInstances: their properties are a Props (props.mjs),
//    the values in one array per instance with one layout per class. The
//    server's DataModel takes a copy-on-write copy of them (no second copy
//    of the values), and `Properties` still reads like rbx-reader's
//    { name: { type, value } } for the code that reads place instances.
// Differences from parse(): properties of the types rbx-reader reads no
// value for (Vector2int16, Quaternion, unknown types such as Capabilities)
// are left out (rbx-reader gave them the previous chunk's values), and so
// are UniqueId and HistoryId, as for packed objects (packed-storage.mjs):
// nothing reads them, and rbx-reader built each from 16 pieces of text
// (GOATED(ECH): 98,000 of them, 486,000 string pieces, about 25 MB).
import { openSync, readSync, closeSync, fstatSync, readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import instanceModule from "rbx-reader/dist/Instance.js";
import byteReaderModule from "rbx-reader/dist/ByteReader.js";
import { utf8Text, binaryProperty, BinaryParser } from "./rbx-reader-patch.mjs";
import { planPacking, withPacking } from "./packed-storage.mjs";
import { lz4Block, upgradeChunk } from "./rbx-binary.mjs";
import { Props } from "./props.mjs";
import { internValue, internString } from "./intern.mjs";

const { Instance, InstanceRoot } = instanceModule;
const ByteReader = byteReaderModule?.default ?? byteReaderModule;
const MAGIC = Buffer.from("<roblox!", "latin1");
const ATTRIBUTES = "AttributesSerialize", ATTRIBUTES_RAW = "AttributesSerializeRaw";
const NO_VALUE = new Set(["Unknown", "Vector2int16", "Quaternion", "Vector3int16"]);
const DROPPED = new Set(["UniqueId", "HistoryId"]);

// ---- instances ---------------------------------------------------------------

// className -> Map(property -> rbx-reader type name), as the file has them.
const classTypes = new Map();
export function typesOf(className) {
  let types = classTypes.get(className);
  if (!types) classTypes.set(className, types = new Map([["ClassName", "string"], ["Name", "string"]]));
  return types;
}

// Repeated strings and numeric arrays of the file are one object each (intern.mjs).
const shared = internValue;
// Raw attribute bytes, put back as AttributesSerialize after the rest (parse() does the same).
let pendingAttributes = null;

// rbx-reader's Properties table, as a view: entries are made when read.
const VIEW = {
  get(instance, key) {
    if (key === "Parent") return { type: "Instance", value: instance.parent };
    if (key === "toJSON") return undefined;
    if (typeof key !== "string" || !instance.props.has(key)) return undefined;
    return { type: typesOf(instance.ClassName).get(key), value: instance.props.get(key) };
  },
  set(instance, key, descriptor) {
    if (key === "Parent") { instance.Parent = descriptor?.value ?? undefined; return true; }
    instance.props.set(key, descriptor?.value);
    if (descriptor?.type) { const types = typesOf(instance.ClassName); if (!types.has(key)) types.set(key, descriptor.type); }
    return true;
  },
  deleteProperty(instance, key) {
    if (key === "Parent") instance.Parent = undefined;
    else instance.props.delete(key);
    return true;
  },
  has(instance, key) { return key === "Parent" || instance.props.has(key); },
  ownKeys(instance) {
    const keys = [];
    for (const key of instance.props.keys()) { keys.push(key); if (key === "Name") keys.push("Parent"); }
    if (!keys.includes("Parent")) keys.push("Parent");
    return keys;
  },
  getOwnPropertyDescriptor(instance, key) {
    const value = VIEW.get(instance, key);
    return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true };
  }
};

/**
 * An instance read from a place file: rbx-reader's Instance API (ClassName,
 * Children, Parent, Name, Properties, setProperty) over a Props.
 */
export function PlaceInstance(className) {
  this.ClassName = className;
  this.Children = [];
  this.parent = undefined;
  this.props = new Props([["ClassName", className], ["Name", "Instance"]]);
}
PlaceInstance.prototype = Object.create(Instance.prototype, {
  constructor: { value: PlaceInstance, writable: true, configurable: true },
  // A plain field here (rbx-reader's is a getter over Properties).
  ClassName: { value: undefined, writable: true, configurable: true },
  Properties: {
    get() { return this.props ? new Proxy(this, VIEW) : undefined; },
    // Assigning a table (rbx-reader's shape) replaces the properties; null / undefined lets them go.
    set(table) {
      if (!table) { this.props = null; return; }
      const props = new Props();
      const types = typesOf(this.ClassName);
      for (const [key, descriptor] of Object.entries(table)) {
        if (key === "Parent") { this.parent = descriptor?.value ?? undefined; continue; }
        props.set(key, descriptor?.value);
        if (descriptor?.type && !types.has(key)) types.set(key, descriptor.type);
      }
      this.props = props;
    },
    configurable: true
  },
  // Setting Parent (or Properties.Parent) changes only the link, as on
  // rbx-reader's instances; setProperty("Parent") also moves it between
  // the parents' Children.
  Parent: {
    get() { return this.parent; },
    set(parent) { this.parent = parent; },
    configurable: true
  },
  Name: { get() { return this.props?.get("Name"); }, configurable: true },
  // rbx-reader's decoded attributes: not used here (AttributesSerialize is decoded by attributes.mjs).
  Attributes: { get() { return undefined; }, set() {}, configurable: true },
  /** rbx-reader's setProperty, as rbx-reader-patch.mjs makes it, into the Props. */
  setProperty: {
    value(name, value, type) {
      if (name === "Parent") {
        if (type !== "Instance") throw new Error(`Property type mismatch: ${type} !== Instance`);
        const old = this.parent;
        if (old instanceof Instance) { const at = old.Children.indexOf(this); if (at !== -1) old.Children.splice(at, 1); }
        this.parent = value;
        if (value instanceof Instance) value.Children.push(this);
        return;
      }
      if (NO_VALUE.has(type) || DROPPED.has(name)) return;
      if (type === "string" && typeof value === "string" && !binaryProperty(this.ClassName, name)) value = utf8Text(value);
      value = shared(value);
      if (!type) {
        if (typeof value === "boolean") type = "bool";
        else if (value instanceof Instance) type = "Instance";
        else throw new TypeError("You need to specify property type since it cannot be inferred");
      }
      if (name === ATTRIBUTES_RAW && pendingAttributes) { pendingAttributes.set(this, value); return; }
      const types = typesOf(this.ClassName);
      const known = types.get(name);
      if (known === undefined) types.set(name, type);
      else if (known !== type && this.props.has(name)) throw new Error(`Property type mismatch: ${type} !== ${known}`);
      this.props.set(name, value);
    },
    writable: true, configurable: true
  }
});

function finishRead(instances) {
  for (const [instance, value] of pendingAttributes) {
    instance.props.set(ATTRIBUTES, value);
    const types = typesOf(instance.ClassName);
    if (!types.has(ATTRIBUTES)) types.set(ATTRIBUTES, "string");
  }
  void instances;
}

// ---- binary files ------------------------------------------------------------

/** Reads a binary place file's chunks in order: onChunk(name, data) with data decompressed (valid until the next call). */
class ChunkFile {
  constructor(path) {
    this.fd = openSync(path, "r");
    this.size = fstatSync(this.fd).size;
    this.at = 32;
    this.head = Buffer.alloc(16);
    this.input = Buffer.allocUnsafeSlow(1 << 20);
    // The decompressed chunk: always at offset 0 of its ArrayBuffer (rbx-reader's
    // ByteReader ignores a view's offset).
    this.scratch = new ArrayBuffer(1 << 20);
  }
  header() {
    const head = Buffer.alloc(32);
    readSync(this.fd, head, 0, 32, 0);
    return head;
  }
  rewind() { this.at = 32; }
  /** The next chunk's name and sizes, or null at the end. */
  next() {
    if (this.at + 16 > this.size) return null;
    readSync(this.fd, this.head, 0, 16, this.at);
    const name = this.head.toString("latin1", 0, 4);
    const compressed = this.head.readUInt32LE(4), size = this.head.readUInt32LE(8);
    const start = this.at + 16;
    this.at = start + (compressed || size);
    return { name, compressed, size, start };
  }
  /** The chunk's data, decompressed into the scratch buffer. */
  data(chunk) {
    const { compressed, size, start } = chunk;
    const length = compressed || size;
    if (this.input.length < length) this.input = Buffer.allocUnsafeSlow(Math.max(length, this.input.length * 2));
    readSync(this.fd, this.input, 0, length, start);
    const raw = this.input.subarray(0, length);
    if (this.scratch.byteLength < size) this.scratch = new ArrayBuffer(Math.max(size, this.scratch.byteLength * 2));
    const out = Buffer.from(this.scratch, 0, size);
    if (!compressed) raw.copy(out);
    else if (raw.readUInt32BE(0) === 0x28b52ffd) zstdDecompressSync(raw).copy(out);
    else lz4Block(raw, size, Buffer.from(this.scratch, 0, this.scratch.byteLength));
    return out;
  }
  close() { closeSync(this.fd); }
}

/** Data that rbx-reader's ByteReader reads correctly: a Buffer at offset 0 of its own ArrayBuffer. */
function ownBytes(buffer) {
  if (buffer.byteOffset === 0) return buffer;
  return Buffer.from(Uint8Array.from(buffer).buffer);
}

/**
 * The packing plan (packed-storage.mjs planPacking) from the file's INST and
 * PRNT chunks alone: they are copied, uncompressed, into a small file image
 * of their own (GOATED(ECH): 17 MB instead of the 38 MB file and its copy).
 */
function planFromFile(file) {
  const parts = [MAGIC, Buffer.alloc(24)];
  file.rewind();
  for (let chunk; (chunk = file.next());) {
    if (chunk.name === "END\0") break;
    if (chunk.name !== "INST" && chunk.name !== "PRNT") continue;
    const data = file.data(chunk);
    const head = Buffer.alloc(16);
    head.write(chunk.name, 0, "latin1");
    head.writeUInt32LE(0, 4); head.writeUInt32LE(data.length, 8);
    parts.push(head, Buffer.from(data));
  }
  const end = Buffer.alloc(16); end.write("END\0", 0, "latin1");
  parts.push(end);
  const image = Buffer.concat(parts);
  const readChunk = (buffer, at) => { const size = buffer.readUInt32LE(at + 8); return { data: buffer.subarray(at + 16, at + 16 + size), end: at + 16 + size }; };
  return planPacking(image, { readChunk });
}

function readBinary(path, { pack = false } = {}) {
  const file = new ChunkFile(path);
  try {
    let plan = null;
    if (pack) { try { plan = planFromFile(file); } catch (error) { console.log(`[place] not packed: ${error.message}`); } }
    file.rewind();
    // What rbx-reader's parser keeps while it reads (its property reader uses it as is).
    const parser = { result: [], instances: [], groups: [], sharedStrings: [], meta: {}, arrays: [], arrayIndex: 0 };
    for (let i = 0; i < 6; i++) parser.arrays.push(new Array(256));
    const counts = new Map(); // group id -> instance count
    withPacking(plan, () => {
      for (let chunk; (chunk = file.next());) {
        if (chunk.name === "END\0") break;
        const data = file.data(chunk);
        parser.arrayIndex = 0;
        switch (chunk.name) {
          case "INST": {
            const groupId = data.readUInt32LE(0), n = data.readUInt32LE(4);
            const className = data.toString("latin1", 8, 8 + n);
            const count = data.readUInt32LE(8 + n + 1);
            const group = parser.groups[groupId] = { ClassName: className, Objects: [] };
            counts.set(groupId, count);
            let ref = 0;
            for (let i = 0, at = 8 + n + 5; i < count; i++) {
              const v = ((data[at + i] << 24) | (data[at + count + i] << 16) | (data[at + 2 * count + i] << 8) | data[at + 3 * count + i]) >>> 0;
              ref += (v >>> 1) ^ -(v & 1);
              let instance = plan?.stubFor(ref, groupId) ?? null;
              if (!instance) {
                instance = new PlaceInstance(className);
                const blob = plan?.roots.get(ref);
                if (blob !== undefined) plan.rootInstances.set(instance, blob);
              }
              group.Objects.push(parser.instances[ref] = instance);
            }
            break;
          }
          case "PROP": {
            const upgraded = upgradeChunk(data, counts.get(data.readUInt32LE(0)));
            BinaryParser.parsePROP(parser, new ByteReader(upgraded ? ownBytes(upgraded) : data));
            break;
          }
          case "PRNT": {
            const count = data.readUInt32LE(1);
            let child = 0, parent = 0;
            for (let i = 0; i < count; i++) {
              child += zigzag(data, 5, count, i);
              parent += zigzag(data, 5 + 4 * count, count, i);
              const object = parser.instances[child];
              if (parent === -1) parser.result.push(object);
              else object?.setProperty("Parent", parser.instances[parent], "Instance");
            }
            break;
          }
          case "SSTR": BinaryParser.parseSSTR(parser, new ByteReader(data)); break;
          default: break; // META, SIGN
        }
      }
    });
    const packed = plan ? plan.finish() : null;
    return { result: parser.result, instances: parser.instances, packed };
  } finally {
    file.close();
  }
}

function zigzag(data, at, count, i) {
  const v = ((data[at + i] << 24) | (data[at + count + i] << 16) | (data[at + 2 * count + i] << 8) | data[at + 3 * count + i]) >>> 0;
  return (v >>> 1) ^ -(v & 1);
}

// ---- XML files -----------------------------------------------------------------

// rbx-reader turns the file's bytes into text one byte per character and
// escapes it before its DOM parser sees it (XmlParser.escapeXml); strings are
// unescaped afterwards (unescapeXml). The same steps here, so values match.
const escapeXml = (text) => text.replace(/&amp;/g, "&amp;&amp;").replace(/&#((?!0?0?38;)\d{1,4}|(?!0?0?26;)x[0-9a-fA-F]{1,4});/g, "&amp;#$1;");
function unescapeXml(value) {
  if (value.startsWith("<![CDATA[")) return value; // never reached through a DOM's text (kept for parity)
  return value.replace(/(?<!&)((?:&{2})*)&#(\d{1,4}|x[0-9a-fA-F]{1,4});/g, (_, prefix, inner) => {
    const byte = inner[0] === "x" ? parseInt(inner.slice(1), 16) : parseInt(inner, 10);
    return `${prefix}${String.fromCharCode(byte)}`;
  }).replace(/&&/g, "&");
}
const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" };
function decodeEntities(text) {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const value = ENTITIES[name];
    if (value === undefined) throw new Error(`XML: unknown entity &${name};`);
    return value;
  });
}

// A small element tree, enough for Roblox's XML format: name, attributes,
// element children, and everything in document order (text and elements)
// for textContent.
class XmlElement {
  constructor(name, attributes) { this.name = name; this.attributes = attributes; this.children = []; this.order = []; }
  /** The DOM's textContent: all text (and CDATA) under the element, in order. */
  get textContent() {
    let out = "";
    const collect = (element) => { for (const part of element.order) { if (typeof part === "string") out += part; else collect(part); } };
    collect(this);
    return out;
  }
}

/**
 * Reads the (escaped) document text as a stream of events, as a strict XML
 * parser would: onStart(name, attributes, empty), onEnd(name), onText(text)
 * (entities decoded) and onText for CDATA (as is). Throws on malformed XML.
 */
function scanXml(text, { onStart, onEnd, onText }) {
  // End-of-line handling: \r\n and \r become \n (XML 1.0, 2.11).
  text = text.replace(/\r\n?/g, "\n");
  const n = text.length;
  const open = [];
  let seenRoot = false, i = 0;
  const outside = (chunk) => { if (chunk.trim()) throw new Error("XML: text outside the document element"); };
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt === -1) { if (open.length) throw new Error("XML: unexpected end"); outside(text.slice(i)); break; }
    if (lt > i) { const chunk = text.slice(i, lt); if (open.length) onText(decodeEntities(chunk)); else outside(chunk); }
    if (text.startsWith("<!--", lt)) { const end = text.indexOf("-->", lt + 4); if (end < 0) throw new Error("XML: unclosed comment"); i = end + 3; continue; }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9); if (end < 0) throw new Error("XML: unclosed CDATA");
      if (!open.length) throw new Error("XML: CDATA outside the document element");
      onText(text.slice(lt + 9, end)); i = end + 3; continue;
    }
    if (text.startsWith("<?", lt)) { const end = text.indexOf("?>", lt + 2); if (end < 0) throw new Error("XML: unclosed processing instruction"); i = end + 2; continue; }
    if (text.startsWith("<!", lt)) { const end = text.indexOf(">", lt + 2); if (end < 0) throw new Error("XML: unclosed declaration"); i = end + 1; continue; }
    if (text[lt + 1] === "/") {
      const end = text.indexOf(">", lt + 2); if (end < 0) throw new Error("XML: unclosed end tag");
      const name = text.slice(lt + 2, end).trim();
      const top = open.pop();
      if (top !== name) throw new Error(`XML: </${name}> does not close <${top}>`);
      onEnd(name);
      i = end + 1;
      continue;
    }
    // A start tag: name, attributes, then / or >.
    let j = lt + 1;
    while (j < n && !SEPARATOR.test(text[j])) j++;
    const name = text.slice(lt + 1, j);
    if (!name) throw new Error("XML: empty tag name");
    const attributes = {};
    for (;;) {
      while (j < n && SPACE.test(text[j])) j++;
      if (j >= n) throw new Error("XML: unclosed start tag");
      if (text[j] === ">" || text[j] === "/") break;
      let k = j;
      while (k < n && !ATTRIBUTE_END.test(text[k])) k++;
      const attr = text.slice(j, k);
      while (k < n && SPACE.test(text[k])) k++;
      if (text[k] !== "=") throw new Error(`XML: attribute ${attr} without a value`);
      k++;
      while (k < n && SPACE.test(text[k])) k++;
      const quote = text[k];
      if (quote !== "\"" && quote !== "'") throw new Error("XML: unquoted attribute");
      const close = text.indexOf(quote, k + 1);
      if (close < 0) throw new Error("XML: unclosed attribute");
      // Attribute-value normalization: tabs and newlines become spaces.
      attributes[attr] = decodeEntities(text.slice(k + 1, close).replace(/[\t\n]/g, " "));
      j = close + 1;
    }
    if (!open.length) { if (seenRoot) throw new Error("XML: more than one document element"); seenRoot = true; }
    const empty = text[j] === "/";
    if (empty && text[j + 1] !== ">") throw new Error("XML: bad empty tag");
    onStart(name, attributes, empty);
    if (empty) onEnd(name); else open.push(name);
    i = empty ? j + 2 : j + 1;
  }
  if (open.length) throw new Error(`XML: <${open[open.length - 1]}> is not closed`);
  if (!seenRoot) throw new Error("XML: no document element");
}
const SEPARATOR = /[\s/>]/, SPACE = /\s/, ATTRIBUTE_END = /[\s=/>]/;

const CFRAME = ["X", "Y", "Z", "R00", "R01", "R02", "R10", "R11", "R12", "R20", "R21", "R22"];
const VECTOR3 = ["X", "Y", "Z"], VECTOR2 = ["X", "Y"];

// rbx-reader XmlParser.parseProperties, on this tree.
function xmlProperties(state, instance, target) {
  for (let propNode of target.children) {
    const name = propNode.attributes.name;
    if (name === undefined) throw new Error("XML: a property without a name");
    const value = propNode.textContent;
    switch (propNode.name.toLowerCase()) {
      case "content": case "string": case "protectedstring": case "binarystring":
        instance.setProperty(name, unescapeXml(value.trim()), "string"); break;
      case "double": instance.setProperty(name, +value, "double"); break;
      case "float": instance.setProperty(name, +value, "float"); break;
      case "int": instance.setProperty(name, +value, "int"); break;
      case "int64": instance.setProperty(name, value, "int64"); break;
      case "bool": instance.setProperty(name, value.toLowerCase() === "true", "bool"); break;
      case "token": instance.setProperty(name, +value, "Enum"); break;
      case "color3": case "color3uint8":
        instance.setProperty(name, [(+value >>> 16 & 255) / 255, (+value >>> 8 & 255) / 255, (+value & 255) / 255], "Color3"); break;
      case "optionalcoordinateframe": {
        const cframeNode = propNode.children.find((x) => x.name.toLowerCase() === "cframe");
        if (!cframeNode) break;
        propNode = cframeNode;
      }
      // falls through
      case "coordinateframe": {
        const cframe = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
        for (const x of propNode.children) { const at = CFRAME.indexOf(x.name.toUpperCase()); if (at !== -1) cframe[at] = +x.textContent; }
        instance.setProperty(name, cframe, "CFrame"); break;
      }
      case "vector2": {
        const v = [0, 0];
        for (const x of propNode.children) { const at = VECTOR2.indexOf(x.name.toUpperCase()); if (at !== -1) v[at] = +x.textContent; }
        instance.setProperty(name, v, "Vector2"); break;
      }
      case "vector3": {
        const v = [0, 0, 0];
        for (const x of propNode.children) { const at = VECTOR3.indexOf(x.name.toUpperCase()); if (at !== -1) v[at] = +x.textContent; }
        instance.setProperty(name, v, "Vector3"); break;
      }
      case "udim2": {
        const u = [[0, 0], [0, 0]];
        for (const x of propNode.children) {
          const key = x.name.toUpperCase();
          if (key === "XS") u[0][0] = +x.textContent;
          else if (key === "XO") u[0][1] = +x.textContent;
          else if (key === "YS") u[1][0] = +x.textContent;
          else if (key === "YO") u[0][1] = +x.textContent; // (rbx-reader's own slip, kept)
        }
        instance.setProperty(name, u, "UDim2"); break;
      }
      case "physicalproperties": {
        const props = { CustomPhysics: false, Density: null, Friction: null, Elasticity: null, FrictionWeight: null, ElasticityWeight: null };
        for (const x of propNode.children) if (x.name in props) props[x.name] = x.name === "CustomPhysics" ? x.textContent.toLowerCase() === "true" : +x.textContent;
        instance.setProperty(name, props, "PhysicalProperties"); break;
      }
      case "ref": {
        const target = state.refs.get(value) ?? null;
        if (!target && value.toLowerCase() !== "null") state.refWait.push({ instance, name, id: value });
        instance.setProperty(name, target, "Instance"); break;
      }
      case "sharedstring": {
        // Filled in once the file's shared strings are read (readXml).
        state.sharedWait.push({ instance, name, md5: value.trim() });
        instance.setProperty(name, null, "SharedString"); break;
      }
      case "uniqueid": instance.setProperty(name, value.trim(), "UniqueId"); break;
      default: break; // colorsequence, numberrange, numbersequence, and types rbx-reader does not read
    }
  }
}

// window.atob as rbx-reader's DOM gives it (base64 with ASCII whitespace), as a binary string.
function atob(text) {
  const clean = text.replace(/[\t\n\f\r ]/g, "");
  if (clean.length % 4 === 1 || /[^A-Za-z0-9+/=]/.test(clean) || /=[^=]/.test(clean)) throw new Error("atob: invalid base64");
  return Buffer.from(clean, "base64").toString("latin1");
}

/**
 * rbx-reader's XmlParser, streaming: items are made as their tags are read,
 * and only one <Properties> block at a time is held as elements. Shared
 * strings (rbx-reader reads them before the items; files keep them at the
 * end) are filled in afterwards, in place.
 */
function readXml(bytes) {
  const text = escapeXml(bytes.toString("latin1"));
  const state = { refs: new Map(), refWait: [], sharedStrings: new Map(), sharedWait: [] };
  const result = [];
  // One frame per open element: what it is to the reader.
  const frames = [{ kind: "start" }];
  let capture = null; // elements of the <Properties> or <SharedStrings> block being read
  let sharedStringsSeen = false;
  scanXml(text, {
    onStart(name, attributes) {
      const parent = frames[frames.length - 1];
      if (capture) {
        const element = new XmlElement(name, attributes);
        const top = capture[capture.length - 1];
        top.children.push(element); top.order.push(element);
        capture.push(element);
        frames.push({ kind: "capture" });
        return;
      }
      if (parent.kind === "start") { frames.push({ kind: "document" }); return; }
      if (name === "Item" && (parent.kind === "document" || parent.kind === "item")) {
        const instance = new PlaceInstance(attributes.class ?? "");
        const referent = attributes.referent;
        if (referent) {
          state.refs.set(referent, instance);
          // As rbx-reader does it (removing from the list it walks): of two
          // waits in a row for the same object, the second is skipped and
          // keeps null (Crossroads: 2 welds' Part1, 7 models' PrimaryPart).
          for (let k = 0; k < state.refWait.length; k++) {
            const wait = state.refWait[k];
            if (wait.id !== referent) continue;
            state.refWait.splice(k, 1);
            wait.instance.setProperty(wait.name, instance, "Instance");
          }
        }
        frames.push({ kind: "item", instance });
        return;
      }
      if ((name === "Properties" && parent.kind === "item") || (name === "SharedStrings" && parent.kind === "document" && !sharedStringsSeen)) {
        if (name === "SharedStrings") sharedStringsSeen = true;
        capture = [new XmlElement(name, attributes)];
        frames.push({ kind: name === "Properties" ? "properties" : "sharedStrings", instance: parent.instance });
        return;
      }
      frames.push({ kind: "other" });
    },
    onEnd() {
      const frame = frames.pop();
      if (frame.kind === "capture") { capture.pop(); return; }
      if (frame.kind === "properties") { xmlProperties(state, frame.instance, capture[0]); capture = null; return; }
      if (frame.kind === "sharedStrings") {
        for (const child of capture[0].children) {
          if (child.name !== "SharedString") continue;
          const md5 = child.attributes.md5;
          let value;
          try { value = atob(child.textContent.trim()); } catch {}
          if (typeof md5 === "string" && typeof value === "string") state.sharedStrings.set(md5, value);
        }
        capture = null;
        return;
      }
      if (frame.kind === "item") {
        const parent = frames[frames.length - 1];
        if (parent.kind === "item") frame.instance.setProperty("Parent", parent.instance, "Instance");
        else result.push(frame.instance);
      }
    },
    onText(chunk) {
      if (capture) capture[capture.length - 1].order.push(chunk);
    }
  });
  for (const { instance, name, md5 } of state.sharedWait) {
    const value = state.sharedStrings.get(md5);
    if (value === undefined) throw new TypeError("Cannot read properties of undefined (reading 'value')");
    instance.props.set(name, internString(value));
  }
  return { result, instances: null, packed: null };
}

// ---- entry points ----------------------------------------------------------------

function withRead(fn) {
  const outerAttributes = pendingAttributes;
  pendingAttributes = new Map();
  try {
    const read = fn();
    finishRead(read.instances);
    return read;
  } finally {
    pendingAttributes = outerAttributes;
  }
}

/**
 * A place file: { result, packed } with PlaceInstances (see above), result
 * as rbx-binary.mjs parse() gives it (binary: the top-level instances; XML:
 * every instance). pack: ServerStorage stays packed (binary files).
 */
export function readPlace(path, { pack = false } = {}) {
  const fd = openSync(path, "r");
  const head = Buffer.alloc(8);
  try { readSync(fd, head, 0, 8, 0); } finally { closeSync(fd); }
  if (head.equals(MAGIC)) return withRead(() => readBinary(path, { pack }));
  // XML: the result list as rbx-reader gives it (every instance; place-source.mjs
  // resolves linked sources over it), packed storage being for binary files.
  return { ...readXmlModel(readFileSync(path)), packed: null };
}

/**
 * An XML model or place in memory, as rbx-reader's parseBuffer returns it
 * (rbx-binary.mjs parseBuffer uses this instead of rbx-reader's DOM-based
 * XML parser): result and instances are its getDescendants() list, which
 * repeats deeper descendants and adds them to their ancestors' Children,
 * exactly as there.
 */
export function readXmlModel(bytes) {
  const { result: roots } = withRead(() => readXml(bytes));
  const result = new InstanceRoot();
  for (const root of roots) result.push(root);
  const instances = result.getDescendants();
  return { result, instances };
}
