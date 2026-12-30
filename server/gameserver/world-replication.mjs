import { readFile } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { brickColors } from "../brick-colors.mjs";
import { Reader, Writer } from "./protocol.mjs";
import { makeLocalCharacter } from "./local-character.mjs";
import { prepareUnions, toBytes, StoredBytes } from "./unions.mjs";
import { encodeAttributeValue } from "./attributes.mjs";
import { loadClientScript } from "./client-scripts.mjs";
import { DEFAULT_PLAYER_SCRIPTS, installDefaultPlayerScripts } from "./default-scripts.mjs";
import { newInstance, nameOf } from "./place-source.mjs";
import { TerrainGrid } from "./terrain.mjs";
import { encodeScriptSource, sharedStringEntry, sharedStringKey, prepareSharedKeys, payloadFor, isClientScript, CANARY_SOURCE, SCRIPT_SOURCE_FIELD } from "./script-codec.mjs";

const BUILD = "version-1ef59424f70d4932";
const SERVER_PEER = 1;
// The peer id the client is assigned in 0x81 (stock: 5). It must differ from
// SERVER_PEER, or the client simulates what it owns but never sends physics.
export const CLIENT_PEER = Number(process.env.GLOBALS_PEER || 5);
const RECORDS_PER_PACKET = 128;

function readVarUint(reader) {
  let value = 0;
  for (let shift = 0; shift <= 28 && reader.remaining > 0; shift += 7) {
    const byte = reader.u8();
    value += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return value;
  }
  throw new Error("Invalid schema integer");
}

function readDescriptorName(reader) {
  const length = readVarUint(reader);
  if (length > reader.remaining) throw new Error("Truncated schema name");
  return reader.bytes(length).toString("utf8");
}

/** The schema's enum names in order: an Enum value's wire id is its index. */
export function readEnumNames(packet) {
  const raw = zstdDecompressSync(packet.subarray(9));
  const reader = new Reader(raw);
  readVarUint(reader);
  reader.bytes(8);
  const names = [];
  const count = readVarUint(reader);
  for (let i = 0; i < count; i++) { names.push(readDescriptorName(reader)); reader.u8(); }
  return names;
}

export function readDescriptors(packet) {
  if (packet.length < 9 || packet[0] !== 0x97 || packet.readUInt32LE(1) !== packet.length - 9) {
    throw new Error("Invalid replication schema packet");
  }
  const raw = zstdDecompressSync(packet.subarray(9));
  const reader = new Reader(raw);
  if (raw.length !== packet.readUInt32LE(5) || readVarUint(reader) !== 3) {
    throw new Error("Unexpected replication schema version");
  }
  reader.bytes(8);
  const enumCount = readVarUint(reader);
  for (let i = 0; i < enumCount; i++) {
    readDescriptorName(reader);
    reader.u8();
  }
  const classCount = readVarUint(reader);
  const expectedProperties = readVarUint(reader);
  const expectedEvents = readVarUint(reader);
  const classes = new Map();
  let propertiesRead = 0;
  let eventsRead = 0;
  for (let id = 0; id < classCount; id++) {
    const name = readDescriptorName(reader);
    const propertyCount = readVarUint(reader);
    const properties = [];
    for (let index = 0; index < propertyCount; index++) {
      const name = readDescriptorName(reader);
      const type = reader.u8();
      if (type === 7) reader.bytes(2);
      if (type === 60) readVarUint(reader);
      properties.push({ index, name, type });
    }
    propertiesRead += propertyCount;
    reader.bytes(2);
    const eventCount = readVarUint(reader);
    eventsRead += eventCount;
    const events = [];
    for (let e = 0; e < eventCount; e++) {
      const eventName = readDescriptorName(reader);
      const argumentCount = readVarUint(reader);
      // Three bytes per parameter; the first is the parameter's wire type.
      const args = [];
      for (let a = 0; a < argumentCount; a++) args.push([...reader.bytes(3)]);
      events.push({ index: e, name: eventName, args });
    }
    classes.set(name, { id, properties, events });
  }
  if (propertiesRead !== expectedProperties || eventsRead !== expectedEvents || reader.remaining < 0) {
    throw new Error("Invalid replication schema totals");
  }
  return classes;
}

function u16le(value) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}

function objectReference(id) {
  return id ? new Writer().u8(SERVER_PEER).u32le(id).build() : Buffer.of(0);
}

function variableUint(value) {
  let remaining = BigInt(value);
  const bytes = [];
  do {
    const low = Number(remaining & 0x7fn);
    remaining >>= 7n;
    bytes.push(low | (remaining ? 0x80 : 0));
  } while (remaining);
  return Buffer.from(bytes);
}

function signedInteger(value) {
  const integer = BigInt(value);
  return variableUint(integer < 0 ? -2n * integer - 1n : 2n * integer);
}

function floats(values) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return bytes;
}

// A rotation matrix (rows) as a unit quaternion [x, y, z, w]: the same
// arithmetic as three.js's Quaternion.setFromRotationMatrix().normalize(),
// without loading three.js (10 MB) into every game server.
function rotationQuaternion(m11, m12, m13, m21, m22, m23, m31, m32, m33) {
  let x, y, z, w;
  const trace = m11 + m22 + m33;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s; x = (m32 - m23) * s; y = (m13 - m31) * s; z = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
    w = (m32 - m23) / s; x = 0.25 * s; y = (m12 + m21) / s; z = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
    w = (m13 - m31) / s; x = (m12 + m21) / s; y = 0.25 * s; z = (m23 + m32) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
    w = (m21 - m12) / s; x = (m13 + m31) / s; y = (m23 + m32) / s; z = 0.25 * s;
  }
  let l = Math.sqrt(x * x + y * y + z * z + w * w);
  if (l === 0) return [0, 0, 0, 1];
  l = 1 / l;
  return [x * l, y * l, z * l, w * l];
}

function cframe(value) {
  const [x, y, z, xx, xy, xz, yx, yy, yz, zx, zy, zz] = value;
  const quaternion = rotationQuaternion(xx, xy, xz, yx, yy, yz, zx, zy, zz);
  let largest = 0;
  for (let index = 1; index < quaternion.length; index++) {
    if (Math.abs(quaternion[index]) > Math.abs(quaternion[largest])) largest = index;
  }
  const scale = Math.sign(quaternion[largest]) * Math.SQRT2 * 16383;
  const [a, b, c] = quaternion.filter((_, index) => index !== largest)
    .map((component) => Math.round(component * scale) & 0x7fff);
  const packed = Buffer.alloc(7);
  packed.writeUInt16LE(a, 1);
  packed.writeUInt32LE((largest * 2 ** 30) + (b << 15) + c, 3);
  return Buffer.concat([floats([x, y, z]), packed]);
}

function isVector(value, length) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

// Enum.Font -> { family, weight, style } (Font.fromEnum).
const FAMILY = (name) => `rbxasset://fonts/families/${name}.json`;
const LEGACY_FONTS = {
  0: { family: FAMILY("LegacyArial"), weight: 400 }, 1: { family: FAMILY("Arial"), weight: 400 },
  2: { family: FAMILY("Arial"), weight: 700 }, 3: { family: FAMILY("SourceSansPro"), weight: 400 },
  4: { family: FAMILY("SourceSansPro"), weight: 700 }, 5: { family: FAMILY("SourceSansPro"), weight: 300 },
  6: { family: FAMILY("SourceSansPro"), weight: 400, italic: true }, 7: { family: FAMILY("AccanthisADFStd"), weight: 400 },
  8: { family: FAMILY("Guru"), weight: 400 }, 9: { family: FAMILY("ComicNeueAngular"), weight: 400 },
  10: { family: FAMILY("Inconsolata"), weight: 400 }, 11: { family: FAMILY("HighwayGothic"), weight: 400 },
  12: { family: FAMILY("Zekton"), weight: 400 }, 13: { family: FAMILY("PressStart2P"), weight: 400 },
  14: { family: FAMILY("Balthazar"), weight: 400 }, 15: { family: FAMILY("RomanAntique"), weight: 400 },
  16: { family: FAMILY("SourceSansPro"), weight: 600 }, 17: { family: FAMILY("Montserrat"), weight: 400 },
  18: { family: FAMILY("Montserrat"), weight: 500 }, 19: { family: FAMILY("Montserrat"), weight: 700 },
  20: { family: FAMILY("Montserrat"), weight: 900 }, 21: { family: FAMILY("AmaticSC"), weight: 400 },
  22: { family: FAMILY("Bangers"), weight: 400 }, 23: { family: FAMILY("Creepster"), weight: 400 },
  24: { family: FAMILY("DenkOne"), weight: 400 }, 25: { family: FAMILY("Fondamento"), weight: 400 },
  26: { family: FAMILY("FredokaOne"), weight: 400 }, 27: { family: FAMILY("GrenzeGotisch"), weight: 400 },
  28: { family: FAMILY("IndieFlower"), weight: 400 }, 29: { family: FAMILY("JosefinSans"), weight: 400 },
  30: { family: FAMILY("Jura"), weight: 400 }, 31: { family: FAMILY("Kalam"), weight: 400 },
  32: { family: FAMILY("LuckiestGuy"), weight: 400 }, 33: { family: FAMILY("Merriweather"), weight: 400 },
  34: { family: FAMILY("Michroma"), weight: 400 }, 35: { family: FAMILY("Nunito"), weight: 400 },
  36: { family: FAMILY("Oswald"), weight: 400 }, 37: { family: FAMILY("PatrickHand"), weight: 400 },
  38: { family: FAMILY("PermanentMarker"), weight: 400 }, 39: { family: FAMILY("Roboto"), weight: 400 },
  40: { family: FAMILY("RobotoCondensed"), weight: 400 }, 41: { family: FAMILY("RobotoMono"), weight: 400 },
  42: { family: FAMILY("Sarpanch"), weight: 400 }, 43: { family: FAMILY("SpecialElite"), weight: 400 },
  44: { family: FAMILY("TitilliumWeb"), weight: 400 }, 45: { family: FAMILY("Ubuntu"), weight: 400 },
  46: { family: FAMILY("BuilderSans"), weight: 400 }, 47: { family: FAMILY("BuilderSans"), weight: 500 },
  48: { family: FAMILY("BuilderSans"), weight: 700 }, 49: { family: FAMILY("BuilderSans"), weight: 800 },
  50: { family: FAMILY("Arimo"), weight: 400 }, 51: { family: FAMILY("Arimo"), weight: 700 }
};

function udim([scale, offset]) {
  const b = Buffer.alloc(8);
  b.writeFloatLE(Number(scale), 0);
  b.writeInt32LE(Math.round(Number(offset)) | 0, 4);
  return b;
}

// ENCODE_SKIP=35,38: leave these wire types out (experiments on new encoders).
const ENCODE_SKIP = new Set((process.env.ENCODE_SKIP ?? "").split(",").filter(Boolean).map(Number));
function encodeProperty(type, value, ids) {
  if (ENCODE_SKIP.size && ENCODE_SKIP.has(type)) return null;
  switch (type) {
    case 2:
      // Bytes (AttributesReplicate) keep the same framing: length, then the bytes.
      if (Buffer.isBuffer(value)) return Buffer.concat([variableUint(value.length), value]);
      return typeof value === "string" ? new Writer().varString(value).build() : null;
    case 7:
      return Number.isSafeInteger(value) && value >= 0 ? variableUint(value) : null;
    case 8: {
      // Binary string (union MeshData): varint length + bytes.
      if (value === null || value === undefined || (typeof value !== "string" && !Buffer.isBuffer(value) && !(value instanceof StoredBytes))) return null;
      const bytes = toBytes(value);
      return bytes.length ? Buffer.concat([variableUint(bytes.length), bytes]) : null;
    }
    case 9:
      return typeof value === "boolean" ? Buffer.of(Number(value)) : null;
    case 10:
    case 44:
      // int64 values may come as text from rbx-reader ("-1", SourceAssetId).
      if (typeof value === "string" && /^-?\d+$/.test(value.trim())) value = Number(value.trim());
      return Number.isSafeInteger(value) ? signedInteger(value) : null;
    case 34:
      // NetworkOwnerV3: one varint (client decoder reads it like an Enum). The
      // owner is identified by peer id; see CHARACTER_OWNER in local-character.mjs.
      return Number.isSafeInteger(value) && value >= 0 ? variableUint(value) : null;
    case 11:
      return Number.isFinite(value) ? floats([value]) : null;
    case 12: {
      if (!Number.isFinite(value)) return null;
      const bytes = Buffer.alloc(8);
      bytes.writeDoubleLE(value);
      return bytes;
    }
    case 18:
      return Number.isSafeInteger(value) && value >= 0 && value <= 0xffff ? u16le(value) : null;
    // Color3 (floats), Vector2, Rect: f32 each (like Vector3).
    case 19:
      return isVector(value, 3) ? floats(value) : null;
    case 21:
      return isVector(value, 2) ? floats(value) : null;
    case 40:
      return isVector(value, 4) ? floats(value) : null;
    // UDim: f32 scale, i32 offset. UDim2: X then Y, each a UDim.
    case 13:
      return isVector(value, 2) ? udim(value) : null;
    case 14:
      return Array.isArray(value) && value.length === 2 && value.every((v) => isVector(v, 2)) ? Buffer.concat(value.map(udim)) : null;
    // FontFace: u16 weight | u8 style (0 normal, 1 italic) | family and
    // cached face id as strings with a u32 length (BitStream strings).
    // Found from the client's errors ("Font has invalid Weight value",
    // "String too long") and confirmed by a clean Retail Tycoon join.
    case 54: {
      // From a place file (rbx-binary.mjs fontsToStrings): JSON text.
      if (typeof value === "string" && value.startsWith("{")) { try { value = JSON.parse(value); } catch { return null; } }
      if (value && typeof value.family !== "string" && typeof value.Family === "string") value = { family: value.Family, weight: value.Weight, italic: value.Style === "Italic" };
      if (!value || typeof value.family !== "string") return null;
      const head = Buffer.alloc(3);
      head.writeUInt16LE(value.weight ?? 400, 0);
      head[2] = value.italic ? 1 : 0;
      const str32 = (text) => { const b = Buffer.from(text, "utf8"); const n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]); };
      return Buffer.concat([head, str32(value.family), str32(value.cachedFaceId ?? "")]);
    }
    // NumberRange: min, max. NumberSequence: u32 count, then per keypoint
    // time, value, envelope. ColorSequence: u32 count, then time, r, g, b,
    // envelope. (f32 each; worked out against the client with
    // tools/client-scripts/types-probe.) Values as place files store them
    // (rbx-reader) or as the server runtime keeps them.
    case 37: {
      const range = typeof value === "number" ? [value, value] : value && typeof value === "object" ? [value.Min ?? value.lower ?? value[0], value.Max ?? value.upper ?? value[1]] : null;
      return range && range.every(Number.isFinite) ? floats(range) : null;
    }
    case 35: {
      const points = sequence(value);
      if (!points) return null;
      const count = Buffer.alloc(4); count.writeUInt32LE(points.length);
      return Buffer.concat([count, ...points.map((k) => floats([k.Time ?? 0, k.Value ?? 0, k.Envelope ?? 0]))]);
    }
    case 38: {
      const points = sequence(value);
      if (!points) return null;
      const count = Buffer.alloc(4); count.writeUInt32LE(points.length);
      return Buffer.concat([count, ...points.map((k) => {
        const c = k.Color ?? k.Value ?? [1, 1, 1];
        return floats([k.Time ?? 0, c[0], c[1], c[2], 0]);
      })]);
    }
    // Optional CFrame (type 51, Model.WorldPivotData) is not sent: the client
    // rejected every layout tried ("Invalid property id: out of bounds or out
    // of order": flag + compressed CFrame, plain, 12 floats, with a rotation
    // id). Without it a model's pivot is its bounding-box centre.
    // PhysicalProperties: u8 custom flag; custom: density, friction,
    // elasticity, friction weight, elasticity weight (f32 each).
    case 41: {
      if (!value || typeof value !== "object") return null;
      if (!value.CustomPhysics) return Buffer.of(0);
      const v = [value.Density, value.Friction, value.Elasticity, value.FrictionWeight, value.ElasticityWeight].map(Number);
      return v.every(Number.isFinite) ? Buffer.concat([Buffer.of(1), floats(v)]) : null;
    }
    // Color3uint8: three bytes. XML place files (.rbxlx) give it as 0..1
    // fractions, binary ones as 0..255: fractions are scaled (white was
    // being sent as 1/255, almost black).
    case 20: {
      if (!isVector(value, 3)) return null;
      const fractions = value.every((c) => c <= 1) && value.some((c) => c > 0 && c < 1 || c === 1);
      return Buffer.from(value.map((c) => Math.max(0, Math.min(255, Math.round(fractions ? c * 255 : c)))));
    }
    case 22:
      return isVector(value, 3) ? floats(value) : null;
    case 27:
      return isVector(value, 12) ? cframe(value) : null;
    case 28:
      return objectReference(ids.get(value));
    case 49: {
      if (typeof value !== "string") return null;
      const bytes = Buffer.from(value);
      return Buffer.concat([
        bytes.length < 127 ? Buffer.of(bytes.length) : Buffer.concat([Buffer.of(127), variableUint(bytes.length)]),
        bytes
      ]);
    }
    case 61:
      return typeof value === "string" && value
        ? new Writer().u8(1).varString(value).build()
        : null;
    default:
      return null;
  }
}

/** Keypoints [{ Time, Value | Color, Envelope }] of a NumberSequence / ColorSequence value, or null. */
function sequence(value) {
  if (typeof value === "number") return [{ Time: 0, Value: value }, { Time: 1, Value: value }];
  const points = Array.isArray(value) ? value : value?.Keypoints ?? value?.keypoints;
  return Array.isArray(points) && points.length && points.every((k) => k && typeof k === "object") ? points : null;
}

function propertyMap(instance) {
  const properties = new Map(Object.entries(instance.Properties)
    .map(([name, property]) => [name.toLowerCase(), property.value]));
  const color = brickColors[properties.get("brickcolor")];
  if (color !== undefined && !properties.has("color3uint8")) {
    properties.set("color3uint8", [(color >>> 16) & 255, (color >>> 8) & 255, color & 255]);
  }
  // Attributes travel in AttributesReplicate, in the bytes place files save
  // (live instances get them from the server's values, live-replication.mjs).
  const saved = properties.get("attributesserialize");
  if (!properties.has("attributesreplicate") && typeof saved === "string" && saved.length > 4 && process.env.ATTRIBUTES !== "0") {
    properties.set("attributesreplicate", Buffer.from(saved, "latin1"));
  }
  // Collision groups replicate by name.
  if (properties.has("collisiongroup") && !properties.has("collisiongroupreplicate")) {
    properties.set("collisiongroupreplicate", properties.get("collisiongroup"));
  }
  // Legacy Font enum -> FontFace (family, weight, style), as Roblox maps it.
  // (FONT_FACE=0 turns the mapping off.)
  if (properties.has("font") && !properties.has("fontface") && process.env.FONT_FACE !== "0") {
    const face = LEGACY_FONTS[Number(properties.get("font"))];
    if (face) properties.set("fontface", face);
  }
  if (instance.ClassName === "Decal" && properties.has("texture") && !properties.has("texturecontent")) {
    properties.set("texturecontent", properties.get("texture"));
  }
  return properties;
}

// The client's schema names asset properties "<Name>Content" (wire type 61);
// place and model files have the classic names (MeshId, TextureID, SoundId,
// ShirtTemplate, SkyboxBk, ...). Without this, meshes, clothing, sounds,
// animations and sky textures were never sent.
const CONTENT_ALIASES = {
  audiocontent: ["soundid"], skyboxbackcontent: ["skyboxbk"], skyboxdowncontent: ["skyboxdn"],
  skyboxfrontcontent: ["skyboxft"], skyboxleftcontent: ["skyboxlf"], skyboxrightcontent: ["skyboxrt"],
  skyboxupcontent: ["skyboxup"], videocontent: ["video"]
};
const TOOL_CLASSES = new Set(["Tool", "HopperBin"]);
let storedIds = null;
let storedIdsAt = 0;
let contentFiles = null;
function contentFileExists(path) {
  if (!contentFiles) {
    contentFiles = new Set();
    const walk = (dir, prefix) => {
      let entries = [];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch {}
      for (const e of entries) {
        if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
        else contentFiles.add(`${prefix}${e.name}`.toLowerCase());
      }
    };
    walk(fileURLToPath(new URL("../../client/engine/webclient/content/", import.meta.url)), "");
  }
  return contentFiles.has(path.replace(/\\/g, "/").toLowerCase());
}
function storedAsset(content) {
  // rbxasset:// files: only the ones this client build ships (client/engine/webclient/content).
  const builtin = /^rbxasset:\/\/(.+)$/i.exec(content)?.[1];
  if (builtin) return contentFileExists(builtin);
  const id = /(?:rbxassetid:\/\/|[?&]id=|^)(\d{3,})\s*$/i.exec(content)?.[1];
  if (!id) return false;
  // The store grows while the server runs (a joining player's items): read again now and then.
  if (!storedIds || Date.now() - storedIdsAt > 5000) {
    try { storedIds = new Set(Object.keys(JSON.parse(readFileSync(new URL("../assets/index.json", import.meta.url), "utf8")).ids ?? {})); }
    catch { storedIds ??= new Set(); }
    storedIdsAt = Date.now();
  }
  return storedIds.has(id);
}
function classicContent(properties, key) {
  if (!key.endsWith("content")) return undefined;
  const base = key.slice(0, -"content".length);
  for (const name of [...(CONTENT_ALIASES[key] ?? []), base, `${base}id`]) {
    let value = properties.get(name);
    if (value && typeof value === "object" && typeof value.uri === "string") value = value.uri;
    if (typeof value === "number" && value > 0) value = String(value);
    // "0" is "no asset" in classic numeric properties (CharacterMesh ids).
    if (typeof value === "string" && value.trim() && value.trim() !== "0") return /^\d+$/.test(value.trim()) ? `rbxassetid://${value.trim()}` : value.trim();
  }
  return undefined;
}

// Encoder coverage (3.2, D7): what the place files hold that the client
// never gets. "class.property" -> { count, type, reason }. Reasons:
//   "not in client schema"  the client has no such property (file-only or renamed)
//   "type N not encoded"    the client has it, but no encoder for the value
export const coverage = new Map();
// File properties that are never meant for the client.
const FILE_ONLY = new Set(["classname", "parent", "referent", "uniqueid", "historyid", "scriptguid", "sourceassetid",
  "linkedsource", "defaultsinitialized", "attributesserialize", "capabilities", "definescapabilities", "archivable"]);
function noteDropped(instance, name, type, reason) {
  const key = `${instance.ClassName}.${name}`;
  const entry = coverage.get(key) ?? coverage.set(key, { count: 0, type, reason }).get(key);
  entry.count++;
}

// Geometry and collision data the client only needs for parts in Workspace.
// Templates kept in ReplicatedStorage etc. go without them ("light" records):
// NepGame's 157,308-instance morph folder with full union meshes ran the
// web client (4 GB of memory) out of memory (std::bad_alloc). A part moved
// into Workspace later gets a full record.
const HEAVY = new Set(["meshdata", "meshdata2", "physicalconfigdata", "aeromeshdata", "physicsdata", "modelmeshdata"]);

const sourceWarned = new WeakSet();
function encodeRecord(instance, descriptor, ids, parentId, report, shared, light = false) {
  const properties = propertyMap(instance);
  const used = new Set();
  const record = new Writer().bytes(objectReference(ids.get(instance))).bytes(u16le(descriptor.id));
  const sent = [];
  for (const { name, index, type } of descriptor.properties) {
    const key = name.toLowerCase();
    if (index >= 255) continue;
    if (light && HEAVY.has(key)) continue;
    let encoded = null;
    if (type === 47 && key === SCRIPT_SOURCE_FIELD) {
      // Protected script content. Server scripts never get here with a value.
      // Its content key must be prepared (prepareSharedKeys); live
      // replication waits for it (live-replication.mjs needsKey). Without
      // one, or if encoding fails, the script goes without Source: say so.
      try { encoded = encodeScriptSource(instance, shared); } catch (error) {
        encoded = null;
        if (!sourceWarned.has(instance)) { sourceWarned.add(instance); console.warn(`[scripts] ${instance.ClassName} ${instance.Properties?.Name?.value ?? "?"} sent without its Source: ${error.message}`); }
      }
    } else if (type === 46 && properties.get(key) && (typeof properties.get(key) === "string" || Buffer.isBuffer(properties.get(key)) || properties.get(key) instanceof StoredBytes) && properties.get(key).length) {
      // Shared strings (Tags, union PhysicalConfigData, ...): a key; the
      // content follows the block's records (the client keeps a shared
      // string only when a record references it). Tags are text; other
      // values are binary (one char per byte as rbx-reader returns them).
      try {
        const value = properties.get(key);
        const payload = Buffer.isBuffer(value) || value instanceof StoredBytes ? toBytes(value) : key === "tags" ? Buffer.from(value, "utf8") : toBytes(value);
        const sharedKey = sharedStringKey(payload);
        shared?.push({ key: sharedKey, payload });
        encoded = sharedKey;
      } catch { encoded = null; }
    } else if (properties.has(key)) {
      encoded = encodeProperty(type, properties.get(key), ids);
      const value = properties.get(key);
      if (encoded === null && !FILE_ONLY.has(key) && value !== null && value !== undefined && value !== "" && !(type === 28 && !ids.get(value))) {
        noteDropped(instance, name, type, `type ${type} not encoded`);
      }
    } else if (type === 61) {
      if (key.endsWith("content")) { const base = key.slice(0, -7); for (const n of [...(CONTENT_ALIASES[key] ?? []), base, `${base}id`]) used.add(n); }
      const content = classicContent(properties, key);
      // A tool's icon that is not in the local asset store would show as an
      // empty hotbar slot; without it the client shows the tool's name.
      if (content && key === "texturecontent" && TOOL_CLASSES.has(instance.ClassName) && !storedAsset(content)) continue;
      if (content) encoded = encodeProperty(61, content, ids);
    }
    if (encoded !== null) {
      record.u8(index).bytes(encoded);
      sent.push(name);
    }
  }
  if (instance.Properties) {
    const known = new Set(descriptor.properties.map((p) => p.name.toLowerCase()));
    for (const key of properties.keys()) {
      if (known.has(key) || used.has(key) || FILE_ONLY.has(key) || key === "brickcolor" && known.has("color3uint8")) continue;
      if (key === "texture" && known.has("texturecontent") || key === "formfactor" && known.has("formfactorraw")) continue;
      const original = Object.keys(instance.Properties).find((k) => k.toLowerCase() === key) ?? key;
      noteDropped(instance, original, null, "not in client schema");
    }
  }
  report?.push({ id: ids.get(instance), parent: parentId, className: instance.ClassName, name: nameOf(instance), sent });
  return record.u8(0xff).bytes(objectReference(parentId)).build();
}

function buildGlobals(services) {
  // Seven settings bytes, server peer, negotiated settings word, service count.
  // The two trailing bytes per service are unconfirmed.
  // GLOBALS_SETTINGS_HEX (7 bytes) and GLOBALS_WORD override the unconfirmed
  // settings for experiments (task 1.11: what enables client physics sending).
  const settings = process.env.GLOBALS_SETTINGS_HEX ? Buffer.from(process.env.GLOBALS_SETTINGS_HEX, "hex") : Buffer.of(0, 1, 0, 0, 0, 0, 0);
  // The byte after the settings is the peer id the client is assigned (it logs
  // "Assigned peer id"); stock servers send 5, distinct from the peer byte on
  // server instance references (1). GLOBALS_PEER overrides it (task 1.11).
  const packet = new Writer().bytes(Buffer.of(0x81)).bytes(settings).bytes(Buffer.of(Number(process.env.GLOBALS_PEER || CLIENT_PEER)))
    .u32le(Number(process.env.GLOBALS_WORD || 0)).u8(services.length);
  for (const { id, classId } of services) {
    packet.bytes(objectReference(id)).bytes(u16le(classId)).u8(1).u8(1);
  }
  return packet.build();
}

// records: Buffers, or { bytes, shared } when a record references shared strings.
// Shared-string entries for hashes not yet sent follow the records in the same block.
function buildInitialData(records, sentHashes = new Set()) {
  const entries = [];
  for (const record of records) {
    for (const item of record.shared ?? []) {
      const key = item.key.toString("hex");
      if (sentHashes.has(key)) continue;
      sentHashes.add(key);
      entries.push(sharedStringEntry(item));
    }
  }
  const raw = Buffer.concat([...records.map((record) => record.bytes ?? record), ...entries]);
  const compressed = zstdCompressSync(raw);
  return new Writer().u8(0xf1).u8(0x8d).u32le(records.length)
    .u32le(compressed.length).u32le(raw.length).bytes(compressed).u8(0).build();
}

function buildCompletion() {
  // ReplicatedFirst complete, followed by initial world replication complete.
  return new Writer().u8(0xf1).u8(0x72).u32le(12).u8(0x72).u32le(13).u8(0).build();
}

function chunk(records, sentHashes) {
  const packets = [];
  for (let offset = 0; offset < records.length; offset += RECORDS_PER_PACKET) {
    packets.push(buildInitialData(records.slice(offset, offset + RECORDS_PER_PACKET), sentHashes));
  }
  return packets;
}

export async function buildWorldReplication(source, build, options = {}) {
  if (build !== BUILD) throw new Error(`No RNA replication schema for ${build ?? "unknown engine build"}`);
  const schema = await readFile(new URL(`./schema/${BUILD}.bin`, import.meta.url));
  const descriptors = readDescriptors(schema);
  // Unions (3.1): geometry from the local asset store, binary shared strings.
  // Unions clients see now; those in server-only containers (ServerStorage)
  // are filled later, in the background (unionsLater, server.mjs).
  const visibleRoots = (source.services ?? [{ instances: source.instances }]).map((s) => s.instances?.[0]?.instance).filter(Boolean);
  const unions = prepareUnions(visibleRoots);
  const unionsLater = (source.roots ?? []).filter((root) => !visibleRoots.includes(root));
  await prepareSharedKeys(unions.payloads);
  const ids = new Map();
  let nextId = 1;
  const byId = new Map(); // id -> instance
  const allocate = (instance) => {
    if (!ids.has(instance)) {
      byId.set(nextId, instance);
      ids.set(instance, nextId++);
    }
    return ids.get(instance);
  };

  const services = source.services ?? [{ className: "Workspace", instances: source.instances }];
  if (options.canary) {
    const replicatedFirst = services.find((service) => service.className === "ReplicatedFirst");
    const canarySource = process.env.CANARY_FILE ? readFileSync(process.env.CANARY_FILE, "utf8") : CANARY_SOURCE;
    const canary = newInstance("LocalScript", { Name: "Canary", Source: canarySource, Disabled: false });
    canary.Parent = replicatedFirst.instances[0].instance;
    replicatedFirst.instances.push({ instance: canary, parent: 0 });
  }

  // STARTER_PLAYER_SCRIPTS: tools/client-scripts directories to place in
  // StarterPlayer.StarterPlayerScripts (the installer's job, task 1.10).
  {
    const starterPlayer = services.find((service) => service.className === "StarterPlayer");
    const index = starterPlayer.instances.findIndex(({ instance }) => instance.ClassName === "StarterPlayerScripts");
    const folder = starterPlayer.instances[index].instance;
    const add = (instance, parent) => {
      starterPlayer.instances.push({ instance, parent });
      const at = starterPlayer.instances.length - 1;
      for (const child of instance.Children) add(child, at);
    };
    const before = folder.Children.length;
    for (const dir of (process.env.STARTER_PLAYER_SCRIPTS || "").split(",").filter(Boolean)) loadClientScript(dir, folder);
    // Reggie's Client top bar (Roblox's new top bar look, dark): replaces the
    // classic one in every game. TOPBAR=classic keeps Roblox's classic bar.
    if (process.env.TOPBAR !== "classic") loadClientScript("topbar", folder);
    // Our chat input bar where Roblox's own doesn't draw (CHAT_BAR=0: none).
    if (process.env.CHAT !== "0" && process.env.CHAT_BAR !== "0") loadClientScript("chat-bar", folder);
    // Touch screens: game TextBoxes under Roblox's thumbstick area can be tapped (tools/client-scripts/touch-textboxes).
    if (process.env.TOUCH_TEXTBOXES !== "0") loadClientScript("touch-textboxes", folder);
    // GUI clicks passed on to server Scripts (the web client doesn't): GUI_CLICK_RELAY=0 turns it off.
    if (process.env.GUI_CLICK_RELAY !== "0") loadClientScript("gui-click-relay", folder);
    // BUBBLES=custom: chat bubbles drawn in screen space, for machines that
    // draw no UI in the 3D world (software rendering); Roblox's own bubbles
    // are used otherwise (place-source.mjs).
    if (process.env.CHAT !== "0" && process.env.BUBBLES === "custom") loadClientScript("bubbles", folder);
    // Legacy physics places: the velocity relay runs from PlayerScripts.
    if (options.legacyPhysics) loadClientScript("velocity-relay", folder);
    // Name tags (display name, age, gender) in the places that have them on (PLAYER_TAGS).
    if (options.playerTags) loadClientScript("player-tags", folder);
    // Stock PlayerModule, PlayerScriptsLoader, RbxCharacterSounds (task 1.10).
    if (DEFAULT_PLAYER_SCRIPTS) installDefaultPlayerScripts(folder);
    for (const script of folder.Children.slice(before)) add(script, index);
  }

  // Allocate ids: every service root first (Workspace gets 1), then descendants.
  const skippedClasses = new Set();
  const bound = [];
  for (const service of services) {
    const root = service.instances[0].instance;
    const descriptor = descriptors.get(service.className);
    if (!descriptor) throw new Error(`No descriptor for service ${service.className}`);
    bound.push({ id: allocate(root), classId: descriptor.id, className: service.className });
  }
  const serviceRecords = [];
  for (const service of services) {
    const parentIds = new Map();
    for (const [index, { instance, parent }] of service.instances.entries()) {
      if (index === 0) {
        parentIds.set(0, ids.get(instance));
        continue;
      }
      if (descriptors.get(instance.ClassName)) allocate(instance);
      else skippedClasses.add(instance.ClassName);
      // Children of skipped classes attach to the nearest replicated ancestor.
      parentIds.set(index, ids.get(instance) ?? parentIds.get(parent));
    }
    for (const [index, { instance, parent }] of service.instances.entries()) {
      if (index === 0) continue;
      const descriptor = descriptors.get(instance.ClassName);
      if (descriptor) serviceRecords.push({ instance, descriptor, parentId: parentIds.get(parent), light: service.className !== "Workspace" });
    }
  }

  // Workspace.Terrain: its voxels go to clients as cluster packets (0x8D,
  // terrain.mjs), not as a property; the engine's schema has no SmoothGrid.
  const workspaceRoot = services.find((service) => service.className === "Workspace")?.instances[0]?.instance;
  const terrainInstance = workspaceRoot?.Children?.find((child) => child.ClassName === "Terrain") ?? null;
  /** Cluster packets for the given grid (default: the place file's terrain), all of it or these network chunks. */
  function terrainPackets(grid = null, keys = null) {
    const id = terrainInstance && ids.get(terrainInstance);
    // TERRAIN=0: clients get no voxels (comparisons, diagnostics).
    if (!id || process.env.TERRAIN === "0") return [];
    grid ??= TerrainGrid.fromSmoothGrid(terrainInstance.Properties?.SmoothGrid?.value ?? null);
    return grid.clusterPackets(objectReference(id), keys ?? grid.allNetChunks());
  }

  const report = [];
  const sentHashes = new Set();
  await prepareSharedKeys(serviceRecords.map(({ instance }) => instance).filter(isClientScript)
    .map(payloadFor).filter(Boolean));
  // CollectionService tags in the initial data (a shared string each): their keys too, or they go without them.
  await prepareSharedKeys([...new Set(serviceRecords.map(({ instance }) => instance.Properties?.Tags?.value)
    .filter((t) => typeof t === "string" && t))].map((t) => Buffer.from(t, "utf8")));
  const withShared = (encode) => {
    const shared = [];
    const bytes = encode(shared);
    return shared.length ? { bytes, shared } : bytes;
  };
  const records = serviceRecords.map(({ instance, descriptor, parentId, light }) =>
    withShared((shared) => encodeRecord(instance, descriptor, ids, parentId, report, shared, light)));
  const packets = [schema, buildGlobals(bound), ...chunk(records, sentHashes)];
  // The shared strings every client has after these packets. A session's
  // later batches (its character, live replication) start from this, so an
  // entry is never sent twice: the client drops the connection on a
  // duplicate ("Shared string receiver dictionary got duplicate entry",
  // Error 260; GOATED(ECH)'s scripts clone unions the join already carried).
  const packetHashes = new Set(sentHashes);

  const roots = Object.fromEntries(bound.map(({ id, className }) => [className, id]));

  // Live property updates (item 0x93). The property id is the property's
  // global index in schema order (classes by id, properties by index), sent as
  // a little-endian u16, followed by one 0x00 byte and the value encoded as in
  // initial records. Verified: Lighting.Brightness = 7.5 reaches the client.
  const globalFirst = new Map();
  {
    let total = 0;
    for (const [className, descriptor] of [...descriptors].sort((a, b) => a[1].id - b[1].id)) {
      globalFirst.set(className, total);
      total += descriptor.properties.length;
    }
  }
  function propertyUpdate(instance, key, value) {
    const id = ids.get(instance);
    const descriptor = descriptors.get(instance.ClassName);
    if (!id || !descriptor) return null;
    const lower = key.toLowerCase();
    const property = descriptor.properties.find((p) => p.name.toLowerCase() === lower);
    if (!property) return null;
    // The DataModel keeps place-file formats: Color3uint8 as 0..1 floats.
    if (property.type === 20 && Array.isArray(value) && value.every((c) => c <= 1)) {
      value = value.map((c) => Math.round(c * 255));
    }
    // Tags (type 46): a shared-string key; the flag byte is 1 (stock capture).
    // The caller sends the shared-string entry first (item.shared).
    if (property.type === 46) {
      if (typeof value !== "string") return null;
      const payload = Buffer.from(value, "utf8");
      const key = sharedStringKey(payload);
      const head = Buffer.alloc(9);
      head[0] = 0x93;
      objectReference(id).copy(head, 1);
      head.writeUInt16LE(globalFirst.get(instance.ClassName) + property.index, 6);
      head[8] = 0x01;
      const item = Buffer.concat([head, key]);
      item.shared = { key, payload };
      return item;
    }
    const encoded = encodeProperty(property.type, value, ids);
    if (encoded === null) return null;
    const head = Buffer.alloc(9);
    head[0] = 0x93;
    objectReference(id).copy(head, 1);
    head.writeUInt16LE(globalFirst.get(instance.ClassName) + property.index, 6);
    head[8] = 0x00;
    return Buffer.concat([head, encoded]);
  }
  // Attribute change (item 0x83, from a stock capture): ref, name, then the
  // value's length and the value in attribute serialization (type byte first:
  // 2 string with u32 length, 3 bool, 6 double, 15 Color3, 17 Vector3).
  function attributeItem(instance, name, value) {
    const id = ids.get(instance);
    if (!id) return null;
    // value: as Luau sends it ({ $v3: [...] }, ...), every attribute type.
    // null removes the attribute: type 0x01 (nil) alone. (Tried against the
    // client: an empty value or type 0x00 disconnects it.)
    const encoded = value === null ? Buffer.of(0x01)
      : Array.isArray(value) && value.length === 3 ? encodeAttributeValue({ $v3: value }) : encodeAttributeValue(value);
    if (!encoded) return null;
    return Buffer.concat([Buffer.of(0x83), objectReference(id), new Writer().varString(name).build(), variableUint(encoded.length), encoded]);
  }
  // Services get no instance record (only the globals packet), so their
  // place-file properties (Lighting, TextChatService.ChatVersion, Workspace
  // settings, ...) are sent as 0x93 updates after the initial data.
  // Instance references are left out.
  function serviceItems() {
    const items = [];
    for (const service of services) {
      const root = service.instances[0]?.instance;
      const descriptor = root && descriptors.get(root.ClassName);
      if (!descriptor || !ids.has(root)) continue;
      for (const [name, property] of Object.entries(root.Properties ?? {})) {
        if (name === "Name" || name === "Parent") continue;
        // This server sends Workspace whole (live replication paces it), not
        // through Roblox's streaming protocol: a client told StreamingEnabled
        // waits for streamed regions that never come and holds its character
        // (NepGame: frozen in the sky).
        if (root.ClassName === "Workspace" && name.toLowerCase() === "streamingenabled" && process.env.STREAMING !== "1") continue;
        const schemaProperty = descriptor.properties.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (!schemaProperty || schemaProperty.type === 28) continue;
        let item = null;
        try { item = propertyUpdate(root, name, property.value); } catch {}
        if (item && !item.shared) items.push(item);
      }
    }
    return items;
  }
  // A block with no records, only shared-string entries (content a later item references).
  function sharedBlock(items) {
    const entries = items.map(sharedStringEntry);
    const raw = Buffer.concat(entries);
    const compressed = zstdCompressSync(raw);
    return new Writer().u8(0xf1).u8(0x8d).u32le(0).u32le(compressed.length).u32le(raw.length).bytes(compressed).u8(0).build();
  }

  // A player's Player and character, with fresh ids, and the initial-data
  // packet that creates them on the joining client (3.3: one per session).
  async function spawnLocal({ name = "local", displayName = null, userId = 1, avatar = null, verified = false, tag = null } = {}) {
    const made = makeLocalCharacter(services[0].instances, { dropHeight: options.dropHeight ?? 0, name, displayName, userId, avatar, verified, tag });
    // Objects the client has no class for (a catalog item's thumbnail
    // Camera, ...) are left out, with everything under them.
    const dropped = new Set();
    made.entries = made.entries.filter(({ instance, parent }) => {
      if (dropped.has(parent) || !descriptors.get(instance.ClassName)) { dropped.add(instance); return false; }
      return true;
    });
    if (dropped.size) console.log(`[avatar] left out ${dropped.size} object(s) the client has no class for`);
    for (const { instance } of made.entries) allocate(instance);
    await prepareSharedKeys(made.entries.map(({ instance }) => instance).filter(isClientScript)
      .map(payloadFor).filter(Boolean));
    const madeRecords = made.entries.map(({ instance, parent }) => withShared((shared) => encodeRecord(
      instance, descriptors.get(instance.ClassName), ids,
      typeof parent === "string" ? roots[parent] : ids.get(parent), local === null ? report : null, shared)));
    return { ...made, records: madeRecords, rootId: ids.get(made.root), name, userId };
  }
  let local = null;
  local = await spawnLocal();
  const characterRecords = local.records;
  // The prebuilt character's packet, and the shared strings the first session has after it.
  const character = buildInitialData(characterRecords, sentHashes);
  const characterHashes = new Set(sentHashes);

  const body = local.entries.map(({ instance }) => instance).filter((instance) => instance.ClassName === "Part");
  const rootFrame = local.root.Properties.CFrame.value;
  function localPose(x, y, z, stride) {
    // Diagnostic only (localLook=1): re-sends anchored copies of the rig parts.
    return buildInitialData(body.map((instance) => {
      const transform = [...instance.Properties.CFrame.value];
      transform[0] += x;
      transform[1] += y;
      transform[2] += z;
      const pose = { ClassName: "Part", Properties: { ...instance.Properties, CFrame: { value: transform }, Anchored: { value: true } } };
      ids.set(pose, ids.get(instance));
      const record = encodeRecord(pose, descriptors.get("Part"), ids, ids.get(instance.Parent));
      ids.delete(pose);
      return record;
    }));
  }
  void rootFrame;

  // Live instance replication (task 2.5). After the join, new instances and
  // reparenting travel in the same 0xF1/0x8D batch as the initial data: a
  // record for an id the client doesn't know creates the instance, a record
  // for a known id updates it and moves it to the record's parent, and a
  // nil parent (reference byte 0) removes it from the client's tree.
  function instanceRecord(instance, parent, { light = false } = {}) {
    const descriptor = descriptors.get(instance.ClassName);
    if (!descriptor) return null;
    // parent: an instance the client has, a raw id (number), or null for nil.
    const parentId = typeof parent === "number" ? parent : parent ? ids.get(parent) : 0;
    if (parent && !parentId) return null;
    allocate(instance);
    return withShared((shared) => encodeRecord(instance, descriptor, ids, parentId, null, shared, light));
  }
  const instanceBatch = (records, sessionHashes = new Set()) => buildInitialData(records, sessionHashes);
  const hasId = (instance) => ids.has(instance);
  const idOf = (instance) => ids.get(instance);
  const instanceOf = (id) => byId.get(id);
  // Every client starts with the initial data: id -> parent id.
  const initialParents = new Map(report.map(({ id, parent }) => [id, parent ?? 0]));
  // The prebuilt Player and character go only to the session that uses them
  // (3.3), not into every session's initial data.
  for (const { instance } of local.entries) initialParents.delete(ids.get(instance));

  return {
    instanceRecord, instanceBatch, hasId, idOf, instanceOf, initialParents, roots, playerInstance: local.player,
    // The next wire id (RPC_TRACE: a replay checks it allocated as many).
    nextWireId: () => nextId,
    // The first session uses the prebuilt local; later ones spawn their own.
    prebuiltLocal: { ...local, packet: null, hashes: characterHashes },
    spawnLocal: async (opts) => {
      const made = await spawnLocal(opts);
      const hashes = new Set(packetHashes);
      return { ...made, packet: buildInitialData(made.records, hashes), hashes };
    },
    // The character's HumanoidRootPart id: its physics records are keyed by it.
    characterRootId: ids.get(local.root),
    classIdOf: (className) => descriptors.get(className)?.id,
    unionsLater,
    packets, localPose, character, completion: buildCompletion(),
    instanceCount: records.length, skippedClasses: [...skippedClasses],
    unions: { count: unions.unions, filled: unions.filled, missing: unions.missing },
    // The same character objects the client receives, for the server DataModel.
    characterModel: local.model,
    propertyUpdate, attributeItem, sharedBlock, prepareSharedKeys, serviceItems, terrainPackets, terrainInstance,
    liveItems: (items) => Buffer.concat([Buffer.of(0xf1), ...items, Buffer.of(0)]),
    globals: bound, report
  };
}
