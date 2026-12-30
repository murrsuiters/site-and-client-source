// Shapes, meshes and pictures by asset id, each loaded once: geometry ready
// for the graphics card, textures cut down to a size a phone can hold.
import * as THREE from "three";
import { phone } from "./quality.js";
import { parseMesh, faceGeometry } from "../../../website/public/portal/avatar-render.js";

/** The url of a content id ("rbxassetid://1", "http://www.roblox.com/asset/?id=1", "rbxasset://textures/x.png"), or null. */
export function urlOf(content) {
  if (!content) return null;
  const s = String(content);
  if (s.startsWith("/")) return s;
  const file = /^rbxasset:\/\/(.+)$/i.exec(s);
  if (file) return `/webclient/content/${file[1].replace(/\\/g, "/").replace(/^(Textures|Fonts|Sounds|Sky)\//, (m) => m.toLowerCase()).replaceAll("@", "%40")}`;
  const id = /^rbxassetid:\/\/(\d+)|[?&]id=(\d+)|^(\d+)$/i.exec(s);
  return id ? `/v1/asset?id=${id[1] ?? id[2] ?? id[3]}` : null;
}

export const stats = { waiting: 0, failed: 0, textureBytes: 0, geometryBytes: 0, geometries: 0, textures: 0 };

// A few downloads at a time, what is closest to being seen first (lower number).
const queue = [];
let running = 0;
function pump() {
  while (running < 10 && queue.length) {
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].rank < queue[best].rank) best = i;
    const job = queue.splice(best, 1)[0];
    running++;
    job.run().then(job.resolve, job.reject).finally(() => { running--; stats.waiting--; pump(); });
  }
}
function queued(rank, run) {
  stats.waiting++;
  return new Promise((resolve, reject) => { queue.push({ rank, run, resolve, reject }); pump(); });
}
const pause = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));
/** A file, read by `read`. A download that breaks off (a phone's connection does) is tried again; one the site doesn't have is not. */
async function get(url, read) {
  for (let tries = 1; ; tries++) {
    let gone = false;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) { gone = response.status >= 400 && response.status < 500 && ![408, 425, 429].includes(response.status); throw new Error(`${url}: ${response.status}`); }
      return await read(response);
    } catch (error) {
      if (gone || tries >= 5) throw error;
      await pause(2 ** (tries - 1) * (0.75 + Math.random() / 2));
    }
  }
}

/**
 * Loads into an entry. One that didn't come (its connection broke, or the site hadn't got the file yet: an avatar's
 * item is copied to it while its player joins) is marked failed, asked for again a few times, and drawn when it comes.
 */
let late = null;
export const onLate = (f) => { late = f; };
const AGAIN = [3, 8, 20, 45, 90];
function load(e, rank, run) {
  const go = () => queued(rank, run).then(() => { if (e.failed) { e.failed = false; stats.failed--; late?.(e); } });
  const again = (n) => { if (n < AGAIN.length) setTimeout(() => go().catch(() => again(n + 1)), AGAIN[n] * 1000); };
  e.wait = go().catch((error) => { e.failed = true; stats.failed++; console.warn(String(error.message ?? error)); again(0); });
}

// ---- geometry --------------------------------------------------------------------
function build({ positions, normals, uvs, indices, coarser, colors, skin, tiled }) {
  const g = new THREE.BufferGeometry();
  const count = positions.length / 3;
  for (let i = 0; i < positions.length; i++) if (!Number.isFinite(positions[i])) positions[i] = 0; // (a few old meshes have broken points)
  g.setAttribute("position", new THREE.BufferAttribute(positions instanceof Float32Array ? positions : new Float32Array(positions), 3));
  // Normals as bytes: a quarter of the size, and nobody can see the difference.
  const n = new Int8Array(count * 4);
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) n[i * 4 + k] = Math.max(-127, Math.min(127, Math.round(normals[i * 3 + k] * 127)));
  g.setAttribute("normal", new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(n, 4), 3, 0, true));
  if (uvs) g.setAttribute("uv", new THREE.BufferAttribute(uvs instanceof Float32Array ? uvs : new Float32Array(uvs), 2));
  if (colors) g.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
  if (tiled) g.setAttribute("aTiled", new THREE.BufferAttribute(new Float32Array(tiled), 4));
  if (skin && skin.bones.length < 256) { g.setAttribute("pullBy", new THREE.BufferAttribute(skin.index, 4)); g.setAttribute("pull", new THREE.BufferAttribute(skin.weight, 4, true)); g.userData.bones = skin.bones; }
  // A dense mesh's coarser levels of detail lie behind it in one list (levels: [first, how many] of each), for when it is small on the screen (scene.js).
  const more = indices.length > 4500 ? (coarser ?? []).filter((c) => c.length && c.length < indices.length * 0.8 && c.every((v) => v < count)) : [], list = new (count < 65536 ? Uint16Array : Uint32Array)(more.reduce((n, c) => n + c.length, indices.length));
  list.set(indices); g.setIndex(new THREE.BufferAttribute(list.subarray(0, indices.length), 1));
  if (more.length) {
    const levels = [[0, indices.length]]; let at = indices.length;
    for (const c of more) { list.set(c, at); levels.push([at, c.length]); at += c.length; }
    g.userData.levels = levels; g.userData.list = new THREE.BufferAttribute(list, 1);
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  stats.geometries++;
  stats.geometryBytes += count * (12 + 4 + (uvs ? 8 : 0) + (colors ? 3 : 0)) + list.byteLength;
  return g;
}

/** Flat polygons (corners counter-clockwise from outside) as one geometry. */
function polygons(faces) {
  const positions = [], normals = [], uvs = [], indices = [];
  for (const corners of faces) {
    const [a, b, c] = corners.map((p) => new THREE.Vector3(...p));
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    const base = positions.length / 3;
    corners.forEach((p, i) => { positions.push(...p); normals.push(n.x, n.y, n.z); uvs.push(i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0); });
    for (let i = 2; i < corners.length; i++) indices.push(base, base + i - 1, base + i);
  }
  return { positions, normals, uvs, indices };
}
/** Beams between points: [from, to, a side's direction, its width, its depth], as polygons() takes them. */
function beams(list) {
  const V = (p) => new THREE.Vector3(...p), faces = [];
  for (const [a, b, side, wide, deep] of list) {
    const p = V(a), q = V(b), u = V(side).normalize().multiplyScalar(wide / 2), v = q.clone().sub(p).cross(u).normalize().multiplyScalar(deep / 2);
    const [c0, c1] = [p, q].map((o) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([k, l]) => o.clone().addScaledVector(u, k).addScaledVector(v, l).toArray()));
    faces.push([...c0].reverse(), c1);
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; faces.push([c0[i], c0[j], c1[j], c1[i]]); }
  }
  return polygons(faces);
}
/** A TrussPart, in studs: posts at its corners, a frame around every 2 studs and a slanting beam across each side of it (Enum.Style: 0 every other way, 1 all the same way, 2 none). */
function truss(size, style) {
  const t = 0.28, at = (i, k) => Math.min(size[i], 2) / 2 * k - t / 2 * k, long = size[1] >= size[0] && size[1] >= size[2] ? 1 : size[0] >= size[2] ? 0 : 2, [i, j] = [0, 1, 2].filter((k) => k !== long), h = size[long] / 2, list = [];
  const point = (a, b, c) => { const p = [0, 0, 0]; p[i] = a; p[j] = b; p[long] = c; return p; }, way = (k) => [0, 1, 2].map((n) => (n === k ? 1 : 0));
  for (const a of [-1, 1]) for (const b of [-1, 1]) list.push([point(at(i, a), at(j, b), -h), point(at(i, a), at(j, b), h), way(i), t, t]);
  const cells = Math.max(1, Math.round(h));
  for (let n = 0; n < cells; n++) {
    const low = -h + n * h * 2 / cells, high = low + h * 2 / cells, lean = style === 1 || n % 2 === 0 ? 1 : -1;
    for (const k of [-1, 1]) {
      for (const c of [low + t / 2, high - t / 2]) list.push([point(-at(i, 1), at(j, k), c), point(at(i, 1), at(j, k), c), way(long), t, t], [point(at(i, k), -at(j, 1), c), point(at(i, k), at(j, 1), c), way(long), t, t]);
      if (style !== 2) list.push([point(-at(i, lean), at(j, k), low + t / 2), point(at(i, lean), at(j, k), high - t / 2), way(j), t / 2, t], [point(at(i, k), -at(j, lean), low + t / 2), point(at(i, k), at(j, lean), high - t / 2), way(i), t / 2, t]);
    }
  }
  return beams(list);
}
const h = 0.5, R2 = Math.SQRT2;
// How a material's picture lies on a shape, as Roblox has it: how far along it a point is, from the left and from the top, by the row of the table in
// look.js (TILED_AS): +X, +Y, +Z, -X, -Y, -Z, and the slopes that face -Z, +Z and -X.
const SPOTS = [([, y, z]) => [h - z, h - y], ([x, , z]) => [h - x, h - z], ([x, y]) => [x + h, h - y], ([, y, z]) => [z + h, h - y], ([x, , z]) => [h - x, z + h], ([x, y]) => [h - x, h - y],
  ([x, y]) => [h - x, (h - y) * R2], ([x, y]) => [x + h, (h - y) * R2], ([, y, z]) => [z + h, (h - y) * R2]];
/** polygons() whose faces lie by these rows. */
const laid = (rows, faces) => ({ ...polygons(faces), tiled: faces.flatMap((corners, i) => corners.flatMap((p) => [...SPOTS[rows[i]](p), rows[i], 2])) });
// The sides of a cube by row: outwards, right and up as seen from outside.
const CUBE = [[[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, -1, 0], [-1, 0, 0], [0, 0, -1]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]];
/** Roblox's round shapes: a cube's sides in 6 strips each way (a cylinder's only around it), pushed out to the round; the picture lies as on the cube. */
function round(ball) {
  const positions = [], normals = [], tiled = [], uvs = [], indices = [], add = (p, n, t, row) => { positions.push(...p); normals.push(...n); uvs.push(t[0], 1 - t[1]); tiled.push(...t, row, 2); };
  CUBE.forEach(([n, r, u], row) => {
    if (!ball && n[0]) return;
    const across = ball || !r[0] ? 6 : 1, up = ball || !u[0] ? 6 : 1, base = positions.length / 3;
    for (let j = 0; j <= up; j++) for (let i = 0; i <= across; i++) {
      const c = n.map((v, k) => v * h + r[k] * (i / across - h) + u[k] * (j / up - h)), len = ball ? Math.hypot(...c) : Math.hypot(c[1], c[2]), d = c.map((v, k) => (ball || k ? v / len : 0));
      add(d.map((v, k) => (ball || k ? v * h : c[0])), d, SPOTS[row](c), row);
    }
    for (let j = 0; j < up; j++) for (let i = 0; i < across; i++) { const a = base + j * (across + 1) + i, b = a + across + 1; indices.push(a, a + 1, b + 1, a, b + 1, b); }
  });
  if (!ball) for (const row of [0, 3]) {
    const x = row ? -1 : 1, base = positions.length / 3, rim = [];
    for (let i = 0; i < 24; i++) { const c = [1, i % 6 / 3 - 1], len = Math.hypot(...c) / h; for (let n = Math.floor(i / 6); n > 0; n--) c.unshift(-c.pop()); rim.push([x * h, c[0] / len, c[1] * x / len]); }
    for (const p of [[x * h, 0, 0], ...rim]) add(p, [x, 0, 0], SPOTS[row](p), row);
    for (let i = 0; i < rim.length; i++) indices.push(base, base + 1 + i, base + 1 + (i + 1) % rim.length);
  }
  return { positions, normals, uvs, indices, tiled };
}
const SHAPES = {
  box: () => laid([0, 1, 2, 3, 4, 5], CUBE.map(([n, r, u]) => [[-h, -h], [h, -h], [h, h], [-h, h]].map(([a, b]) => n.map((v, k) => v * h + r[k] * a + u[k] * b)))),
  ball: () => round(true),
  cylinder: () => round(false), // along X
  // The slope rises from the front (-Z) to the back (+Z).
  wedge: () => laid([4, 2, 6, 3, 0], [[[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]], [[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]],
    [[-h, -h, -h], [-h, h, h], [h, h, h], [h, -h, -h]], [[-h, -h, -h], [-h, -h, h], [-h, h, h]], [[h, -h, -h], [h, h, h], [h, -h, h]]]),
  // The high corner is at +X, -Z.
  corner: () => laid([4, 0, 5, 8, 7], [[[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]], [[h, -h, -h], [h, h, -h], [h, -h, h]], [[h, -h, -h], [-h, -h, -h], [h, h, -h]],
    [[-h, -h, -h], [-h, -h, h], [h, h, -h]], [[-h, -h, h], [h, -h, h], [h, h, -h]]]),
  quad: () => ({ positions: [-h, -h, 0, h, -h, 0, h, h, 0, -h, h, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], uvs: [0, 0, 1, 0, 1, 1, 0, 1], indices: [0, 1, 2, 0, 2, 3] }),
  face: () => faceGeometry()
};
const geometries = new Map(); // key -> { g: geometry or null while loading, wait: promise, failed }

export function shape(name) {
  let e = geometries.get(name);
  if (!e) geometries.set(name, (e = { key: name, g: build(SHAPES[name]()) }));
  return e;
}
/** A truss's geometry entry, in studs: one for every size and style there is. */
export function trussShape(size, style = 0) {
  const key = `truss:${size.map((v) => Math.round(v * 100) / 100)}:${style}`;
  let e = geometries.get(key);
  if (!e) geometries.set(key, (e = { key, g: build(truss(size, style)) }));
  return e;
}
/** A mesh asset's geometry entry: e.g is null until it has arrived (e.wait). */
export function mesh(url, rank = 0) {
  let e = geometries.get(url);
  if (e) return e;
  e = { key: url, g: null };
  load(e, rank, async () => { e.g = build(await parseMesh(await get(url, (r) => r.arrayBuffer()))); });
  geometries.set(url, e);
  return e;
}

// A union's saved geometry: "CSGMDL" version 2, every byte turned with a
// repeating key; vertices of 84 bytes (position, normal, colour, ...).
const KEY = [86, 46, 110, 88, 49, 32, 48, 4, 52, 105, 12, 119, 12, 1, 94, 0, 26, 96, 55, 105, 29, 82, 43, 7, 79, 36, 89, 101, 83, 4, 122];
export function parseUnion(data) {
  const plain = String.fromCharCode(...data.subarray(0, 6)) === "CSGMDL";
  const b = plain ? data : data.map((v, i) => v ^ KEY[i % 31]);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const version = v.getUint32(6, true);
  if (version === 5) return parseUnion5(data);
  if (String.fromCharCode(...b.subarray(0, 6)) !== "CSGMDL" || (version !== 2 && version !== 4)) throw new Error(`union geometry version ${version}`);
  const count = v.getUint32(42, true), stride = v.getUint32(46, true);
  const at = 50, faces = at + count * stride;
  const n = v.getUint32(faces, true);
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), colors = new Uint8Array(count * 3), indices = new Uint32Array(n);
  for (let i = 0; i < count; i++) {
    const o = at + i * stride;
    for (let k = 0; k < 3; k++) {
      positions[i * 3 + k] = v.getFloat32(o + k * 4, true);
      normals[i * 3 + k] = v.getFloat32(o + 12 + k * 4, true);
      colors[i * 3 + k] = b[o + 24 + k];
    }
  }
  for (let i = 0; i < n; i++) indices[i] = v.getUint32(faces + 4 + i * 4, true);
  return { positions, normals, colors, indices };
}
/**
 * Version 5: only the first 10 bytes are turned. Then lists, each with a u16
 * count: positions (3 f32), normals (u32 bytes, 3 u16 around 0x7fff), colours
 * (rgba), sides (u8), texture coordinates (2 f32), tangents (as normals); then
 * the corners: u32 count, u32 bytes, each the step from the one before (7
 * bits, or 23 bits big-endian after a set top bit), and where each level of
 * detail ends (u8 count, u32 each).
 */
function parseUnion5(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 10;
  const u16 = () => { o += 2; return v.getUint16(o - 2, true); }, u32 = () => { o += 4; return v.getUint32(o - 4, true); };
  const count = u16(), positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), colors = new Uint8Array(count * 3);
  for (let i = 0; i < count * 3; i++, o += 4) positions[i] = v.getFloat32(o, true);
  const n = u16(), nBytes = u32();
  for (let i = 0; i < n * 3; i++) normals[i] = (v.getUint16(o + i * 2, true) - 0x7fff) / 0x7fff;
  o += nBytes;
  const c = u16();
  for (let i = 0; i < c; i++, o += 4) for (let k = 0; k < 3; k++) colors[i * 3 + k] = b[o + k];
  const skip = (n) => { o += n; };
  skip(u16());
  skip(u16() * 8);
  u16();
  skip(u32());
  const corners = u32(), end = u32() + o, all = new Uint32Array(corners);
  for (let i = 0, at = 0; i < corners; i++) {
    const first = b[o++];
    if (first & 0x80) { const w = ((first & 0x7f) << 16) | (b[o] << 8) | b[o + 1]; o += 2; at += w >= 0x400000 ? w - 0x800000 : w; }
    else at += first >= 64 ? first - 128 : first;
    all[i] = at;
  }
  o = end;
  const levels = b[o++], ends = Array.from({ length: levels }, u32);
  return { positions, normals, colors, indices: levels > 1 && ends[1] ? all.subarray(ends[0], ends[1]) : all };
}
/** A union's geometry entry, shared by every copy with the same bytes. */
export function union(data) {
  let hash = 2166136261;
  for (let i = 50; i < data.length; i += Math.max(1, data.length >> 9)) hash = Math.imul(hash ^ data[i], 16777619);
  const key = `union:${data.length}:${hash >>> 0}`;
  let e = geometries.get(key);
  if (!e) {
    e = { key, g: null };
    try { e.g = build(parseUnion(data)); } catch (error) { e.failed = true; stats.failed++; console.warn(String(error.message ?? error)); }
    geometries.set(key, e);
  }
  return e;
}

// ---- pictures --------------------------------------------------------------------
export let textureLimit = 512;
/** Raised in the middle of a game, the pictures that were cut down to less come again, a few at a time, and take the place of the small ones. */
export async function setTextureLimit(n) {
  const was = textureLimit; textureLimit = n; if (!(n > was)) return;
  const small = [...textures.values()].filter((e) => e.t && e.again); await Promise.all([0, 1, 2, 3].map(async () => { while (small.length && textureLimit === n) await small.pop().again(); }));
}
const textures = new Map();
const picture = (blob, w, h, over) => createImageBitmap(blob, { imageOrientation: "flipY", premultiplyAlpha: over ? "premultiply" : "none", colorSpaceConversion: "none", ...(w ? { resizeWidth: w, resizeHeight: h, resizeQuality: "medium" } : {}) });
function finish(t, width, height) {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  stats.textures++;
  stats.textureBytes += width * height * 4 * 4 / 3;
  return t;
}
/** A picture's entry: e.t is its texture once it has arrived (e.wait), e.clear whether it has see-through parts. */
/** least: at least this many pixels are kept, whatever the limit (a picture asked for in two sizes is held in both). over: its colours come multiplied by
 *  how solid they are (e.over), so that nothing of the black (or whatever is there) of its see-through parts gets into its smaller sizes. */
export function texture(url, rank = 0, least = 0, over = false) {
  const limit = Math.max(least, textureLimit), key = (limit > textureLimit ? `${url}|${limit}` : url) + (over ? "|over" : "");
  let e = textures.get(key);
  if (e) return e;
  e = { key, t: null, over };
  load(e, rank, async () => {
    const image = await sized(url, limit, over);
    const t = new THREE.Texture(image);
    t.flipY = false; // turned already
    t.needsUpdate = true;
    const { width, height } = image;
    t.onUpdate = () => { image.close(); t.onUpdate = null; }; // on the graphics card: the copy in memory can go
    e.t = finish(t, width, height);
    if (limit === textureLimit && Math.max(width, height) >= limit) e.again = async () => {
      try {
        const bigger = await sized(url, textureLimit, over); if (Math.max(bigger.width, bigger.height) <= Math.max(width, height)) { bigger.close(); return; }
        stats.textureBytes += (bigger.width * bigger.height - width * height) * 4 * 4 / 3; e.again = null;
        t.dispose(); t.image = bigger; t.onUpdate = () => { bigger.close(); t.onUpdate = null; }; t.needsUpdate = true;
      } catch (error) { console.warn(String(error.message ?? error)); } // (the small one stays)
    };
  });
  textures.set(key, e);
  return e;
}
async function sized(url, limit, over) {
  const blob = await get(url, (r) => r.blob());
  let image = await picture(blob, 0, 0, over);
  const scale = Math.min(1, limit / Math.max(image.width, image.height));
  if (scale < 1) { const small = await picture(blob, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)), over); image.close(); image = small; }
  return image;
}
/** A made picture lacked something it is made of: made again in a while. */
const remakes = new Map();
export function remake(key) {
  const n = remakes.get(key) ?? 0;
  if (n >= AGAIN.length) return;
  setTimeout(() => { remakes.set(key, n + 1); const e = textures.get(key); textures.delete(key); if (e) { late?.(e); setTimeout(() => e.t?.dispose(), 10_000); } }, AGAIN[n] * 1000);
}
/** How many times it was made again (its material is a new one each time). */
export const remade = (key) => remakes.get(key) ?? 0;
/** A picture made here ({ width, height, data } RGBA, top row first), under its own key. */
export function madeTexture(key, make) {
  let e = textures.get(key);
  if (e) return e;
  e = { key, t: null };
  e.wait = make().then((image) => {
    if (!image) { e.failed = true; return; }
    const t = new THREE.DataTexture(new Uint8Array(image.data.buffer.slice(0)), image.width, image.height);
    t.flipY = true;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    e.t = finish(t, image.width, image.height);
  }).catch((error) => { e.failed = true; console.warn(String(error.message ?? error)); });
  textures.set(key, e);
  return e;
}
export function dropSky(t) { t.dispose(); stats.textureBytes -= 8 * t.side * t.side * 4; }
/** Six pictures as a sky (right, left, up, down, back, front), or null. */
export async function skyTexture(urls) {
  try {
    const files = await Promise.all(urls.map((url) => get(url, (r) => r.blob())));
    let side = 512;
    if (!phone) { const first = await createImageBitmap(files[0]); side = Math.min(1024, Math.max(512, first.width)); first.close(); }
    const images = await Promise.all(files.map((file) => createImageBitmap(file, { resizeWidth: side, resizeHeight: side })));
    // Roblox lays the picture above and the one below a quarter turn from how a cube of pictures has them.
    for (const [n, turn] of [[2, -1], [3, 1]]) {
      const canvas = Object.assign(document.createElement("canvas"), { width: side, height: side }), g = canvas.getContext("2d");
      g.translate(side / 2, side / 2); g.rotate(turn * Math.PI / 2); g.drawImage(images[n], -side / 2, -side / 2);
      images[n].close(); images[n] = canvas;
    }
    const t = new THREE.CubeTexture(images);
    t.needsUpdate = true; t.side = side;
    stats.textureBytes += 8 * side * side * 4;
    return t;
  } catch (error) { console.warn(String(error.message ?? error)); return null; }
}
