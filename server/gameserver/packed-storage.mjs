// ServerStorage kept packed.
//
// GOATED(ECH)'s place has 1.38 million objects; 1.33 million are in
// ServerStorage (anims: 942 KeyframeSequences with 666,000 Poses and 500,000
// IntValues; Morphs: 46,000). Parsed into objects they cost the server 4.9 GB
// while loading and 2.7 GB after, yet its scripts only look an animation or
// a morph up by name and clone it.
//
// So the objects under ServerStorage are never parsed into objects. While
// rbx-reader reads the file (rbx-binary.mjs parse with { pack: true }), each
// of them gets a stub that writes its properties into a compressed "blob":
//  - containers are ServerStorage itself, every KeyframeSequence, and any
//    other object with CONTAINER_MIN or more descendants (not inside a
//    KeyframeSequence);
//  - a container's blob holds the objects under it down to the containers
//    nested in it: those are in the blob themselves (their name, class and
//    properties), what is under them is in their own blob.
// The server's DataModel (server-runtime.mjs) has a node for ServerStorage
// whose children are packed: the first time something asks for them
// (GetChildren, FindFirstChild, WaitForChild, indexing, a new child) the
// blob becomes nodes, one level of containers at a time. Cloning a packed
// container decodes a new copy from its blob and leaves the original packed
// (the animation handler clones the KeyframeSequence it plays, the morph
// handler a morph). A recursive FindFirstChild skips containers whose blobs
// have no object of that name, CollectionService those without the tag.
//
// Values are kept exactly as rbx-reader (with rbx-reader-patch.mjs) gives
// them, except UniqueId and HistoryId, which nothing reads and which are 16
// random bytes per object (40 MB here). References between objects become
// PackedRef (blob, index) values, which ServerDataModel.resolve() turns into
// nodes, unpacking what they point into when first used.
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import instanceModule from "rbx-reader/dist/Instance.js";
import { utf8Text, binaryProperty, BinaryParser } from "./rbx-reader-patch.mjs";
import { unionMeshFiles, unionMesh } from "./unions.mjs";
import { internString, internVector } from "./intern.mjs";
import { StoredBytes, spill, bytesOf } from "./spill.mjs";

const { Instance } = instanceModule;

export const PACKED_SERVICES = new Set(["ServerStorage"]);
const CONTAINER_MIN = Number(process.env.PACK_CONTAINER_MIN || 64);
const DROPPED = new Set(["UniqueId", "HistoryId"]);
// Types rbx-reader reads no value for: it hands on whatever the chunk before
// left in its value array (Pose.Capabilities came out as another property's
// CFrame). Packed objects leave them out.
const NO_VALUE = new Set(["Unknown", "Vector2int16", "Quaternion", "Vector3int16"]);
const ATTRIBUTES = "AttributesSerialize", ATTRIBUTES_RAW = "AttributesSerializeRaw";
const UNION_CLASSES = new Set(["UnionOperation", "NegateOperation", "IntersectOperation", "PartOperation"]);
// The property types PackPlan.readColumn reads itself, by type byte, with the
// type name rbx-reader gives them (Color3uint8 values are typed Color3).
const FAST_TYPES = { 0x01: "string", 0x02: "bool", 0x03: "int", 0x04: "float", 0x05: "double", 0x0b: "BrickColor",
  0x0e: "Vector3", 0x10: "CFrame", 0x12: "Enum", 0x13: "Instance", 0x1a: "Color3", 0x1b: "int64" };
const FACES = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
// rbx-reader's int64 to text (two's complement, interleaved big-endian bytes).
function int64Text(bytes, at, i, count) {
  let byte0 = bytes[at + i] * 256 ** 3 + bytes[at + i + count] * 256 ** 2 + bytes[at + i + count * 2] * 256 + bytes[at + i + count * 3];
  let byte1 = bytes[at + i + count * 4] * 256 ** 3 + bytes[at + i + count * 5] * 256 ** 2 + bytes[at + i + count * 6] * 256 + bytes[at + i + count * 7];
  const neg = byte1 % 2;
  byte1 = (byte0 % 2) * 2 ** 31 + (byte1 + neg) / 2;
  byte0 = Math.floor(byte0 / 2);
  if (byte0 < 2097152) {
    const value = byte0 * 256 ** 4 + byte1;
    return String(neg ? -value : value);
  }
  let result = "";
  while (byte1 || byte0) {
    const cur0 = byte0, res0 = cur0 % 10;
    byte0 = (cur0 - res0) / 10;
    const cur1 = byte1 + res0 * 256 ** 4, res1 = cur1 % 10;
    byte1 = (cur1 - res1) / 10;
    result = res1 + result;
  }
  return (neg ? "-" : "") + (result || "0");
}
const SHARED_BINARY = new Set(["PhysicalConfigData", "MeshData2", "AeroMeshData"]);

/** A reference to an object in a blob: blob id and its index there. */
export class PackedRef {
  constructor(blob, local) { this.blob = blob; this.local = local; }
}

// An object under ServerStorage while the file is read: what rbx-reader
// sets on it goes into its blob. It is also the reference other objects of
// the file hold to it (a PackedRef).
class Stub extends PackedRef {
  constructor(blob, local, group) { super(blob, local); this.group = group; }
  setProperty(name, value, type) { active?.write(this, name, value, type); }
}

// ---- the file's structure (before rbx-reader reads it) ----------------------

function interleavedInt32(data, at, count) {
  const out = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const v = ((data[at + i] << 24) | (data[at + count + i] << 16) | (data[at + 2 * count + i] << 8) | data[at + 3 * count + i]) >>> 0;
    out[i] = (v >>> 1) ^ -(v & 1);
  }
  return out;
}

/**
 * Which objects of the file are packed, into which blobs, from its INST and
 * PRNT chunks. null when nothing is (no ServerStorage, or not a binary file).
 * readChunk(buffer, at) -> { data, end } (rbx-binary.mjs chunkData).
 */
export function planPacking(buffer, { readChunk, services = PACKED_SERVICES, containerMin = CONTAINER_MIN } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32 || buffer.toString("latin1", 0, 8) !== "<roblox!") return null;
  const groups = [];
  let prnt = null, maxRef = -1, at = 32;
  while (at + 16 <= buffer.length) {
    const name = buffer.toString("latin1", at, at + 4);
    if (name === "END\0") break;
    if (name === "INST" || name === "PRNT") {
      const { data, end } = readChunk(buffer, at);
      if (name === "INST") {
        const id = data.readUInt32LE(0), n = data.readUInt32LE(4);
        const className = data.toString("latin1", 8, 8 + n);
        const count = data.readUInt32LE(8 + n + 1);
        const refs = interleavedInt32(data, 8 + n + 5, count);
        for (let i = 1; i < count; i++) refs[i] += refs[i - 1];
        if (count && refs[count - 1] > maxRef) maxRef = refs[count - 1];
        groups[id] = { className, refs };
      } else {
        const count = data.readUInt32LE(1);
        const child = interleavedInt32(data, 5, count), parent = interleavedInt32(data, 5 + 4 * count, count);
        for (let i = 1; i < count; i++) { child[i] += child[i - 1]; parent[i] += parent[i - 1]; }
        prnt = { child, parent };
      }
      at = end;
    } else at += 16 + (buffer.readUInt32LE(at + 4) || buffer.readUInt32LE(at + 8));
  }
  if (!prnt || maxRef < 0) return null;
  const N = maxRef + 1;
  const groupOf = new Int32Array(N).fill(-1);
  for (let g = 0; g < groups.length; g++) for (const ref of groups[g]?.refs ?? []) groupOf[ref] = g;
  const parentOf = new Int32Array(N).fill(-2);
  for (let i = 0; i < prnt.child.length; i++) if (prnt.child[i] >= 0 && prnt.child[i] < N) parentOf[prnt.child[i]] = prnt.parent[i];
  // The packed services: top-level objects of those classes.
  const roots = [];
  for (let ref = 0; ref < N; ref++) if (parentOf[ref] === -1 && groupOf[ref] >= 0 && services.has(groups[groupOf[ref]].className)) roots.push(ref);
  if (!roots.length) return null;
  // Children in file order (PRNT order: the order rbx-reader gives them).
  const first = new Int32Array(N + 1);
  for (let i = 0; i < prnt.child.length; i++) { const p = prnt.parent[i]; if (p >= 0 && p < N) first[p + 1]++; }
  for (let i = 0; i < N; i++) first[i + 1] += first[i];
  const kids = new Int32Array(first[N]);
  const fill = first.slice(0, N);
  for (let i = 0; i < prnt.child.length; i++) { const p = prnt.parent[i]; if (p >= 0 && p < N) kids[fill[p]++] = prnt.child[i]; }
  // Everything under the roots, parents before children.
  const order = [...roots];
  const packed = new Uint8Array(N);
  for (const r of roots) packed[r] = 1;
  for (let k = 0; k < order.length; k++) {
    const n = order[k];
    for (let j = first[n]; j < first[n + 1]; j++) { const c = kids[j]; if (!packed[c] && groupOf[c] >= 0) { packed[c] = 1; order.push(c); } }
  }
  const descendants = new Int32Array(N);
  for (let k = order.length - 1; k > 0; k--) { const n = order[k]; descendants[parentOf[n]] += descendants[n] + 1; }
  const isKS = (ref) => groups[groupOf[ref]].className === "KeyframeSequence";
  const inSequence = new Uint8Array(N);
  const blobOwned = new Int32Array(N).fill(-1); // container -> the blob of what is under it
  const blobOf = new Int32Array(N).fill(-1); // packed object -> the blob it is in
  const blobs = [];
  const newBlob = (owner) => { blobs.push({ id: blobs.length, owner, count: 0, runs: [], names: new Set(), tags: null, nested: [], writer: null, segProp: -1, segNext: -1, segAt: 0, segCount: 0 }); return blobs.length - 1; };
  for (const r of roots) blobOwned[r] = newBlob(r);
  for (let k = 0; k < order.length; k++) {
    const n = order[k];
    for (let j = first[n]; j < first[n + 1]; j++) {
      const c = kids[j];
      if (!packed[c] || blobOf[c] >= 0) continue;
      blobOf[c] = blobOwned[n] >= 0 ? blobOwned[n] : blobOf[n];
      inSequence[c] = inSequence[n] || isKS(n) ? 1 : 0;
      if (descendants[c] > 0 && !inSequence[c] && (isKS(c) || descendants[c] >= containerMin)) {
        blobOwned[c] = newBlob(c);
        blobs[blobOf[c]].nested.push(blobOwned[c]);
      }
    }
  }
  // Each blob's objects, numbered by class (the order rbx-reader sets their
  // properties in, so a property's values for one blob are one run).
  const localOf = new Int32Array(N).fill(-1);
  for (let g = 0; g < groups.length; g++) {
    for (const ref of groups[g]?.refs ?? []) {
      const b = blobOf[ref];
      if (b < 0) continue;
      const blob = blobs[b];
      localOf[ref] = blob.count++;
      const run = blob.runs[blob.runs.length - 1];
      if (run && run[0] === g) run[1]++; else blob.runs.push([g, 1]);
    }
  }
  for (const blob of blobs) { blob.parent = new Int32Array(blob.count); blob.nestedAt = new Int32Array(blob.count).fill(-1); blob.order = new Int32Array(blob.count); blob.ordered = 0; }
  for (let i = 0; i < prnt.child.length; i++) {
    const c = prnt.child[i];
    if (c < 0 || c >= N || blobOf[c] < 0) continue;
    const blob = blobs[blobOf[c]], local = localOf[c], p = prnt.parent[i];
    blob.parent[local] = p === blob.owner ? -1 : localOf[p];
    blob.nestedAt[local] = blobOwned[c];
    blob.order[blob.ordered++] = local;
  }
  for (const blob of blobs) {
    blob.ownerRef = parentOf[blob.owner] === -1 ? null : new PackedRef(blobOf[blob.owner], localOf[blob.owner]);
    blob.rootRef = parentOf[blob.owner] === -1 ? blob.owner : -1;
  }
  // Classes with packed objects: their property chunks are read straight
  // into the blobs (PackPlan.readColumn), without rbx-reader's values; whole:
  // all of their objects are packed.
  const whole = new Uint8Array(groups.length), some = new Uint8Array(groups.length);
  for (let g = 0; g < groups.length; g++) {
    const packed = groups[g]?.refs.filter((ref) => blobOf[ref] >= 0).length ?? 0;
    some[g] = packed > 0 ? 1 : 0;
    whole[g] = packed > 0 && packed === groups[g].refs.length ? 1 : 0;
  }
  return new PackPlan({ groups, blobs, blobOf, localOf, whole, some, roots: new Map(roots.map((r) => [r, blobOwned[r]])), objects: order.length - roots.length });
}

// ---- writing blobs while rbx-reader reads the file ---------------------------

// Pages for the blobs' raw bytes while the file is read, cut from 64 MB slabs:
// thousands of growing buffers of their own made the C heap keep 300 MB it
// could not give back after loading (fragments). Slabs this large are mapped
// and unmapped whole, and only the pages written to take memory.
const SLAB = 64 << 20;
class Slabs {
  constructor() { this.slab = null; this.used = 0; }
  take(n) {
    if (n > SLAB / 4) return Buffer.allocUnsafeSlow(n);
    if (!this.slab || this.used + n > SLAB) { this.slab = Buffer.allocUnsafeSlow(SLAB); this.used = 0; }
    const page = this.slab.subarray(this.used, this.used + n);
    this.used += n;
    return page;
  }
}

// Bytes written into pages (first 512 bytes, then larger, up to 1 MB each).
class Writer {
  constructor(slabs, size = 512) { this.slabs = slabs; this.pages = []; this.buf = slabs.take(size); this.pos = 0; this.length = 0; }
  ensure(n) {
    if (this.pos + n <= this.buf.length) return;
    this.pages.push(this.buf.subarray(0, this.pos));
    this.length += this.pos;
    this.buf = this.slabs.take(Math.max(n, Math.min(this.buf.length * 2, 1 << 20)));
    this.pos = 0;
  }
  /** All of it, copied into target (at least this.size bytes) from offset at. */
  copyTo(target, at) {
    for (const page of this.pages) { page.copy(target, at); at += page.length; }
    this.buf.copy(target, at, 0, this.pos);
    return at + this.pos;
  }
  get size() { return this.length + this.pos; }
  u8(v) { this.ensure(1); this.buf[this.pos++] = v; }
  varint(v) {
    this.ensure(5);
    v >>>= 0;
    while (v >= 0x80) { this.buf[this.pos++] = (v & 0x7f) | 0x80; v >>>= 7; }
    this.buf[this.pos++] = v;
  }
  f32(v) { this.ensure(4); this.buf.writeFloatLE(v, this.pos); this.pos += 4; }
  f64(v) { this.ensure(8); this.buf.writeDoubleLE(v, this.pos); this.pos += 8; }
  bytes(b) { this.ensure(b.length); this.buf.set(b, this.pos); this.pos += b.length; }
}

const T_UNDEF = 0, T_NULL = 1, T_FALSE = 2, T_TRUE = 3, T_INT = 4, T_F32 = 5, T_F64 = 6, T_EMPTY = 7, T_L1 = 8,
  T_U8 = 9, T_F32ARR = 10, T_ARR = 11, T_OBJ = 12, T_REF = 13, T_EXT = 14, T_BYTES = 15, T_BIGINT = 16;
const WIDE = /[^\x00-\xff]/;

function writeString(w, s) {
  const n = s.length;
  if (n === 0) { w.u8(T_EMPTY); return; }
  if (n <= 64) {
    w.ensure(6 + n);
    const start = w.pos;
    w.buf[w.pos++] = T_L1;
    w.varint(n);
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c > 255) { w.pos = start; return writeUtf8(w, s); }
      w.buf[w.pos++] = c;
    }
    return;
  }
  if (WIDE.test(s)) return writeUtf8(w, s);
  w.u8(T_L1); w.varint(n); w.ensure(n);
  w.pos += w.buf.write(s, w.pos, n, "latin1");
}
function writeUtf8(w, s) {
  const bytes = Buffer.from(s, "utf8");
  w.u8(T_U8); w.varint(bytes.length); w.bytes(bytes);
}

class PackPlan {
  constructor({ groups, blobs, blobOf, localOf, whole, some, roots, objects }) {
    Object.assign(this, { groups, blobs, blobOf, localOf, whole, some, roots, objects });
    this.rootInstances = new Map(); // rbx-reader instance of a packed service -> its blob id
    this.classTypes = new Map(); // className -> Map(property -> rbx-reader type)
    this.propNames = []; this.propIds = new Map();
    this.externals = []; this.externalIds = new Map(); // rbx-reader instances packed objects refer to
    this.unionPayloads = new Map(); // shared-string payloads of packed unions (their keys are prepared later)
    this.meshIds = new Set(); // asset ids of packed unions whose geometry is in the asset store
    this.lastGroup = -1; this.lastName = null;
    this.slabs = new Slabs();
    this.columnValues = []; this.columnX = []; this.columnY = []; this.columnZ = []; this.columnRotations = [];
  }

  /** The stub for a packed object (rbx-reader's INST chunk), or null. */
  stubFor(ref, group) {
    const b = ref < this.blobOf.length ? this.blobOf[ref] : -1;
    return b < 0 ? null : new Stub(b, this.localOf[ref], group);
  }

  #switchProperty(group, name, type) {
    const className = this.groups[group].className;
    const stored = name === ATTRIBUTES_RAW ? ATTRIBUTES : name;
    this.lastGroup = group; this.lastName = name; this.stored = stored;
    this.text = type === "string" && !binaryProperty(className, name);
    let types = this.classTypes.get(className);
    if (!types) this.classTypes.set(className, types = new Map([["ClassName", "string"], ["Name", "string"]]));
    if (!types.has(stored)) types.set(stored, type);
    let id = this.propIds.get(stored);
    if (id === undefined) { id = this.propNames.length; this.propNames.push(stored); this.propIds.set(stored, id); }
    this.propId = id;
    // Union shared strings, and a MeshPart's collision shape (its key is prepared too: unions.mjs).
    this.unionKind = UNION_CLASSES.has(className) ? (SHARED_BINARY.has(stored) ? 1 : stored === "AssetId" ? 2 : 0)
      : className === "MeshPart" && stored === "PhysicalConfigData" ? 1 : 0;
    this.wantsText = stored === "Name" || stored === "Tags" || this.unionKind !== 0;
  }

  write(stub, name, value, type) {
    if (name === "Parent" || DROPPED.has(name) || NO_VALUE.has(type)) return;
    if (stub.group !== this.lastGroup || name !== this.lastName) this.#switchProperty(stub.group, name, type);
    if (this.text && typeof value === "string") value = utf8Text(value);
    this.#value(this.#slot(stub), value);
    this.#noted(stub, value);
  }

  /** The writer of the stub's blob, positioned for its next value of the current property. */
  #slot(stub) {
    const blob = this.blobs[stub.blob];
    const w = (blob.writer ??= new Writer(this.slabs));
    if (blob.segProp !== this.propId || blob.segNext !== stub.local) {
      closeSegment(blob);
      w.varint(this.propId); w.varint(stub.local);
      w.ensure(4); blob.segPage = w.buf; blob.segAt = w.pos; w.pos += 4;
      blob.segProp = this.propId; blob.segNext = stub.local; blob.segCount = 0;
    }
    blob.segNext++; blob.segCount++;
    return w;
  }

  /** What the store keeps besides the value: names, tags, union data. */
  #noted(stub, value) {
    const blob = this.blobs[stub.blob];
    const stored = this.stored;
    if (stored === "Name") { if (typeof value === "string") blob.names.add(value); }
    else if (stored === "Tags") {
      if (typeof value === "string" && value) for (const tag of Buffer.from(value, "latin1").toString("utf8").split("\0")) if (tag) (blob.tags ??= new Set()).add(tag);
    } else if (this.unionKind === 1) { if (value && String(value).length) this.unionPayloads.set(String(value), true); }
    else if (this.unionKind === 2) { const id = /(\d{3,})/.exec(String(value ?? ""))?.[1]; if (id) this.meshIds.add(id); }
  }

  /**
   * A PROP chunk of a class with packed objects, read here instead of by
   * rbx-reader: the packed objects' values go straight into their blobs
   * without being made (GOATED(ECH): 19 million values, UniqueId and
   * HistoryId as 16 string concatenations each, gigabytes of garbage while
   * loading); the class's other objects get exactly the values rbx-reader
   * would give them. false: rbx-reader reads the chunk (other types).
   */
  readColumn(parser, chunk) {
    const start = chunk.GetIndex();
    const groupId = chunk.UInt32LE();
    const name = chunk.String(chunk.UInt32LE());
    const group = parser.groups[groupId];
    const type = chunk.GetRemaining() > 0 ? chunk.Byte() : -1;
    const fallback = () => { chunk.SetIndex(start); return false; };
    if (!this.some[groupId] || !group || type < 0 || name === "Parent" || name === ATTRIBUTES) return fallback();
    const whole = this.whole[groupId] === 1;
    const dropped = DROPPED.has(name);
    // Types rbx-reader gives no value: packed objects leave them out; a class
    // with other objects keeps rbx-reader's own handling for those.
    if (NO_VALUE.has(BinaryParser.DataTypes[type] ?? "Unknown")) return whole ? true : fallback();
    if (dropped && whole) return true;
    const typeName = type === 0x1f ? "UniqueId" : FAST_TYPES[type];
    if (!typeName || (dropped && type !== 0x1f)) return fallback();
    const objects = group.Objects, count = objects.length;
    this.#switchProperty(groupId, name, typeName);
    const values = this.columnValues;
    // One object's value: into its blob (packed), or set as rbx-reader would.
    const put = (i, value) => {
      const object = objects[i];
      if (object instanceof Stub) { this.#value(this.#slot(object), value); this.#noted(object, value); }
      else object.setProperty(name, Array.isArray(value) ? value.slice() : value, typeName);
    };
    switch (type) {
      case 0x01: { // string
        // One Buffer view of the chunk: a view per string (chunk.subarray
        // makes a whole ByteReader) was 1.5 GB of garbage for GOATED(ECH).
        const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
        for (let i = 0; i < count; i++) {
          const n = chunk.UInt32LE();
          const at = chunk.GetIndex();
          chunk.Jump(n);
          const object = objects[i];
          if (object instanceof Stub && !this.wantsText) {
            let plain = !this.text;
            if (!plain) { plain = true; for (let k = at; k < at + n; k++) if (bytes[k] > 0x7f) { plain = false; break; } }
            if (plain) {
              const w = this.#slot(object);
              if (n === 0) w.u8(T_EMPTY);
              else { w.u8(T_L1); w.varint(n); w.ensure(n); bytes.copy(w.buf, w.pos, at, at + n); w.pos += n; }
              continue;
            }
          }
          const raw = bytes.toString("latin1", at, at + n);
          if (!(object instanceof Stub)) { object.setProperty(name, raw, typeName); continue; }
          const value = this.text ? utf8Text(raw) : raw;
          this.#value(this.#slot(object), value);
          this.#noted(object, value);
        }
        return true;
      }
      case 0x02: // bool
        for (let i = 0; i < count; i++) {
          const value = chunk.Byte() !== 0;
          if (objects[i] instanceof Stub) this.#slot(objects[i]).u8(value ? T_TRUE : T_FALSE);
          else objects[i].setProperty(name, value, typeName);
        }
        return true;
      case 0x03: chunk.RBXInterleavedInt32(count, values); break;
      case 0x04: chunk.RBXInterleavedFloat(count, values); break;
      case 0x05: for (let i = 0; i < count; i++) values[i] = chunk.DoubleLE(); break;
      case 0x0b: case 0x12: chunk.RBXInterleavedUint32(count, values); break; // BrickColor, Enum
      case 0x0e: { // Vector3
        const x = chunk.RBXInterleavedFloat(count, this.columnX), y = chunk.RBXInterleavedFloat(count, this.columnY), z = chunk.RBXInterleavedFloat(count, this.columnZ);
        const v = [0, 0, 0];
        for (let i = 0; i < count; i++) { v[0] = x[i]; v[1] = y[i]; v[2] = z[i]; put(i, v); }
        return true;
      }
      case 0x10: { // CFrame: rotations first (an id, or 9 floats), then positions
        const rotations = this.columnRotations;
        while (rotations.length < count * 9) rotations.push(0);
        for (let i = 0; i < count; i++) {
          const id = chunk.Byte();
          if (id !== 0) {
            const right = FACES[Math.floor((id - 1) / 6)], up = FACES[Math.floor(id - 1) % 6];
            const back = [right[1] * up[2] - up[1] * right[2], right[2] * up[0] - up[2] * right[0], right[0] * up[1] - up[0] * right[1]];
            for (let k = 0; k < 3; k++) { rotations[i * 9 + k * 3] = right[k]; rotations[i * 9 + k * 3 + 1] = up[k]; rotations[i * 9 + k * 3 + 2] = back[k]; }
          } else for (let k = 0; k < 9; k++) rotations[i * 9 + k] = chunk.FloatLE();
        }
        const x = chunk.RBXInterleavedFloat(count, this.columnX), y = chunk.RBXInterleavedFloat(count, this.columnY), z = chunk.RBXInterleavedFloat(count, this.columnZ);
        const cf = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
        for (let i = 0; i < count; i++) {
          cf[0] = x[i]; cf[1] = y[i]; cf[2] = z[i];
          for (let k = 0; k < 9; k++) cf[3 + k] = rotations[i * 9 + k];
          put(i, cf);
        }
        return true;
      }
      case 0x13: { // Instance
        const ids = chunk.RBXInterleavedInt32(count, values);
        let ref = 0;
        for (let i = 0; i < count; i++) { ref += ids[i]; put(i, parser.instances[ref]); }
        return true;
      }
      case 0x1a: { // Color3uint8: 0..1 floats, as rbx-reader gives them
        const at = chunk.GetIndex();
        const v = [0, 0, 0];
        for (let i = 0; i < count; i++) { v[0] = chunk[at + i] / 255; v[1] = chunk[at + i + count] / 255; v[2] = chunk[at + i + count * 2] / 255; put(i, v); }
        chunk.Jump(count * 3);
        return true;
      }
      case 0x1b: { // int64, as rbx-reader's text
        const at = chunk.GetIndex();
        for (let i = 0; i < count; i++) put(i, int64Text(chunk, at, i, count));
        chunk.Jump(count * 8);
        return true;
      }
      case 0x1f: { // UniqueId: left out of packed objects; hex text for the others, as rbx-reader
        const at = chunk.GetIndex();
        for (let i = 0; i < count; i++) {
          const object = objects[i];
          if (object instanceof Stub) continue;
          let text = "";
          for (let j = 0; j < 16; j++) text += ("0" + chunk[at + j * count + i].toString(16)).slice(-2);
          object.setProperty(name, text, typeName);
        }
        chunk.Jump(count * 16);
        return true;
      }
      default: return fallback();
    }
    for (let i = 0; i < count; i++) put(i, values[i]);
    return true;
  }

  #value(w, v) {
    switch (typeof v) {
      case "string": writeString(w, v); return;
      case "number":
        if (Number.isInteger(v) && v >= -0x40000000 && v < 0x40000000 && !Object.is(v, -0)) { w.u8(T_INT); w.varint((v << 1) ^ (v >> 31)); }
        else if (Math.fround(v) === v) { w.u8(T_F32); w.f32(v); }
        else { w.u8(T_F64); w.f64(v); }
        return;
      case "boolean": w.u8(v ? T_TRUE : T_FALSE); return;
      case "undefined": w.u8(T_UNDEF); return;
      case "bigint": w.u8(T_BIGINT); writeString(w, String(v)); return;
      default: break;
    }
    if (v === null) { w.u8(T_NULL); return; }
    if (v instanceof PackedRef) { w.u8(T_REF); w.varint(v.blob); w.varint(v.local); return; }
    if (Array.isArray(v)) {
      let f32 = v.length > 0;
      for (let i = 0; f32 && i < v.length; i++) f32 = typeof v[i] === "number" && Math.fround(v[i]) === v[i];
      w.u8(f32 ? T_F32ARR : T_ARR); w.varint(v.length);
      for (let i = 0; i < v.length; i++) { if (f32) w.f32(v[i]); else this.#value(w, v[i]); }
      return;
    }
    if (v instanceof Instance) {
      let id = this.externalIds.get(v);
      if (id === undefined) { id = this.externals.length; this.externals.push(v); this.externalIds.set(v, id); }
      w.u8(T_EXT); w.varint(id); return;
    }
    if (v instanceof Uint8Array) { w.u8(T_BYTES); w.varint(v.length); w.bytes(v); return; }
    const keys = Object.keys(v);
    w.u8(T_OBJ); w.varint(keys.length);
    for (const key of keys) { writeString(w, key); this.#value(w, v[key]); }
  }

  /** After the parse: the blobs, compressed (a PackedStore). */
  finish() {
    const arena = new Arena();
    // The compressed blobs stay on disk (K.5, spill.mjs; GOATED(ECH): 38 MB);
    // without a spill file, in memory blocks.
    const keepBlob = (bytes) => { const stored = spill(bytes, 0); return stored instanceof StoredBytes ? stored : arena.keep(bytes); };
    const blobs = [];
    let raw = 0, scratch = null, sinceCollect = 0;
    for (const blob of this.blobs) {
      closeSegment(blob);
      const head = new Writer(this.slabs, 64 + blob.count * 3);
      head.varint(blob.count);
      head.varint(blob.runs.length);
      for (const [g, n] of blob.runs) { head.varint(g); head.varint(n); }
      for (let i = 0; i < blob.count; i++) { head.varint(blob.parent[i] + 1); head.varint(blob.nestedAt[i] + 1); }
      head.varint(blob.ordered);
      for (let i = 0; i < blob.ordered; i++) head.varint(blob.order[i]);
      const size = head.size + (blob.writer?.size ?? 0);
      if (!scratch || scratch.length < size) scratch = Buffer.allocUnsafeSlow(Math.max(size, 4 << 20));
      let at = head.copyTo(scratch, 0);
      if (blob.writer) at = blob.writer.copyTo(scratch, at);
      raw += at;
      // Each zstdCompressSync leaves its compressor's native memory (a few
      // hundred KB, more for large blobs) until its handle is collected,
      // which a big heap rarely does in time: GOATED(ECH)'s 1,128 blobs
      // added 430 MB here. A young-generation collection every 16 blobs or
      // 16 MB lets it go (node --expose-gc, as game servers run).
      sinceCollect += at + (1 << 20);
      if (sinceCollect > 16 << 20 && typeof globalThis.gc === "function") { sinceCollect = 0; globalThis.gc({ type: "minor" }); }
      blobs.push({
        id: blob.id, count: blob.count, data: keepBlob(zstdCompressSync(scratch.subarray(0, at))), raw: at,
        owner: blob.ownerRef, // PackedRef of the container, or null for a packed service
        names: [...blob.names], tags: blob.tags ? [...blob.tags] : null, nested: blob.nested, nodes: null
      });
      blob.writer = null; blob.parent = blob.nestedAt = blob.order = null; blob.names = null;
    }
    this.slabs = null;
    const store = new PackedStore({
      blobs, raw, objects: this.objects, classNames: this.groups.map((g) => g?.className ?? "Folder"), propNames: this.propNames,
      classTypes: this.classTypes, externals: this.externals, rootInstances: this.rootInstances,
      unionPayloads: [...this.unionPayloads.keys()].map((s) => Buffer.from(s, "latin1")),
      meshFiles: this.meshIds.size ? unionMeshFiles([...this.meshIds]) : new Map()
    });
    this.blobs = null; this.blobOf = null; this.localOf = null;
    return store;
  }
}

function closeSegment(blob) {
  if (blob.segProp < 0) return;
  blob.segPage.writeUInt32LE(blob.segCount, blob.segAt);
  blob.segPage = null;
  blob.segProp = -1;
}

// Compressed blobs copied into slab-sized blocks (only what is written takes
// memory): zlib's sync results are views into 16 KB+ buffers, which would
// keep 16 KB alive per small blob.
class Arena {
  constructor() { this.block = null; this.used = 0; }
  keep(bytes) {
    if (bytes.length > 4 << 20) return Buffer.from(bytes);
    if (!this.block || this.used + bytes.length > this.block.length) { this.block = Buffer.allocUnsafeSlow(SLAB); this.used = 0; }
    const copy = this.block.subarray(this.used, this.used + bytes.length);
    bytes.copy(copy);
    this.used += bytes.length;
    return copy;
  }
}

// ---- rbx-reader hook ---------------------------------------------------------

let active = null;
if (BinaryParser && !BinaryParser.__packing) {
  const parseINST = BinaryParser.parseINST;
  BinaryParser.parseINST = function (parser, chunk) {
    if (!active) return parseINST.call(this, parser, chunk);
    // rbx-reader's parseINST, with stubs for packed objects.
    const groupId = chunk.UInt32LE();
    const className = chunk.String(chunk.UInt32LE());
    chunk.Byte();
    const count = chunk.UInt32LE();
    const ids = chunk.RBXInterleavedInt32(count, parser.arrays[parser.arrayIndex++]);
    const group = parser.groups[groupId] = { ClassName: className, Objects: [] };
    let ref = 0;
    for (let i = 0; i < count; i++) {
      ref += ids[i];
      let instance = active.stubFor(ref, groupId);
      if (!instance) {
        instance = Instance.new(className);
        const blob = active.roots.get(ref);
        if (blob !== undefined) active.rootInstances.set(instance, blob);
      }
      group.Objects.push(parser.instances[ref] = instance);
    }
  };
  const parsePROP = BinaryParser.parsePROP;
  BinaryParser.parsePROP = function (parser, chunk) {
    if (!active?.readColumn(parser, chunk)) return parsePROP.call(this, parser, chunk);
  };
  Object.defineProperty(BinaryParser, "__packing", { value: true });
}

/** Runs fn (an rbx-reader parse of the planned file) with the plan's stubs. */
export function withPacking(plan, fn) {
  if (!plan) return fn();
  const outer = active;
  active = plan;
  try { return fn(); } finally { active = outer; }
}

// ---- reading blobs ---------------------------------------------------------------

class Reader {
  constructor(buf) { this.buf = buf; this.pos = 0; }
  u8() { return this.buf[this.pos++]; }
  varint() {
    let v = 0, shift = 0, b;
    do { b = this.buf[this.pos++]; v += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
    return v;
  }
  u32() { const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  f32() { const v = this.buf.readFloatLE(this.pos); this.pos += 4; return v; }
  f64() { const v = this.buf.readDoubleLE(this.pos); this.pos += 8; return v; }
  text(n, encoding) { const s = this.buf.toString(encoding, this.pos, this.pos + n); this.pos += n; return s; }
}

/** The packed objects of a place (from PackPlan.finish()). */
export class PackedStore {
  constructor(fields) {
    Object.assign(this, fields);
    this.decoded = 0;
  }

  /** The blob holding what is under this rbx-reader instance (a packed service), or null. */
  rootBlobOf(instance) {
    const id = this.rootInstances.get(instance);
    return id === undefined ? null : this.blobs[id];
  }

  /** Whether an object under the blob's container (at any depth) is named name. */
  hasName(blob, name) {
    if (blob.names.includes(name)) return true;
    for (const id of blob.nested) if (this.hasName(this.blobs[id], name)) return true;
    return false;
  }

  hasTag(blob, tag) {
    if (blob.tags?.includes(tag)) return true;
    for (const id of blob.nested) if (this.hasTag(this.blobs[id], tag)) return true;
    return false;
  }

  /** Every tag of a packed object (CollectionService:GetAllTags). */
  allTags() {
    const out = new Set();
    for (const blob of this.blobs) if (!blob.nodes) for (const tag of blob.tags ?? []) out.add(tag);
    return out;
  }

  /** The union shared-string payloads whose keys need preparing (once). */
  takeUnionPayloads() { const out = this.unionPayloads; this.unionPayloads = []; return out; }

  /**
   * A blob's objects: for each, its class, its properties as [name, value,
   * ...] in rbx-reader's order, its parent (index, -1 for the container) and
   * the blob of what is under it (-1 if none); order: the order they are
   * children of their parents in; refs: whether any of its values is a
   * reference.
   */
  decode(blob) {
    if (!blob.data) throw new Error(`packed blob ${blob.id} was already unpacked`);
    this.decoded++;
    const r = new Reader(zstdDecompressSync(bytesOf(blob.data)));
    const count = r.varint();
    const classNames = new Array(count);
    for (let runs = r.varint(), k = 0; runs > 0; runs--) {
      const className = this.classNames[r.varint()];
      for (let n = r.varint(); n > 0; n--) classNames[k++] = className;
    }
    const parent = new Int32Array(count), nested = new Int32Array(count);
    for (let i = 0; i < count; i++) { parent[i] = r.varint() - 1; nested[i] = r.varint() - 1; }
    const order = new Int32Array(r.varint());
    for (let i = 0; i < order.length; i++) order[i] = r.varint();
    const entries = new Array(count);
    for (let i = 0; i < count; i++) entries[i] = ["ClassName", classNames[i], "Name", "Instance"];
    const refs = new Uint8Array(count);
    let attributes = null;
    const end = r.buf.length;
    while (r.pos < end) {
      const name = this.propNames[r.varint()];
      const start = r.varint(), n = r.u32();
      for (let i = start; i < start + n; i++) {
        this.refSeen = false;
        const value = this.#value(r);
        if (this.refSeen) refs[i] = 1;
        if (name === "Name") entries[i][3] = value;
        else if (name === ATTRIBUTES) (attributes ??= new Map()).set(i, value);
        else entries[i].push(name, value);
      }
    }
    // rbx-binary.mjs parse() puts AttributesSerialize back last.
    if (attributes) for (const [i, value] of attributes) entries[i].push(ATTRIBUTES, value);
    // Unions: geometry from the asset store, as prepareUnions does for the rest.
    for (let i = 0; i < count; i++) {
      if (!UNION_CLASSES.has(classNames[i])) continue;
      const e = entries[i];
      let meshAt = -1, assetId = null;
      for (let k = 4; k < e.length; k += 2) { if (e[k] === "MeshData") meshAt = k + 1; else if (e[k] === "AssetId") assetId = e[k + 1]; }
      if (meshAt >= 0 && e[meshAt] && String(e[meshAt]).length) continue;
      const id = /(\d{3,})/.exec(String(assetId ?? ""))?.[1];
      const file = id && this.meshFiles.get(id);
      const mesh = file ? unionMesh(id, file) : null;
      if (!mesh) continue;
      if (meshAt >= 0) e[meshAt] = mesh; else e.push("MeshData", mesh);
    }
    return { count, classNames, entries, parent, nested, order, refs };
  }

  #value(r) {
    const tag = r.u8();
    switch (tag) {
      case T_UNDEF: return undefined;
      case T_NULL: return null;
      case T_FALSE: return false;
      case T_TRUE: return true;
      case T_INT: { const z = r.varint(); return (z >>> 1) ^ -(z & 1); }
      case T_F32: return r.f32();
      case T_F64: return r.f64();
      case T_EMPTY: return "";
      case T_L1: case T_U8: {
        const n = r.varint();
        // One copy of each, long ones too (intern.mjs; script sources: each
        // clone of a packed container decoded its own; GOATED(ECH): 54 MB).
        return internString(r.text(n, tag === T_U8 ? "utf8" : "latin1"));
      }
      case T_F32ARR: { const n = r.varint(); const a = new Array(n); for (let i = 0; i < n; i++) a[i] = r.f32(); return internVector(a); }
      case T_ARR: { const n = r.varint(); const a = new Array(n); for (let i = 0; i < n; i++) a[i] = this.#value(r); return internVector(a); }
      case T_OBJ: {
        const n = r.varint();
        const o = {};
        for (let i = 0; i < n; i++) { const key = this.#value(r); o[key] = this.#value(r); }
        return o;
      }
      case T_REF: { this.refSeen = true; const blob = r.varint(); return new PackedRef(blob, r.varint()); }
      case T_EXT: this.refSeen = true; return this.externals[r.varint()];
      case T_BYTES: { const n = r.varint(); const b = Buffer.from(r.buf.subarray(r.pos, r.pos + n)); r.pos += n; return b; }
      case T_BIGINT: return BigInt(this.#value(r));
      default: throw new Error("packed blob: unknown value tag");
    }
  }

  /** views: a DataModel's blobs (server-runtime.mjs), for what it unpacked. */
  stats(views = this.blobs) {
    let data = 0, unpacked = 0, unpackedObjects = 0;
    for (const blob of views) { if (blob.data) data += blob.data.length; if (blob.nodes) { unpacked++; unpackedObjects += blob.count; } }
    return { objects: this.objects, blobs: this.blobs.length, raw: this.raw, data, unpacked, unpackedObjects, decoded: this.decoded };
  }
}
