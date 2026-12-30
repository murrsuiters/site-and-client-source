// One copy of each value the place file repeats.
//
// A place stores the same vectors, colours, sizes and strings over and over
// (GOATED(ECH): 292,000 Vector3-like values with 17,900 different ones;
// 83,000 pairs with 1,300; script sources and names repeated by every copy
// of a container). Each was its own JavaScript array or string, about 90
// bytes for three numbers, and every unpacked or cloned copy decoded its
// own again. Values read from the place (place-reader.mjs, the packed blobs
// of packed-storage.mjs) go through here, so equal values are one object.
//
// Property values are never changed in place (a new value replaces the old
// one; copies of instances already share their values), so sharing them is
// safe. Values scripts set at runtime are not kept here: only what the file
// has, so the tables stay as large as the place's own variety.
// INTERN=0 keeps every value as read (comparisons).
const ENABLED = process.env.INTERN !== "0";
const strings = new Map();
// Numeric arrays by a hash of their numbers' bits: hash -> array, or an
// array of arrays when several share a hash. No key strings (a CFrame's
// would cost more than the CFrame).
const vectors = new Map();
const scratch = new Float64Array(1);
const bits = new Uint32Array(scratch.buffer);
let kept = 0;

/** The one copy of a string from the place file. */
export function internString(value) {
  if (!ENABLED || typeof value !== "string" || value.length < 2) return value;
  const known = strings.get(value);
  if (known !== undefined) return known;
  strings.set(value, value);
  return value;
}

function mix(h, x) {
  scratch[0] = x;
  h = Math.imul(h ^ bits[0], 0x9e3779b1);
  h = Math.imul(h ^ bits[1], 0x85ebca77);
  return (h ^ (h >>> 15)) | 0;
}
// Equal as stored values: same numbers, 0 and -0 told apart.
const sameNumber = (a, b) => a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b;
function sameVector(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (typeof x === "number") { if (!sameNumber(x, y)) return false; }
    else if (!(Array.isArray(y) && sameNumber(x[0], y[0]) && sameNumber(x[1], y[1]))) return false;
  }
  return true;
}

/**
 * The one copy of a numeric array from the place file: vectors, colours,
 * UDims, rects, CFrames, and UDim2s ([[scale, offset], [scale, offset]]).
 * Anything else is returned as it is.
 */
export function internVector(value) {
  if (!ENABLED || !Array.isArray(value) || value.length < 2 || value.length > 12) return value;
  let h = value.length;
  for (let i = 0; i < value.length; i++) {
    const x = value[i];
    if (typeof x === "number") h = mix(h, x);
    else if (Array.isArray(x) && x.length === 2 && typeof x[0] === "number" && typeof x[1] === "number") h = mix(mix(h ^ 0x55, x[0]), x[1]);
    else return value;
  }
  const known = vectors.get(h);
  if (known === undefined) { vectors.set(h, value); kept++; return value; }
  if (known.bucket !== true) {
    // One array kept under this hash.
    if (sameVector(known, value)) return known;
    const bucket = [known, value];
    bucket.bucket = true;
    vectors.set(h, bucket);
    kept++;
    return value;
  }
  for (const candidate of known) if (sameVector(candidate, value)) return candidate;
  known.push(value);
  kept++;
  return value;
}

/** A value from the place file, with strings and numeric arrays shared. */
export const internValue = (value) => (typeof value === "string" ? internString(value) : Array.isArray(value) ? internVector(value) : value);

/** How many distinct values are kept (MEMORY_REPORT). */
export const internStats = () => ({ strings: strings.size, vectors: kept });
