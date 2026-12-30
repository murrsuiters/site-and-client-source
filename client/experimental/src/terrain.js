// Smooth terrain: the cells (4 studs, a material and how full each is) as a
// surface through the points where the filling crosses one half ("surface
// nets": one corner per mixed cube, a quad across every crossing edge).
import * as THREE from "three";
import { dress, groundOf, groundTints, shadeOf } from "./look.js";
import { Water } from "./water.js";

// The server's chunks are 16 cells a side; the surface is made in blocks of 4 x 4 x 4 of them (256 studs), one thing to draw each.
// Water lies this much lower than ground of the same cells would (studs): a full cell's stands at its top. (This and the rest of surface() is as the engine's own triangles are.)
const LOWER = 2;
const E = new THREE.Vector3();
const BLOCK = 4, SIDE = 16 * BLOCK;
// Roblox's default colours by material number (server/gameserver/terrain.mjs MATERIALS), used where the place sets none.
const COLORS = [[0, 0, 0], [12, 84, 92], [106, 127, 63], [63, 127, 107], [127, 102, 63], [138, 86, 62], [143, 126, 95], [139, 109, 79], [102, 108, 111], [101, 176, 234],
  [195, 199, 218], [137, 90, 71], [58, 46, 36], [30, 30, 37], [102, 92, 59], [232, 156, 74], [115, 123, 107], [132, 123, 90], [129, 194, 224], [115, 132, 74], [198, 189, 181], [206, 173, 148], [148, 148, 140]];
const keyOf = (x, y, z) => `${x},${y},${z}`;

export class Terrain {
  constructor(scene) {
    this.scene = scene;
    this.chunks = new Map(); // "x,y,z" -> { x, y, z, mat, occ }
    this.meshes = new Map(); // "x,y,z" -> { ground, water }
    this.dirty = new Set(); this.changed = 0;
    this.sea = new Water(); this.water = this.sea.material;
    this.look = dress(new THREE.MeshLambertMaterial(), "terrain"); groundTints(COLORS);
    this.onGround = null; // (key, its mesh or null): the ground to walk on changed (userData.fine: its surface)
  }
  /** Low Graphics went on or off: the water is made of something else. */
  refit() { this.sea.fit(); this.water = this.sea.material; for (const { water } of this.meshes.values()) if (water) water.material = this.water; }
  settings(p) {
    this.sea.settings(p);
    if (p.MaterialColors?.length >= 69) groundTints(COLORS.map((c, i) => { const own = [...p.MaterialColors.subarray(i * 3, i * 3 + 3)]; return i > 1 && own.some(Boolean) ? own : c; }));
  }
  add(chunks) {
    this.changed++;
    for (const c of chunks) {
      if (c.mat) this.chunks.set(keyOf(c.x, c.y, c.z), c); else this.chunks.delete(keyOf(c.x, c.y, c.z));
      // Its cells shape the surface of the chunks around it too.
      for (let i = 0; i < 27; i++) this.dirty.add(keyOf(Math.floor((c.x + i % 3 - 1) / BLOCK), Math.floor((c.y + Math.floor(i / 3) % 3 - 1) / BLOCK), Math.floor((c.z + Math.floor(i / 9) - 1) / BLOCK)));
    }
  }
  /** How high the water stands over (or just under) a place, or null where there is none. */
  waterTop({ x, y, z }) {
    const X = Math.floor(x / 4), Z = Math.floor(z / 4);
    const wet = (Y) => { const c = this.chunks.get(keyOf(X >> 4, Y >> 4, Z >> 4)), i = (X & 15) + 16 * ((Z & 15) + 16 * (Y & 15)); return c?.mat[i] === 1 ? (c.occ[i] + 1) / 256 : 0; };
    let Y = Math.floor(y / 4);
    if (!wet(Y) && !wet(--Y)) return null;
    for (let n = 0; n < 256 && wet(Y + 1); n++) Y++;
    return Y * 4 + 2 + wet(Y) * 4 - LOWER; // as surface() draws it
  }
  /** Rebuild changed chunks for up to `ms`, the nearest to `eye` first. Returns how many are left. */
  work(ms, eye) {
    if (!this.dirty.size) return 0;
    const end = performance.now() + ms;
    const list = [...this.dirty];
    if (eye) {
      const far = (k) => { const [x, y, z] = k.split(","); return (x * 256 + 128 - eye.x) ** 2 + (y * 256 + 128 - eye.y) ** 2 + (z * 256 + 128 - eye.z) ** 2; };
      const d = new Map(list.map((k) => [k, far(k)]));
      list.sort((a, b) => d.get(a) - d.get(b));
    }
    for (const k of list) { this.dirty.delete(k); this.build(k); if (performance.now() > end) break; }
    return this.dirty.size;
  }

  /**
   * Blocks further from `eye` than `far` are drawn with fewer triangles, and those three times as far with fewer still. The ground is drawn
   * after the parts and the nearest first: what stands on it or in front of it hides it, and what is hidden costs nothing.
   */
  detail(eye, far) {
    let made = 0; // (a few milliseconds each: two at a time)
    for (const entry of this.meshes.values()) for (const m of [entry.ground, entry.water]) {
      if (!m) continue;
      const u = m.userData, d = u.box.distanceToPoint(E.copy(eye).sub(m.position)), was = u.level;
      const level = d > far * 3 + (was === 2 ? -20 : 20) ? 2 : d > far + (was >= 1 ? -20 : 20) ? 1 : 0;
      if (level !== was && (u.levels[level] || made++ < 2)) {
        m.geometry = u.levels[level] ??= facets(level ? coarser(u.fine, 8 << (level - 1)) : u.fine); u.level = level;
        if (!was) { u.levels[0].dispose(); u.levels[0] = null; } // (the biggest, and quickly made again)
      }
      if (m === entry.ground) m.renderOrder = 0.1 + Math.min(0.8, d / 10000);
    }
  }

  build(k) {
    const [cx, cy, cz] = k.split(",").map(Number);
    // The chunk's cells and one more on every side.
    const N = SIDE + 2, near = [];
    let any = false;
    const Q = BLOCK + 2;
    for (let i = 0; i < Q ** 3; i++) { const c = this.chunks.get(keyOf(cx * BLOCK + i % Q - 1, cy * BLOCK + Math.floor(i / Q) % Q - 1, cz * BLOCK + Math.floor(i / (Q * Q)) - 1)); near.push(c); if (c) any = true; }
    const old = this.meshes.get(k);
    if (old) { for (const m of [old.ground, old.water]) if (m) { this.scene.remove(m); for (const g of m.userData.levels) g?.dispose(); } this.meshes.delete(k); if (old.ground) this.onGround?.(k, null); }
    if (!any) return;
    const mat = new Uint8Array(N ** 3), solid = new Float32Array(N ** 3), wet = new Float32Array(N ** 3);
    let hasSolid = false, hasWet = false;
    for (let y = 0, o = 0; y < N; y++) for (let z = 0; z < N; z++) for (let x = 0; x < N; x++, o++) {
      const c = near[((x + 15) >> 4) + Q * ((y + 15) >> 4) + Q * Q * ((z + 15) >> 4)];
      if (!c) continue;
      const i = ((x + 15) & 15) + 16 * (((z + 15) & 15) + 16 * ((y + 15) & 15)), m = c.mat[i];
      if (!m) continue;
      const f = (c.occ[i] + 1) / 256;
      mat[o] = m;
      if (m === 1) { wet[o] = f; hasWet = true; } else { solid[o] = f; hasSolid = true; }
    }
    // Water goes on one cell into the ground around it, so that no gap shows between them.
    if (hasWet && hasSolid) {
      let near = wet;
      for (const step of [1, N, N * N]) { const on = near.slice(); for (let i = step; i < on.length - step; i++) if (!near[i] && (near[i - step] || near[i + step])) on[i] = 1; near = on; }
      for (let i = 0; i < wet.length; i++) if (solid[i] && near[i]) wet[i] = 1;
    }
    const entry = {};
    const place = (g, material, name) => { if (!g) return; const own = facets(g), m = new THREE.Mesh(own, material); if (name === "water") { m.renderOrder = -1; m.onBeforeRender = (renderer) => this.sea.before(renderer); } m.userData.fine = g; g.computeBoundingBox(); m.userData.box = g.boundingBox; m.userData.levels = [own, null, null]; m.userData.level = 0; m.position.set(cx * 256 - 2, cy * 256 - 2, cz * 256 - 2); m.updateMatrixWorld(); m.matrixAutoUpdate = false; if (name === "ground") { m.layers.enable(1); m.layers.enable(2); m.userData.shade = shadeOf(); } this.scene.add(m); entry[name] = m; };
    if (hasSolid) place(this.surface(solid, mat, N, true, [cx * SIDE - 1, cy * SIDE - 1, cz * SIDE - 1]), this.look, "ground");
    if (hasWet) this.sea.wanted();
    if (hasWet) place(this.surface(wet, mat, N, false, [cx * SIDE - 1, cy * SIDE - 1, cz * SIDE - 1]), this.water, "water");
    if (entry.ground || entry.water) this.meshes.set(k, entry);
    if (entry.ground) this.onGround?.(k, entry.ground);
  }

  /** The surface where `f` crosses one half; for the ground also what each corner is made of and how its picture is laid (cells from `from` on). */
  surface(f, mat, N, ground, from) {
    // Any filled cell is inside. The surface leaves it towards an empty one by as much of the way as
    // it is full: a full cell reaches the middle of the next (measured on photos of the full client).
    const X = 1, Z = N, Y = N * N;
    const corner = new Int32Array(N ** 3).fill(-1);
    const positions = [], normals = [], kinds = [], indices = [], cells = [];
    const at = (x, y, z) => x + N * (z + N * y);
    for (let y = 0; y < N - 1; y++) for (let z = 0; z < N - 1; z++) for (let x = 0; x < N - 1; x++) {
      const o = at(x, y, z);
      if (f[o] === 0 && f[o + X] === 0 && f[o + Y] === 0 && f[o + Z] === 0 && f[o + X + Y] === 0 && f[o + Y + Z] === 0 && f[o + X + Z] === 0 && f[o + X + Y + Z] === 0) continue;
      let mask = 0;
      for (let i = 0; i < 8; i++) if (f[o + (i & 1) * X + ((i >> 1) & 1) * Y + ((i >> 2) & 1) * Z] > 0) mask |= 1 << i;
      if (mask === 0 || mask === 255) continue;
      let px = 0, py = 0, pz = 0, n = 0;
      for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) {
        const b = a | bit;
        if (a & bit || ((mask >> a) & 1) === ((mask >> b) & 1)) continue;
        const fa = f[o + (a & 1) * X + ((a >> 1) & 1) * Y + ((a >> 2) & 1) * Z], fb = f[o + (b & 1) * X + ((b >> 1) & 1) * Y + ((b >> 2) & 1) * Z];
        const t = fa > 0 ? fa : 1 - fb;
        px += (a & 1) + (bit === 1 ? t : 0); py += ((a >> 1) & 1) + (bit === 2 ? t : 0); pz += ((a >> 2) & 1) + (bit === 4 ? t : 0);
        n++;
      }
      corner[o] = positions.length / 3; cells.push(x, y, z);
      positions.push((x + px / n) * 4, (y + py / n) * 4, (z + pz / n) * 4);
      // Outwards: from the fuller side to the emptier one.
      let nx = 0, ny = 0, nz = 0;
      for (let i = 0; i < 8; i++) { const v = f[o + (i & 1) * X + ((i >> 1) & 1) * Y + ((i >> 2) & 1) * Z]; nx += i & 1 ? -v : v; ny += i & 2 ? -v : v; nz += i & 4 ? -v : v; }
      const len = Math.hypot(nx, ny, nz) || 1;
      normals.push(nx / len, ny / len, nz / len);
      if (!ground) positions[positions.length - 2] -= LOWER;
      {
        // The fullest of its cells says what it is made of; its normal, which way the picture lies. (Water's waves are as high at the shore as further out.)
        let most = 0, m = 0;
        for (let i = 0; i < 8; i++) { const c = o + (i & 1) * X + ((i >> 1) & 1) * Y + ((i >> 2) & 1) * Z; if (f[c] > most) { most = f[c]; m = mat[c]; } }
        const e = normals.length - 3, way = wayOf(normals[e], normals[e + 1], normals[e + 2]);
        kinds.push(ground ? groundOf(m) + (way < 8 ? 1 : way < 13 ? 0 : 2) : 255, way, rollOf(x + from[0], y + from[1], z + from[2]));
      }
    }
    // A quad across each edge the surface crosses, for the edges that start
    // in this chunk's own cells (1..16 here): each belongs to one chunk.
    const quad = (a, b, c, d, flip) => { if (flip) indices.push(a, d, c, a, c, b); else indices.push(a, b, c, a, c, d); };
    for (let y = 1; y < N - 1; y++) for (let z = 1; z < N - 1; z++) for (let x = 1; x < N - 1; x++) {
      const o = at(x, y, z), inside = f[o] > 0;
      if (inside !== f[o + X] > 0) quad(corner[o - Z], corner[o], corner[o - Y], corner[o - Y - Z], !inside);
      if (inside !== f[o + Y] > 0) quad(corner[o - X], corner[o], corner[o - Z], corner[o - X - Z], !inside);
      if (inside !== f[o + Z] > 0) quad(corner[o - Y], corner[o], corner[o - X], corner[o - X - Y], !inside);
    }
    if (!indices.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    g.userData.kinds = new Uint8Array(kinds); g.userData.cells = new Uint8Array(cells);
    g.setIndex(positions.length / 3 < 65536 ? new THREE.BufferAttribute(new Uint16Array(indices), 1) : new THREE.BufferAttribute(new Uint32Array(indices), 1));
    g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(normals), 3));
    g.computeBoundingSphere();
    return g;
  }
}

// The 18 ways a picture may lie (look.js, "laid"), by the way each faces: four sides, the four between them, up and leaning from it, down and leaning from it.
const h = Math.SQRT1_2, WAYS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [h, 0, h], [-h, 0, h], [h, 0, -h], [-h, 0, -h],
  [0, 1, 0], [h, h, 0], [-h, h, 0], [0, h, h], [0, h, -h], [0, -1, 0], [h, -h, 0], [-h, -h, 0], [0, -h, h], [0, -h, -h]];
function wayOf(x, y, z) {
  let best = -2, way = 0;
  for (let i = 0; i < 18; i++) { const w = WAYS[i], d = x * w[0] + y * w[1] + z * w[2]; if (d > best + 1e-6) { best = d; way = i; } }
  return way;
}
/** A number from 0 to 255 that is a cell's own. */
function rollOf(x, y, z) { let v = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791); v = Math.imul(v ^ (v >>> 13), 0x5bd1e995); return (v ^ (v >>> 15)) & 255; }

/** The ground for drawing: every face with four corners of its own, each knowing all four (look.js). A triangle leaves its fourth out. */
function facets(g) {
  const p = g.attributes.position.array, n = g.attributes.normal.array, k = g.userData.kinds, from = g.index.array, faces = [];
  // Two triangles in a row that share a side were a square (surface()).
  for (let i = 0; i < from.length;) {
    if (from[i] === from[i + 3] && from[i + 2] === from[i + 4]) { faces.push(from[i], from[i + 1], from[i + 2], from[i + 5]); i += 6; }
    else { faces.push(from[i], from[i + 1], from[i + 2], -1); i += 3; }
  }
  const count = faces.length, P = new Float32Array(count * 3), M = new Int8Array(count * 4), of = new Uint8Array(count * 4), way = new Uint8Array(count * 4), roll = new Uint8Array(count * 4), index = [];
  for (let i = 0; i < count; i += 4) {
    const four = faces[i + 3] >= 0;
    index.push(i, i + 1, i + 2); if (four) index.push(i, i + 2, i + 3);
    for (let j = 0; j < 4; j++) {
      const c = j < 3 || four ? faces[i + j] : faces[i], at = i + j;
      for (let e = 0; e < 3; e++) { P[at * 3 + e] = p[c * 3 + e]; M[at * 4 + e] = Math.round(n[c * 3 + e] * 127); }
      for (let to = i; to < i + 4; to++) { of[to * 4 + j] = k[c * 3]; way[to * 4 + j] = k[c * 3 + 1]; roll[to * 4 + j] = k[c * 3 + 2]; }
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(P, 3)); out.setAttribute("normal", new THREE.BufferAttribute(M, 4, true));
  out.setAttribute("aOf", new THREE.BufferAttribute(of, 4)); out.setAttribute("aWay", new THREE.BufferAttribute(way, 4)); out.setAttribute("aRoll", new THREE.BufferAttribute(roll, 4));
  out.setIndex(count > 65535 ? new THREE.BufferAttribute(new Uint32Array(index), 1) : new THREE.BufferAttribute(new Uint16Array(index), 1));
  out.boundingSphere = g.boundingSphere;
  return out;
}

/**
 * The same surface with its points gathered into bigger cubes (`wide` studs; the point nearest each cube's middle stands for all): at 8 about a quarter of the triangles, at 16 a sixteenth. Shares the points.
 * Where a block ends, only the points it shares with its neighbour may stand for the rest: both take the same one then, and no gap opens between them.
 */
function coarser(g, wide) {
  const p = g.attributes.position.array, count = p.length / 3, best = new Map(), cube = new Uint32Array(count), { cells } = g.userData, k = wide / 4;
  const off = (v, row) => (v / 4 - 0.5 - Math.round(row / k) * k) / k, edge = (row) => (row === 0 || row === SIDE ? 1 : 0);
  for (let i = 0; i < count; i++) {
    const a = i * 3, x = cells[a], y = cells[a + 1], z = cells[a + 2], key = Math.round(x / k) + 64 * (Math.round(y / k) + 64 * Math.round(z / k));
    const d = off(p[a], x) ** 2 + off(p[a + 1], y) ** 2 + off(p[a + 2], z) ** 2 - 100 * (edge(x) + edge(y) + edge(z));
    cube[i] = key;
    const b = best.get(key);
    if (!b || d < b.d - 1e-4) best.set(key, { i, d });
  }
  const from = g.index.array, to = [];
  for (let i = 0; i < from.length; i += 3) {
    const a = cube[from[i]], b = cube[from[i + 1]], c = cube[from[i + 2]];
    if (a !== b && b !== c && a !== c) to.push(best.get(a).i, best.get(b).i, best.get(c).i);
  }
  const out = new THREE.BufferGeometry(); out.userData = g.userData;
  for (const name in g.attributes) out.setAttribute(name, g.attributes[name]);
  out.setIndex(new THREE.BufferAttribute(new from.constructor(to), 1));
  out.boundingSphere = g.boundingSphere;
  return out;
}
