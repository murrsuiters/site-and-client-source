// The game connection's data, read and written in the browser: the server's
// packets (server/gameserver/dump.mjs is the same decoder for Node.js) and the
// client's own movement (server/gameserver/physics.mjs has both directions, and
// says how each layout was found).
import { decompress } from "fzstd";
import { same } from "./api.js";
import { quat } from "./maths.js";

const encoder = new TextEncoder(), utf8 = new TextDecoder(), latin1 = new TextDecoder("latin1");

export class Reader {
  constructor(bytes) { this.b = bytes; this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); this.o = 0; }
  get left() { return this.b.length - this.o; }
  u8() { if (this.o >= this.b.length) throw new Error("read past the end"); return this.b[this.o++]; }
  u16() { const v = this.v.getUint16(this.o, true); this.o += 2; return v; }
  u32() { const v = this.v.getUint32(this.o, true); this.o += 4; return v; }
  i32() { const v = this.v.getInt32(this.o, true); this.o += 4; return v; }
  f32() { const v = this.v.getFloat32(this.o, true); this.o += 4; return v; }
  f64() { const v = this.v.getFloat64(this.o, true); this.o += 8; return v; }
  bytes(n) { if (n > this.left) throw new Error("read past the end"); const v = this.b.subarray(this.o, this.o + n); this.o += n; return v; }
  zigzag() { const z = this.varint(); return z % 2 ? -(z + 1) / 2 : z / 2; }
  varint() { let v = 0, m = 1, byte; do { byte = this.u8(); v += (byte & 0x7f) * m; m *= 128; } while (byte & 0x80); return v; }
  text(n) { return utf8.decode(this.bytes(n)); }
  /** An instance id, or 0 for none. */
  ref() { return this.u8() === 0 ? 0 : this.u32(); }
}

// The properties the picture uses, kept always. The others are kept for
// scripts (api.js), and only where they differ from Roblox's default.
const KEEP = new Set(`Name shape size CFrame Color3uint8 Material Transparency CanCollide Anchored InitialSize UsePartColor MeshData
  MeshType MeshContent TextureContent TextureID Scale Offset VertexColor Face Color3 StudsPerTileU StudsPerTileV OffsetStudsU OffsetStudsV
  C0 C1 CFrame0 Part0 Part1 Enabled ReplicateCurrentAngle6D ColorMapContent AlphaMode BodyPart BaseTextureContent OverlayTextureContent
  ShirtTemplateContent PantsTemplateContent GraphicContent HeadColor3 TorsoColor3 LeftArmColor3 RightArmColor3 LeftLegColor3 RightLegColor3
  Character UserId DisplayName WalkSpeed JumpPower JumpHeight UseJumpPower HipHeight Health_XML MaxHealth RigType
  Gravity FallenPartsDestroyHeight TimeOfDay Brightness Ambient OutdoorAmbient FogColor FogStart FogEnd
  SkyboxBackContent SkyboxDownContent SkyboxFrontContent SkyboxLeftContent SkyboxRightContent SkyboxUpContent
  MaterialColors WaterColor WaterTransparency Color Density Haze Decay
  CastShadow MaterialVariantSerialized BaseMaterial StudsPerTile NormalMapContent RoughnessMapContent MetalnessMapContent WoodPlanksName WoodName MetalName FabricName ConcreteName BrickName GrassName SandName SlateName MarbleName
  GraniteName PebbleName CobblestoneName RockName SandstoneName CorrodedMetalName LeafyGrassName SnowName MudName GroundName AsphaltName SaltName IceName GlacierName LimestoneName BasaltName
  PavementName CrackedLavaName Range Angle GlobalShadows ShadowSoftness GeographicLatitude ExposureCompensation Contrast Saturation TintColor
  CelestialBodiesShown StarCount SunAngularSize MoonAngularSize SunTextureContent MoonTextureContent
  Shadows Glare EnvironmentDiffuseScale EnvironmentSpecularScale ColorShift_Top ColorShift_Bottom Intensity Threshold Spread NetworkOwnerV3`.split(/\s+/));

/** Quaternion [x, y, z, w] -> the nine rotation numbers (rows). */
export function rotationOf(x, y, z, w) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)
  ];
}
export function smallestThree(kept, index) {
  const q = [0, 0, 0, 0];
  let k = 0, sum = 0;
  for (let i = 0; i < 4; i++) if (i !== index) { q[i] = kept[k++]; sum += q[i] * q[i]; }
  q[index] = Math.sqrt(Math.max(0, 1 - sum));
  return rotationOf(q[0], q[1], q[2], q[3]);
}
export const s15 = (v) => (v >= 0x4000 ? v - 0x8000 : v);

function readCFrame(r) {
  const x = r.f32(), y = r.f32(), z = r.f32();
  r.u8();
  const a = r.u16() & 0x7fff, packed = r.u32(), k = Math.SQRT2 * 16383;
  return [x, y, z, ...smallestThree([s15(a) / k, s15((packed >>> 15) & 0x7fff) / k, s15(packed & 0x7fff) / k], packed >>> 30)];
}

/** One property's value by its wire type (keep: false only steps over the long ones). */
function readValue(r, type, keep) {
  switch (type) {
    case 2: { const n = r.varint(), b = r.bytes(n); return keep ? utf8.decode(b) : null; }
    case 7: case 34: return r.varint();
    case 8: { const n = r.varint(), b = r.bytes(n); return keep ? b.slice() : null; }
    case 9: return r.u8() !== 0;
    case 10: case 44: { const z = r.varint(); return z % 2 ? -(z + 1) / 2 : z / 2; }
    case 11: return r.f32();
    case 12: return r.f64();
    case 18: return r.u16();
    case 20: { const b = r.bytes(3); return [b[0], b[1], b[2]]; }
    case 19: case 22: return [r.f32(), r.f32(), r.f32()];
    case 54: { const weight = r.u16(), style = r.u8(), family = r.text(r.u32()); r.bytes(r.u32()); return { family, weight, style }; }
    case 21: case 37: return [r.f32(), r.f32()];
    case 40: return [r.f32(), r.f32(), r.f32(), r.f32()];
    case 13: return [r.f32(), r.i32()];
    case 14: return [[r.f32(), r.i32()], [r.f32(), r.i32()]];
    case 41: return r.u8() ? [r.f32(), r.f32(), r.f32(), r.f32(), r.f32()] : null;
    case 27: return readCFrame(r);
    case 28: return r.ref();
    case 46: case 47: { const b = r.bytes(16); return keep ? hex(b) : null; }
    case 49: { let n = r.u8(); if (n === 127) n = r.varint(); const b = r.bytes(n); return keep ? utf8.decode(b) : null; }
    case 61: { if (!r.u8()) return ""; const b = r.bytes(r.varint()); return keep ? utf8.decode(b) : null; }
    case 35: { const n = r.u32(); if (!keep) { r.bytes(n * 12); return null; } return Array.from({ length: n }, () => [r.f32(), r.f32(), r.f32()]); }
    case 38: { const n = r.u32(); if (!keep) { r.bytes(n * 20); return null; } return Array.from({ length: n }, () => { const v = [r.f32(), r.f32(), r.f32(), r.f32()]; r.f32(); return v; }); }
    default: throw new Error(`no decoder for wire type ${type}`);
  }
}

const hex = (b) => { let s = ""; for (const v of b) s += (v < 16 ? "0" : "") + v.toString(16); return s; };
// (The server sometimes ends one with an empty frame, which fzstd 0.1.1 can't write into a buffer that is already full.)
export function unzip(bytes, size) { try { return decompress(bytes, new Uint8Array(size)); } catch { return decompress(bytes); } }

/** The classes and their properties (packet 0x97; world-replication.mjs readDescriptors). */
export function readSchema(packet) {
  const head = new Reader(packet);
  head.o = 5;
  const r = new Reader(unzip(packet.subarray(9), head.u32()));
  const name = () => r.text(r.varint());
  if (r.varint() !== 3) throw new Error("This server uses a replication schema this client doesn't know.");
  r.bytes(8);
  const enums = [];
  for (let n = r.varint(); n > 0; n--) { enums.push(name()); r.u8(); }
  const count = r.varint();
  r.varint(); r.varint();
  const classes = [], properties = [], events = [];
  for (let id = 0; id < count; id++) {
    const entry = { id, name: name(), properties: [] };
    for (let n = r.varint(); n > 0; n--) {
      const p = { name: name().replace(/^(Part[01])Internal$/, "$1") /* (a WeldConstraint's: as every other joint's) */, type: r.u8(), api: false, def: undefined };
      p.keep = KEEP.has(p.name) || (p.name === "Size" && entry.name === "BloomEffect");
      if (p.type === 7) r.bytes(2);
      if (p.type === 60) r.varint();
      entry.properties.push(p);
      properties.push(p);
    }
    r.bytes(2);
    for (let n = r.varint(); n > 0; n--) events.push({ id: events.length, className: entry.name, name: name(), types: Array.from({ length: r.varint() }, () => { const type = r.u8(); r.o += 2; return type; }) });
    classes.push(entry);
  }
  return { classes, properties, events, enums, eventId: new Map(events.map((e) => [`${e.className}.${e.name}`, e])), shared: new Map() };
}

/**
 * One packet of the reply stream, told to `to`:
 *   service(id, className), record(id, className, parentId, properties),
 *   property(id, name, value), remove(id), done(tag), terrain(chunks),
 *   attribute(id, name, value), event(id, event, reader).
 */
export function readPacket(packet, schema, to) {
  const kind = packet[0];
  if (kind === 0x81) {
    const r = new Reader(packet);
    r.o = 13;
    for (let n = r.u8(); n > 0; n--) { const id = r.ref(), classId = r.u16(); r.o += 2; to.service(id, schema.classes[classId]?.name ?? "?"); }
    return;
  }
  if (kind === 0x8d) { to.terrain(readTerrain(packet)); return; }
  if (kind !== 0xf1) return;
  const r = new Reader(packet);
  r.o = 1;
  while (r.left > 0) {
    const item = r.u8();
    if (item === 0x00) return;
    if (item === 0x8d) {
      const count = r.u32(), size = r.u32(), full = r.u32();
      readBlock(unzip(r.bytes(size), full), count, schema, to);
    } else if (item === 0x93) {
      const id = r.ref(), index = r.u16();
      r.u8();
      const property = schema.properties[index];
      if (!property) throw new Error(`unknown property ${index}`);
      const value = property.name === "AttributesReplicate" ? r.bytes(r.varint()).slice() : readValue(r, property.type, property.keep || property.api);
      if (property.name === "AttributesReplicate") to.attributes(id, value);
      else if (property.keep || property.api) to.property(id, property.name, value);
    } else if (item === 0x83) { const id = r.ref(), name = r.text(r.varint()); to.attribute(id, name, r.bytes(r.varint()).slice()); }
    else if (item === 0x75) { for (let n = r.u32(); n > 0; n--) to.remove(r.ref()); }
    else if (item === 0x72) to.done(r.u32());
    else if (item === 0x19) {
      r.u8();
      const id = r.u32(), event = schema.events[r.u16()];
      if (!event) throw new Error("unknown event");
      to.event(id, event, r);
    } else return;
  }
}

function readBlock(raw, count, schema, to) {
  const r = new Reader(raw);
  for (let n = 0; n < count; n++) {
    const id = r.ref(), type = schema.classes[r.u16()];
    if (!type) throw new Error("unknown class");
    const values = {};
    let attributes = null;
    for (let index = r.u8(); index !== 0xff; index = r.u8()) {
      const p = type.properties[index];
      if (!p) throw new Error(`${type.name} has no property ${index}`);
      if (p.name === "AttributesReplicate") { attributes = r.bytes(r.varint()).slice(); continue; }
      const value = readValue(r, p.type, p.keep || p.api);
      if (p.keep || (p.api && value !== null && !same(value, p.def))) values[p.name] = value;
      if (p.api && (p.type === 46 || p.type === 47)) schema.shared.set(value, schema.shared.get(value) ?? null);
    }
    to.record(id, type.name, r.ref(), values);
    if (attributes?.length) to.attributes(id, attributes);
  }
  // Shared strings: a script's code or a list of tags, once for all that have the same.
  while (r.left > 17) {
    const key = hex(r.bytes(16)), marker = r.u8(), body = r.bytes(r.varint());
    if (marker === 0 && schema.shared.has(key)) schema.shared.set(key, body.slice());
  }
}

/** Terrain chunks of 16 x 16 x 16 cells: [{ x, y, z, mat, occ }] (mat null: empty). server/gameserver/terrain.mjs has the layout. */
function readTerrain(packet) {
  const head = new Reader(packet);
  head.o = 1;
  head.ref();
  const size = head.u32(), full = head.u32();
  const r = new Reader(unzip(head.bytes(size), full));
  const out = [];
  let x = 0, y = 0, z = 0;
  while (r.left > 0) {
    const h = r.u8(), width = (h >> 4) & 3, side = 1 << (h & 15), cells = side ** 3;
    const delta = () => { const v = width === 0 ? r.v.getInt8(r.o) : width === 1 ? r.v.getInt16(r.o, true) : r.v.getInt32(r.o, true); r.o += 1 << width; return v; };
    x += delta(); y += delta(); z += delta();
    const chunk = { x, y, z, mat: null, occ: null };
    if (!r.u8()) {
      chunk.mat = new Uint8Array(cells);
      chunk.occ = new Uint8Array(cells).fill(255);
      for (let n = 0; n < cells;) {
        const run = r.u8();
        const occ = run & 0x40 ? r.u8() : 255;
        let c = 1;
        if (run & 0x80) { c = r.u8() + 1; if (c === 1) r.u8(); }
        chunk.mat.fill(run & 0x3f, n, n + c);
        chunk.occ.fill(occ, n, n + c);
        n += c;
      }
    }
    r.bytes(3 * r.u8());
    out.push(chunk);
  }
  return out;
}

// ---- movement --------------------------------------------------------------------
function readPosition(r) {
  const head = r.u8(), e = head >> 3, range = 2 ** e;
  const axis = (raw, bits, sign) => (head & sign ? -(2 ** bits - raw) : raw) / 2 ** bits * range;
  if (e <= 4) { const w = r.u32(); return [axis((w >>> 20) & 1023, 10, 4), axis((w >>> 10) & 1023, 10, 2), axis(w & 1023, 10, 1)]; }
  if (e <= 10) return [axis(r.u16(), 16, 4), axis(r.u16(), 16, 2), axis(r.u16(), 16, 1)];
  const lo = r.u32(), hi = r.u32(); // Y's high 11 bits, X (21), Z (21), Y's low 10
  return [axis(lo >>> 11, 21, 4), axis(((lo & 2047) << 10) | ((hi >>> 21) & 1023), 21, 2), axis(hi & 0x1fffff, 21, 1)];
}
function readRotation(r) {
  const a = r.u16(), b = r.u16(), c = r.u16(), low = c & 0x3fff;
  const second = ((low >= 0x2000 ? low - 0x4000 : low) * 4 + ((a >> 15) << 1) + (b >> 15)) / 46340;
  return smallestThree([s15(a & 0x7fff) / 23170, second, s15(b & 0x7fff) / 23170], c >> 14);
}
function readVelocity(r) {
  const head = r.u8(), w = r.u32(), k = 2 ** ((head >> 4) - 1) / 2048, s = (v) => (v >= 2048 ? v - 4096 : v) * k;
  return [s(w >>> 20), s((w >>> 8) & 4095), s(((w & 255) << 4) | (head & 15))];
}
/** A server's movement datagram (item 0xA1): { id, position, rotation, velocity } or null. */
export function readMovement(datagram) {
  const at = 1 + (datagram[1] & 0xc0 ? 2 : 1) + 1;
  if (datagram[at - 1] !== 0 || datagram[at] !== 0xa1 || datagram.length < at + 42) return null;
  const r = new Reader(datagram);
  r.o = at + 18;
  const id = r.u32();
  r.o = at + 36;
  const section = r.u8();
  const position = readPosition(r);
  const rotation = (section & 15) === 0 ? readRotation(r) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return { id, position, rotation, velocity: section & 0x40 ? [0, 0, 0] : readVelocity(r) };
}

export class Writer {
  constructor(size = 128) { this.b = new Uint8Array(size); this.v = new DataView(this.b.buffer); this.o = 0; }
  room(n) { if (this.o + n > this.b.length) { const b = new Uint8Array((this.o + n) * 2); b.set(this.b); this.b = b; this.v = new DataView(b.buffer); } }
  u8(...values) { this.room(values.length); for (const v of values) this.b[this.o++] = v; return this; }
  u16(v) { this.room(2); this.v.setUint16(this.o, v, true); this.o += 2; return this; }
  u32(v) { this.room(4); this.v.setUint32(this.o, v >>> 0, true); this.o += 4; return this; }
  f32(...values) { this.room(values.length * 4); for (const v of values) { this.v.setFloat32(this.o, v, true); this.o += 4; } return this; }
  f64(v) { this.room(8); this.v.setFloat64(this.o, v, true); this.o += 8; return this; }
  varint(v) { do { const byte = v % 128; v = Math.floor(v / 128); this.u8(v ? byte | 128 : byte); } while (v); return this; }
  zigzag(v) { v = Math.trunc(v); return this.varint(v < 0 ? -2 * v - 1 : 2 * v); }
  text(s) { const b = encoder.encode(s); return this.varint(b.length).bytes(b); }
  bytes(b) { this.room(b.length); this.b.set(b, this.o); this.o += b.length; return this; }
  done() { return this.b.slice(0, this.o); }
}
function writePosition(w, p) {
  const max = Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]), 1e-6);
  const e = Math.min(31, Math.max(1, Math.ceil(Math.log2(max * 1.0001)))), range = 2 ** e;
  const bits = e <= 4 ? 10 : e <= 10 ? 16 : 21, full = 2 ** bits;
  const [x, y, z] = p.map((v) => { const m = Math.min(full - 1, Math.round(Math.abs(v) / range * full)); return v < 0 ? (full - m) % full : m; });
  w.u8((e << 3) | (p[0] < 0 ? 4 : 0) | (p[1] < 0 ? 2 : 0) | (p[2] < 0 ? 1 : 0));
  if (bits === 10) w.u32((x << 20) | (y << 10) | z);
  else if (bits === 16) w.u16(x).u16(y).u16(z);
  else w.u32((y >>> 10) | (x << 11)).u32(z | ((y & 1023) << 21));
}
/** A turn about the vertical axis and then a lean forward (radians), as the smallest-three quaternion. */
function writeTurn(w, yaw, tilt) {
  if (!tilt) return writeYaw(w, yaw);
  const sy = Math.sin(yaw / 2), cy = Math.cos(yaw / 2), sx = Math.sin(-tilt / 2), cx = Math.cos(tilt / 2);
  writeRotation(w, [cy * sx, sy * cx, -sy * sx, cy * cx]);
}
function writeRotation(w, q) {
  let most = 0; for (let i = 1; i < 4; i++) if (Math.abs(q[i]) > Math.abs(q[most])) most = i;
  const sign = q[most] < 0 ? -1 : 1, [a, b, c] = q.filter((v, i) => i !== most).map((v) => v * sign), clamp = (v, n) => Math.max(-n, Math.min(n - 1, Math.round(v)));
  const second = clamp(b * 46340, 32768) & 0xffff;
  w.u16((((second >> 1) & 1) << 15) | (clamp(a * 23170, 16384) & 0x7fff)).u16(((second & 1) << 15) | (clamp(c * 23170, 16384) & 0x7fff)).u16((most << 14) | (second >> 2));
}
/** (only the turn, as it is nearly always) */
function writeYaw(w, yaw) {
  let y = Math.sin(yaw / 2), c = Math.cos(yaw / 2);
  const clamp = (v, n) => Math.max(-n, Math.min(n - 1, Math.round(v)));
  if (Math.abs(c) >= Math.abs(y)) { // w is left out: x, y, z
    if (c < 0) y = -y;
    const second = clamp(y * 46340, 32768) & 0xffff;
    w.u16(((second >> 1) & 1) << 15).u16((second & 1) << 15).u16((3 << 14) | (second >> 2));
  } else { // y is left out: x, z, w
    if (y < 0) c = -c;
    w.u16(0).u16(clamp(c * 23170, 16384) & 0x7fff).u16(1 << 14);
  }
}
function writeVelocity(w, v) {
  const max = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]), 1e-6);
  const h = Math.min(15, Math.max(1, Math.ceil(Math.log2(max * 1.0001)) + 1)), range = 2 ** (h - 1);
  const [x, y, z] = v.map((c) => Math.max(-2048, Math.min(2047, Math.round(c / range * 2048))) & 4095);
  w.u8((h << 4) | (z & 15)).u32((x << 20) | (y << 8) | (z >> 4));
}
/** This player's character as a client sends it (item 0x1B): where it is, its humanoid state and its joint angles. */
export function movementItem({ id, position, yaw, tilt = 0, velocity, state, joints, clock, seq }) {
  const w = new Writer(160);
  w.u8(0x1b).u32(clock).u32(418).u32(seq).u32(0).u8(0xf8);
  w.u8(1).u32(id).u8(0, 1, 0x20 | state, joints.length);
  for (const angle of joints) w.u8(2).u32((Math.round(angle * 1024 / Math.PI) & 1023) | 0xc0000000);
  w.u8(0x20); // a rotation and a velocity, no spin
  writePosition(w, position);
  writeTurn(w, yaw, tilt);
  writeVelocity(w, velocity);
  return w.u8(0, 0).done();
}

/** Loose parts this player's client moves (item 0x1B as well): each { id, frame (twelve numbers), velocity, spin (null: it lies still) }. */
export function looseItem(list, clock, seq) {
  const w = new Writer(40 + list.length * 48);
  w.u8(0x1b).u32(clock).u32(418).u32(seq).u32(0).u8(0xf8);
  for (const { id, frame, velocity, spin } of list) {
    w.u8(1).u32(id).u8(0, 1, 0x20, 0, (velocity ? 0 : 0x40) | (spin ? 0 : 0x20));
    writePosition(w, frame);
    writeRotation(w, quat(frame));
    if (velocity) writeVelocity(w, velocity);
    if (spin) writeVelocity(w, spin);
    w.u8(0);
  }
  return w.u8(0).done();
}

/** The .bin of server/tools/rust/join-capture.mjs (u32 length + packet, each): recorded joins for tests. */
export function* recorded(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 0; o < bytes.length;) { const n = v.getUint32(o, true); yield bytes.subarray(o + 4, o + 4 + n); o += 4 + n; }
}
export { latin1 };
