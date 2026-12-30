// Roblox's API (gameserver/fixtures/roblox-api.json, made from Roblox's Full
// API dump by tools/api/reduce-api-dump.mjs): which members each class has
// (properties with types and defaults, methods, events, callbacks), class
// inheritance, services, and every enum with its items. The server runtime
// uses it so that what Roblox scripts can use never reads as "not a valid
// member", enum properties come back as EnumItems, and values convert to and
// from the shapes place files store.
import { readFileSync } from "node:fs";

const API = JSON.parse(readFileSync(new URL("./fixtures/roblox-api.json", import.meta.url), "utf8"));
export const classes = API.classes;
export const enums = API.enums;

const chainCache = new Map();
/** The class and its superclasses, nearest first (unknown classes: just itself and Instance). */
export function chain(className) {
  let out = chainCache.get(className);
  if (out) return out;
  out = [];
  for (let c = className; c; c = classes[c]?.s ?? null) {
    out.push(c);
    if (!classes[c]) { if (c !== "Instance") out.push("Instance"); break; }
  }
  chainCache.set(className, out);
  return out;
}
export const isA = (className, target) => target === "Instance" || chain(className).includes(target);
export const isService = (className) => Boolean(classes[className]?.service);
export const knownClass = (className) => Boolean(classes[className]);

const lowerIndex = new Map(); // class -> Map(lowercase name -> name)
function lowerNames(className) {
  let map = lowerIndex.get(className);
  if (!map) {
    map = new Map();
    const c = classes[className];
    for (const name of [...Object.keys(c?.p ?? {}), ...(c?.f ?? []), ...(c?.e ?? []), ...(c?.cb ?? [])]) map.set(name.toLowerCase(), name);
    lowerIndex.set(className, map);
  }
  return map;
}

/**
 * { name, category: "P"|"D"|"E"|"C", type, def, value, readOnly, notReplicated,
 * stored, owner } for a property, or null. def: the dump's default (a string);
 * value: this class's default as place files store it (rbx-dom), if known;
 * stored: the name place files save it under, when different (Size: "size").
 */
export function property(className, name) {
  const classChain = chain(className);
  for (const c of classChain) {
    const row = classes[c]?.p?.[name];
    if (row) {
      let value;
      for (const d of classChain) { if (classes[d]?.d && name in classes[d].d) { value = classes[d].d[name]; break; } }
      return { name, category: row[0], type: row[1], def: row[2] ?? null, value, readOnly: (row[3] ?? "").includes("r"),
        notReplicated: (row[3] ?? "").includes("n"), stored: row[4] ?? null, owner: c };
    }
  }
  // Deprecated lower-case spellings (part.position, humanoid.health).
  for (const c of chain(className)) {
    const real = lowerNames(c).get(name.toLowerCase());
    if (real && classes[c]?.p?.[real]) return property(className, real);
  }
  return null;
}
const member = (key) => (className, name) => {
  for (const c of chain(className)) {
    const list = classes[c]?.[key];
    if (list?.includes(name)) return c;
    const real = lowerNames(c).get(name.toLowerCase());
    if (real && list?.includes(real)) return c;
  }
  return null;
};
export const hasFunction = member("f");
/** The class that declares a method with no return value (skippable), or null. */
export const isVoidFunction = member("v");
export const hasEvent = member("e");
export const hasCallback = member("cb");
/** Whether the class has a member spelled exactly so (not only a legacy lower-case match). */
export function hasExactMember(className, name) {
  for (const c of chain(className)) {
    const entry = classes[c];
    if (entry && (entry.p?.[name] || entry.f?.includes(name) || entry.e?.includes(name) || entry.cb?.includes(name))) return true;
  }
  return false;
}

// ---- enums -------------------------------------------------------------------
const enumByValue = new Map();
export function enumItemName(enumName, value) {
  let map = enumByValue.get(enumName);
  if (!map) {
    map = new Map(Object.entries(enums[enumName] ?? {}).map(([k, v]) => [v, k]));
    enumByValue.set(enumName, map);
  }
  return map.get(Number(value)) ?? null;
}
/** The number for an enum value given as an EnumItem value, a name or a number. */
export function enumValue(enumName, given) {
  if (typeof given === "number") return given;
  if (typeof given === "string") {
    const items = enums[enumName] ?? {};
    if (given in items) return items[given];
    const found = Object.keys(items).find((k) => k.toLowerCase() === given.toLowerCase());
    if (found) return items[found];
    throw new Error(`Invalid value "${given}" for enum ${enumName}`);
  }
  return given;
}

// ---- defaults ---------------------------------------------------------------------
const num = (s) => Number(s);
/** A property's default in the shapes place files store (rbx-reader), or undefined if unknown. */
export function defaultValue(info) {
  if (!info) return undefined;
  if (info.value !== undefined) return info.value;
  const d = info.def;
  switch (info.category) {
    case "C": return null;
    case "E": return enums[info.type]?.[d] ?? Object.values(enums[info.type] ?? {})[0] ?? 0;
    case "P":
      if (info.type === "bool") return d == null ? false : d === "true";
      if (info.type === "string") return d ?? "";
      return d == null ? 0 : num(d);
  }
  const nums = (s) => String(s ?? "").match(/-?[\d.]+(e-?\d+)?/gi)?.map(Number) ?? [];
  switch (info.type) {
    case "Vector3": case "Vector3int16": { const v = nums(d); return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0]; }
    case "Vector2": case "Vector2int16": { const v = nums(d); return [v[0] ?? 0, v[1] ?? 0]; }
    case "Color3": case "Color3uint8": { const v = nums(d); return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0]; }
    case "CFrame": case "OptionalCoordinateFrame": { const v = nums(d); return v.length === 12 ? v : [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]; }
    case "UDim": { const v = nums(d); return [v[0] ?? 0, v[1] ?? 0]; }
    case "UDim2": { const v = nums(d); return [[v[0] ?? 0, v[1] ?? 0], [v[2] ?? 0, v[3] ?? 0]]; }
    case "Rect": { const v = nums(d); return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0]; }
    case "NumberRange": { const v = nums(d); return { Min: v[0] ?? 0, Max: v[1] ?? v[0] ?? 0 }; }
    case "NumberSequence": {
      const v = nums(d);
      const out = [];
      for (let i = 0; i + 2 < v.length; i += 3) out.push({ Time: v[i], Value: v[i + 1], Envelope: v[i + 2] });
      return out.length ? out : [{ Time: 0, Value: 0, Envelope: 0 }, { Time: 1, Value: 0, Envelope: 0 }];
    }
    case "ColorSequence": {
      const v = nums(d);
      const out = [];
      for (let i = 0; i + 4 < v.length; i += 5) out.push({ Time: v[i], Color: [v[i + 1], v[i + 2], v[i + 3]], EnvelopeMaybe: v[i + 4] });
      return out.length ? out : [{ Time: 0, Color: [1, 1, 1], EnvelopeMaybe: 0 }, { Time: 1, Color: [1, 1, 1], EnvelopeMaybe: 0 }];
    }
    case "Faces": { const names = String(d ?? "").split(/,\s*/).filter(Boolean); return Object.fromEntries(["Right", "Top", "Back", "Left", "Bottom", "Front"].map((k) => [k, names.includes(k)])); }
    case "Axes": { const names = String(d ?? "").split(/,\s*/).filter(Boolean); return Object.fromEntries(["X", "Y", "Z"].map((k) => [k, names.includes(k)])); }
    case "BrickColor": return d == null ? 194 : num(d) || 194;
    case "Font": return { Family: "rbxasset://fonts/families/SourceSansPro.json", Weight: 400, Style: "Normal" };
    case "PhysicalProperties": return null;
    case "Ray": { const v = nums(d); return [[v[0] ?? 0, v[1] ?? 0, v[2] ?? 0], [v[3] ?? 0, v[4] ?? 0, v[5] ?? 0]]; }
    case "Content": case "ContentId": case "ProtectedString": case "BinaryString": case "SharedString": return d ?? "";
    default: return d ?? null;
  }
}
