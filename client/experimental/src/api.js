// Roblox's API as data (server/gameserver/fixtures/roblox-api.json, trimmed by
// client/experimental/build.mjs): every class with its properties, methods and events, the
// enums and the defaults. The server sends an instance's properties under the
// names its files use ("size", "Color3uint8", "ImageContent"); this says which
// one a script means by "Size", "Color" or "Image", and of what type it is.

export const T = { NIL: 0, NO: 1, YES: 2, NUMBER: 3, STRING: 4, INSTANCE: 5, VECTOR: 6, CFRAME: 7, COLOR: 8, UDIM2: 9, UDIM: 10, VECTOR2: 11, ENUM: 12, ARRAY: 13, DICT: 14, RANGE: 15, BRICK: 16, NUMBERS: 17, COLORS: 18, RECT: 19, BUFFER: 20, FONT: 21 };
/** A value that isn't a plain JavaScript one: its type and what the scene keeps of it. */
export class Val { constructor(t, v, e = 0) { this.t = t; this.v = v; this.e = e; } }
export const vec3 = (x, y, z) => new Val(T.VECTOR, [x, y, z]), vec2 = (x, y) => new Val(T.VECTOR2, [x, y]);

const TYPES = {
  string: T.STRING, ContentId: T.STRING, Content: T.STRING, BinaryString: T.STRING, ProtectedString: T.STRING, bool: T.YES, int: T.NUMBER, int64: T.NUMBER, float: T.NUMBER, double: T.NUMBER,
  Vector3: T.VECTOR, CFrame: T.CFRAME, OptionalCoordinateFrame: T.CFRAME, Color3: T.COLOR, Color3uint8: T.COLOR, UDim2: T.UDIM2, UDim: T.UDIM, Vector2: T.VECTOR2, NumberRange: T.RANGE, BrickColor: T.BRICK,
  NumberSequence: T.NUMBERS, ColorSequence: T.COLORS, Rect: T.RECT, Font: T.FONT,
};
const NAMES = { [T.STRING]: "string", [T.YES]: "boolean", [T.NUMBER]: "number", [T.VECTOR]: "Vector3", [T.CFRAME]: "CFrame", [T.COLOR]: "Color3", [T.UDIM2]: "UDim2", [T.UDIM]: "UDim", [T.VECTOR2]: "Vector2", [T.RANGE]: "NumberRange",
  [T.BRICK]: "BrickColor", [T.NUMBERS]: "NumberSequence", [T.COLORS]: "ColorSequence", [T.RECT]: "Rect", [T.FONT]: "Font", [T.INSTANCE]: "Instance", [T.ENUM]: "EnumItem" };
const ONE = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const BLANK = { [T.STRING]: "", [T.YES]: false, [T.NUMBER]: 0, [T.VECTOR]: [0, 0, 0], [T.CFRAME]: ONE, [T.COLOR]: [0, 0, 0], [T.UDIM2]: [[0, 0], [0, 0]], [T.UDIM]: [0, 0], [T.VECTOR2]: [0, 0], [T.RANGE]: [0, 0], [T.BRICK]: 194,
  [T.NUMBERS]: [[0, 0, 0], [1, 0, 0]], [T.COLORS]: [[0, 1, 1, 1], [1, 1, 1, 1]], [T.RECT]: [0, 0, 0, 0], [T.INSTANCE]: 0, [T.ENUM]: 0, [T.FONT]: { family: "rbxasset://fonts/families/LegacyArial.json", weight: 400, style: 0 } };

// Names the server's files use that can't be worked out from the script's name.
const FILE_NAMES = { "Humanoid.Health": "Health_XML", "BasePart.Color": "Color3uint8", "BasePart.CollisionGroup": "CollisionGroupReplicate", "BasePart.MaterialVariant": "MaterialVariantSerialized", "Sound.Playing": "PlayingReplicator",
  "WeldConstraint.Part0": "Part0", "WeldConstraint.Part1": "Part1", "Sound.TimePosition": "TimePositionReplicator", "Sound.SoundId": "AudioContent", "Player.AccountAge": "AccountAgeReplicate", "Player.MembershipType": "MembershipTypeReplicate", "Player.FollowUserId": "FollowUserIdReplicated",
  "Decal.Texture": "TextureContent ColorMapContent", "Texture.Texture": "TextureContent ColorMapContent", "MeshPart.TextureID": "TextureContent", "SpecialMesh.TextureId": "TextureContent", "FileMesh.TextureId": "TextureContent" };
const isColour = (v) => v.map((c) => c / 255), isBytes = (v) => v.map((c) => Math.max(0, Math.min(255, Math.round(c * 255))));

class Prop {
  constructor(name, info, owner) {
    const [kind, type, , flags = ""] = info;
    this.name = name; this.owner = owner; this.type = type;
    this.t = kind === "C" ? T.INSTANCE : kind === "E" ? T.ENUM : TYPES[type] ?? T.NIL;
    this.locked = flags.includes("r");
    this.key = name; // what it is called in an instance's p
    this.def = undefined;
    this.from = this.to = null; // between what is kept and what scripts see
  }
  /** What the kept value is to a script. */
  out(raw, enums) {
    if (raw === undefined || raw === null) raw = this.def;
    if (this.from) raw = this.from(raw);
    if (this.t <= T.STRING) return raw;
    return new Val(this.t, raw, this.t === T.ENUM ? enums.get(this.type)?.index ?? 0 : 0);
  }
  /** A script's value as it is kept; throws when it is of the wrong type. */
  in(value, api) {
    const { t } = this;
    let raw;
    if (t === T.STRING) { if (typeof value === "number" || typeof value === "string") raw = String(value); else if (value === null || value === undefined) raw = ""; }
    else if (t === T.YES) { if (typeof value === "boolean") raw = value; }
    else if (t === T.NUMBER) { if (typeof value === "number") raw = this.type.startsWith("int") ? Math.trunc(value) : value; else if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) raw = Number(value); }
    else if (t === T.ENUM) {
      const items = api.enums.get(this.type);
      if (value instanceof Val && value.t === T.ENUM && value.e === items?.index) raw = value.v;
      else if (typeof value === "number") raw = value;
      else if (typeof value === "string" && items?.byName.has(value)) raw = items.byName.get(value);
    } else if (t === T.INSTANCE) { if (value === null || value === undefined) raw = 0; else if (value.className) raw = value.id; }
    else if (value instanceof Val && value.t === t) raw = value.v;
    else if (t === T.COLOR && value instanceof Val && value.t === T.BRICK) raw = api.brick(value.v);
    if (raw === undefined && t === T.CFRAME && this.type.startsWith("Optional")) raw = null;
    if (raw === undefined) throw new Error(`invalid argument #3 (${NAMES[t] ?? this.type} expected, got ${typeOf(value)})`);
    return this.to ? this.to(raw) : raw;
  }
}
export const typeOf = (v) => (v === null || v === undefined ? "nil" : v instanceof Val ? NAMES[v.t] ?? "userdata" : v.className ? "Instance" : Array.isArray(v) || typeof v === "object" ? "table" : typeof v);

export class Api {
  constructor(data) {
    this.data = data;
    this.classes = new Map();
    this.enums = new Map();
    this.enumList = [];
    this.bricks = new Map(data.bricks.map(([n, name, r, g, b]) => [n, { name, c: [r / 255, g / 255, b / 255] }]));
    for (const [name, items] of Object.entries(data.enums)) {
      const e = { name, index: this.enumList.length, byName: new Map(Object.entries(items)) };
      e.byValue = new Map([...e.byName].map(([n, v]) => [v, n]).reverse());
      this.enums.set(name, e); this.enumList.push(e);
    }
    this.wire = new Map(); // class name -> the names the server uses
  }
  /** The packet with the classes (wire.js readSchema) has arrived: how each property is called there, and which are worth keeping. */
  bind(schema) {
    for (const c of schema.classes) this.wire.set(c.name, new Map(c.properties.map((p) => [p.name, p])));
    this.classes.clear();
    for (const c of schema.classes) for (const p of this.of(c.name).props.values()) {
      const w = this.wire.get(c.name).get(p.key);
      if (w) { w.api = true; w.def = p.def; }
    }
  }
  of(name) {
    let c = this.classes.get(name);
    if (c) return c;
    const info = this.data.classes[name] ?? { s: "Instance" };
    c = { name, base: null, up: new Set([name]), props: new Map(), events: new Set(info.e ?? []), methods: new Set(info.f ?? []), service: Boolean(info.service), known: Boolean(this.data.classes[name]) };
    this.classes.set(name, c);
    const base = info.s && info.s !== "Object" ? this.of(info.s) : null;
    if (base) { c.base = base; for (const k of ["up", "events", "methods"]) for (const v of base[k]) c[k].add(v); } else {
      c.up.add("Instance").add("Object");
      for (const v of this.data.classes.Object?.e ?? []) c.events.add(v);
      for (const v of this.data.classes.Object?.f ?? []) c.methods.add(v);
    }
    const wire = this.wire.get(name), given = info.d ?? {};
    const add = (key, entry, owner) => {
      const p = new Prop(key, entry, owner), parsed = given[key] ?? parse(p.t, entry[2], this.enums.get(p.type)) ?? base?.props.get(key)?.def;
      p.key = this.fileName(key, entry, owner, wire, base);
      p.def = parsed === undefined || parsed === null ? BLANK[p.t] : p.t === T.FONT && parsed.Family ? { family: parsed.Family, weight: parsed.Weight, style: parsed.Style === "Italic" ? 1 : 0 } : parsed;
      if (p.key === "Color3uint8") { p.from = isColour; p.to = isBytes; p.def = isBytes(p.def); }
      c.props.set(key, p);
    };
    for (let from = this.data.classes[name], at = name, seen = new Set(); from; at = from.s, from = this.data.classes[at]) for (const [key, entry] of Object.entries(from.p ?? {})) if (!seen.has(key)) { seen.add(key); add(key, entry, at); }
    return c;
  }
  fileName(name, entry, owner, wire, base) {
    const list = [...(FILE_NAMES[`${owner}.${name}`]?.split(" ") ?? []), name, entry[4], `${name}Content`, `${name.replace(/(Id|ID)$/, "")}Content`, name[0].toLowerCase() + name.slice(1)];
    if (wire) for (const n of list) if (n && wire.has(n)) return n;
    return base?.props.get(name)?.key ?? FILE_NAMES[`${owner}.${name}`]?.split(" ")[0] ?? (entry[4] && !/Serialize/.test(entry[4]) ? entry[4] : name);
  }
  isA(name, target) { return this.of(name).up.has(target); }
  brick(n) { return (this.bricks.get(n) ?? this.bricks.get(194)).c; }
  /** The palette's nearest to a colour. */
  nearest([r, g, b]) {
    let best = 194, least = Infinity;
    for (const [n, { c }] of this.bricks) { const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2; if (d < least) { least = d; best = n; } }
    return best;
  }
  item(type, name) { const e = this.enums.get(type); return new Val(T.ENUM, e.byName.get(name) ?? 0, e.index); }
  enum(type, value) { return new Val(T.ENUM, value, this.enums.get(type).index); }
}
function parse(t, text, items) {
  if (text === null || text === undefined) return undefined;
  const n = () => (String(text).match(/-?[\d.]+(e-?\d+)?|inf/g) ?? []).map((v) => (v === "inf" ? Infinity : Number(v)));
  switch (t) {
    case T.STRING: return String(text);
    case T.YES: return text === true || text === "true";
    case T.NUMBER: return Number(text) || 0;
    case T.ENUM: return items?.byName.get(text) ?? 0;
    case T.VECTOR: case T.COLOR: case T.CFRAME: case T.VECTOR2: case T.RECT: case T.UDIM: case T.RANGE: return n();
    case T.UDIM2: { const v = n(); return [[v[0], v[1]], [v[2], v[3]]]; }
    case T.NUMBERS: { const v = n(), out = []; for (let i = 0; i + 2 < v.length + 1; i += 3) out.push([v[i], v[i + 1], v[i + 2] ?? 0]); return out; }
    case T.COLORS: { const v = n(), out = []; for (let i = 0; i + 4 < v.length + 1; i += 5) out.push(v.slice(i, i + 4)); return out; }
  }
  return undefined;
}
export const same = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => (typeof v === "number" ? Math.abs(v - b[i]) < 1e-5 : same(v, b[i]))));
