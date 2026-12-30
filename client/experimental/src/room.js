// How much sky each place near the camera sees, so that it is darker under a
// roof. Worked out as Roblox's engine does it (measured from its own grid with
// test shapes, client/experimental/README.md): cells of 4 studs, each knowing how much of the
// light its parts stop; from the top layer down, a cell gets the mean of its
// eight neighbours' light in the layer above, less what those cells stop.
// Read a cell and a half off the surface (light.js, openAt). Done a little
// every frame.
import * as THREE from "three";
import { phone } from "./quality.js";
import { U } from "./light.js";

const CELL = 4; let X, Y, Z, LAYER, ALL, STEP; // (STEP: how far the grid moves at a time, in cells)
const grid = () => { X = Z = phone ? 128 : 256; Y = phone ? 40 : 64; LAYER = X * Z; ALL = LAYER * Y; STEP = phone ? 8 : 16; };
const GRAIN = 8, SOLID = new Set(["box", "ball", "cylinder", "wedge", "corner"]);
const HUGE = 200; // studs: a mesh wider than this stops nothing (the engine leaves out 244 and up, and still counts 160)
/** What the picture holds for light 0-255: closer to 1 than it is, as the engine stores it. */
const STORED = Uint8Array.from({ length: 256 }, (_, i) => Math.floor((1 - (1 - i / 255) ** 4) * 252.6));

export class Room {
  constructor(parts, terrain) {
    this.parts = parts; this.terrain = terrain;
    this.whole = new WeakMap(); // a mesh -> the grains it fills
    this.fit(); this.shown();
  }
  /** Its size, with Low Graphics or without. The old picture stays until the new one is worked out. */
  fit() {
    if (X === (phone ? 128 : 256) && this.picture) return;
    grid(); this.at = null; this.seen = -1; this.next = 0; this.job = null; this.spent = 0;
    this.stops = new Uint8Array(ALL); // by layer, row (z), x
    this.light = new Uint8Array(LAYER); this.left = new Uint8Array(LAYER); this.rows = new Uint16Array(LAYER);
    this.picture = new THREE.Data3DTexture(new Uint8Array(ALL), X, Z, Y);
    Object.assign(this.picture, { format: THREE.RedFormat, type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, unpackAlignment: 1 });
  }
  shown() {
    if (U.roomLight.value === this.picture) return;
    U.roomLight.value?.dispose(); U.roomLight.value = this.picture;
    U.roomSize.value.set(1 / (X * CELL), 1 / (Y * CELL), 1 / (Z * CELL));
  }
  /** Goes on with it for up to `ms`; starts over when the camera went elsewhere or the map changed. */
  work(eye, ms) {
    const now = performance.now(), x = eye.x / CELL, y = eye.y / CELL, z = eye.z / CELL, at = this.at;
    const off = at ? Math.max(Math.abs(x - at[0]) / STEP, Math.abs(y - at[1]) / 8, Math.abs(z - at[2]) / STEP) : 9;
    if (!this.job) {
      const stamp = this.parts.changed + this.terrain.changed;
      if (off <= 0.8 && (stamp === this.seen || now < this.next)) return;
      this.seen = stamp; this.spent = 0;
      this.job = this.make([Math.round(x / STEP) * STEP, Math.round(y / 8) * 8, Math.round(z / STEP) * STEP]);
    }
    // (Somewhere else altogether, with nothing known about it yet: quicker.)
    const end = now + (off > 4 ? ms * 4 : ms);
    let done;
    do done = this.job.next().done; while (!done && performance.now() < end);
    this.spent += performance.now() - now;
    if (done) { this.job = null; this.next = performance.now() + Math.max(1500, this.spent * 25); }
  }
  *make(at) {
    const o = [at[0] - X / 2, at[1] - Y / 2, at[2] - Z / 2], [ox, oy, oz] = o, { stops, parts } = this; // (o: the grid's corner, in cells)
    stops.fill(0);
    // The ground.
    for (let cy = oy >> 4; cy <= (oy + Y - 1) >> 4; cy++) for (let cz = oz >> 4; cz <= (oz + Z - 1) >> 4; cz++) {
      for (let cx = ox >> 4; cx <= (ox + X - 1) >> 4; cx++) {
        const c = this.terrain.chunks.get(`${cx},${cy},${cz}`);
        if (!c) continue;
        for (let y = 0; y < 16; y++) { const v = cy * 16 + y - oy; if (v < 0 || v >= Y) continue;
          for (let z = 0; z < 16; z++) { const w = cz * 16 + z - oz; if (w < 0 || w >= Z) continue;
            for (let x = 0; x < 16; x++) { const u = cx * 16 + x - ox, i = x + 16 * (z + 16 * y); if (u >= 0 && u < X && c.mat[i] > 1) stops[u + X * (w + Z * v)] = c.occ[i]; } } }
      }
      yield;
    }
    // The parts, but for those that walk about.
    let n = 0;
    for (const [part, items] of parts.drawn) {
      const p = part.p, share = 1 - (p.Transparency ?? 0);
      if (share <= 0.003 || p.CastShadow === false || !p.CFrame || parts.rigOf(part)) continue;
      for (const item of items) {
        if (!item.batch || item.look.blend || item.look.stain) continue;
        const e = item.matrix.elements, s = item.shape, r = (s.g.boundingSphere?.radius ?? 1) * item.matrix.getMaxScaleOnAxis() / CELL + 1;
        if (Math.abs(e[12] / CELL - ox - X / 2) > X / 2 + r || Math.abs(e[13] / CELL - oy - Y / 2) > Y / 2 + r || Math.abs(e[14] / CELL - oz - Z / 2) > Z / 2 + r) { n += 5; continue; }
        if (SOLID.has(s.key)) n += this.solid(s.key, e, share * 255, o);
        else if (!s.key.startsWith("truss")) n += this.shell(item, share, o); // (trusses let everything through)
        if (n > 1500) { n = 0; yield; }
      }
    }
    // The light, from the top down.
    const { rows } = this, data = this.picture.image.data;
    const { light, left } = this;
    let other = !this.at || at.some((v, k) => v !== this.at[k]); // (anything to send to the graphics card?)
    light.fill(255);
    for (let y = Y - 1; y >= 0; y--) {
      const from = LAYER * y;
      for (let i = 0, j = from; i < LAYER; i++, j++) { const v = light[i], s = stops[j], kept = STORED[v]; if (data[j] !== kept) { data[j] = kept; other = true; } left[i] = v > s ? v - s : 0; }
      for (let z = 0, i = 0; z < Z; z++) {
        const last = i + X - 1;
        rows[i] = 2 * left[i] + left[i + 1]; i++;
        for (; i < last; i++) rows[i] = left[i - 1] + left[i] + left[i + 1];
        rows[i] = left[i - 1] + 2 * left[i]; i++;
      }
      for (let z = 0, i = 0; z < Z; z++) { const up = z ? X : 0, down = z < Z - 1 ? X : 0; for (let x = 0; x < X; x++, i++) light[i] = (rows[i - up] + rows[i] + rows[i + down] - left[i] + 7) >> 3; }
      yield;
    }
    if (other) this.picture.needsUpdate = true;
    this.at = at; this.shown();
    U.roomAt.value.set(ox * CELL, oy * CELL, oz * CELL, 1);
  }
  add(i, v) { const s = this.stops[i] + v + 0.5; this.stops[i] = s > 255 ? 255 : s; }

  /** A block, ball, cylinder or wedge: how much of each cell's light it stops, of `full`. */
  solid(kind, e, full, [ox, oy, oz]) {
    const s = [0, 4, 8].map((k) => Math.max(1e-4, Math.hypot(e[k], e[k + 1], e[k + 2]))), h = s.map((v) => v / 2), least = Math.min(...s), t = Math.min(CELL, least);
    const top = Math.min(4, s[0]) * Math.min(4, s[1]) * Math.min(4, s[2]) / 16 / t;
    if (top * full < 0.5) return 1; // (too small to matter)
    const R = Array.from(e.slice(0, 11), (v, i) => v / s[i >> 2]), r = [0, 1, 2].map((k) => Math.abs(R[k]) * h[0] + Math.abs(R[4 + k]) * h[1] + Math.abs(R[8 + k]) * h[2]);
    // A thin board at a slant reaches as far as the cell's corners do, and stops as much as is seen of it from its broad side.
    const thin = kind === "box" && least < CELL ? s.indexOf(least) : -1, N = thin < 0 ? null : [0, 1, 2].map((k) => Math.abs(R[thin * 4 + k])), most = N ? Math.max(...N) : 1;
    const slant = N && most < 0.9995 && N[1] > 0.3, sine = Math.sqrt(Math.max(0, 1 - most * most));
    const high = slant ? (most + t * sine / 4) * (1 - 0.65 * Math.min(...N)) : 1, zero = slant ? 2 * (N[0] + N[1] + N[2]) + t * (1 - sine) / 2 : 0;
    const o = [ox, oy, oz], size = [X, Y, Z], from = [], to = [], wide = slant ? 3.5 : 2;
    for (let k = 0; k < 3; k++) {
      from[k] = Math.max(0, Math.ceil((e[12 + k] - r[k] - wide) / CELL - 0.5) - o[k]); to[k] = Math.min(size[k] - 1, Math.floor((e[12 + k] + r[k] + wide) / CELL - 0.5) - o[k]);
      if (from[k] > to[k]) return 1;
    }
    const cells = (to[0] - from[0] + 1) * (to[1] - from[1] + 1) * (to[2] - from[2] + 1), middle = (k, i) => (i + o[k] + 0.5) * CELL - e[12 + k];
    const over = (half, l) => { const a = l < 0 ? -l : l, b = Math.min(half, a + 2) - Math.max(-half, a - 2); return b > 0 ? b : 0; };
    if (kind === "box" && !slant && [0, 4, 8].every((k) => Math.max(Math.abs(R[k]), Math.abs(R[k + 1]), Math.abs(R[k + 2])) > 0.9999)) {
      // Straight: each way by itself.
      const by = full / 16 / t, wx = [], X0 = from[0], X1 = to[0];
      for (let x = X0; x <= X1; x++) wx[x] = over(r[0], middle(0, x));
      for (let y = from[1]; y <= to[1]; y++) { const wy = over(r[1], middle(1, y)) * by; if (wy) for (let z = from[2]; z <= to[2]; z++) { const w = wy * over(r[2], middle(2, z)), i = X * (z + Z * y); if (w) for (let x = X0; x <= X1; x++) this.add(i + x, w * wx[x]); } }
      return 1 + cells / 4;
    }
    // A wedge's slopes (unit normals in its own space, and how far a cell reaches along them): the share of a cell below them counts.
    const slopes = (kind === "wedge" ? [[0, 1, -1]] : kind === "corner" ? [[0, 1, 1], [-1, 1, 0]] : []).map((d) => {
      const n = d.map((v, k) => v / s[k]), by = Math.hypot(...n), w = n.map((v) => v / by);
      return [...w, [0, 1, 2].reduce((sum, k) => sum + CELL * Math.abs(w[0] * R[k] + w[1] * R[4 + k] + w[2] * R[8 + k]), 0)];
    });
    const l = [0, 0, 0];
    for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) for (let x = from[0], i = X * (z + Z * y) + x; x <= to[0]; x++, i++) {
      const px = middle(0, x), py = middle(1, y), pz = middle(2, z);
      let v, below = 1;
      for (let k = 0; k < 3; k++) l[k] = px * R[k * 4] + py * R[k * 4 + 1] + pz * R[k * 4 + 2];
      for (const [a, b, c, wide] of slopes) below *= Math.max(0, Math.min(1, 0.5 - (l[0] * a + l[1] * b + l[2] * c) / wide));
      for (let k = 0; k < 3; k++) l[k] = Math.abs(l[k]);
      if (kind === "ball") { const d = Math.hypot(l[0] / h[0], l[1] / h[1], l[2] / h[2]); v = Math.min(1, d < 1e-3 ? least / 4 : (Math.hypot(...l) / d) * (1 - d) / 2); }
      else if (kind === "cylinder" && Math.min(h[1], h[2]) > 1.5) { const d = Math.hypot(l[1] / h[1], l[2] / h[2]), out = d < 1e-3 ? Math.min(h[1], h[2]) : (Math.hypot(l[1], l[2]) / d) * (1 - d); v = Math.max(0, Math.min(1, out / 2)) * over(h[0], l[0]) / Math.min(4, s[0]); }
      else if (slant) { v = high * Math.max(0, Math.min(1, (zero - l[thin]) / t)); for (let k = 0; k < 3; k++) if (k !== thin) v *= over(h[k], l[k]) / 4; }
      else v = below * over(h[0], l[0]) * over(h[1], l[1]) * over(h[2], l[2]) / 16 / t;
      if (v > 0.001) this.add(i, v * full); // (a slanted board's can be over 1, as in the engine)
    }
    return 1 + cells;
  }

  /** A mesh or union. The engine keeps 8 x 8 x 8 cells over its box, those its skin runs through, and each stops half of what a solid one would. */
  shell(item, share, [ox, oy, oz]) {
    const e = item.matrix.elements, old = item.fills;
    if (!old || old.e.some((v, i) => v !== e[i])) item.fills = { e: e.slice(), cells: this.spread(item.shape.g, e) };
    const { cells } = item.fills;
    for (let i = 0; i < cells.length; i += 4) {
      const x = cells[i] - ox, y = cells[i + 1] - oy, z = cells[i + 2] - oz;
      if (x >= 0 && y >= 0 && z >= 0 && x < X && y < Y && z < Z) this.add(x + X * (z + Z * y), cells[i + 3] * share);
    }
    return 5 + cells.length / 8 + (old === item.fills ? 0 : 1000);
  }
  /** Where a mesh at `m` stops light: x, y, z (cells) and how much of 255, over and over. */
  spread(g, m) {
    const { min, max } = g.boundingBox, s = [max.x - min.x, max.y - min.y, max.z - min.z].map((v) => v / GRAIN), full = (this.whole.get(g) ?? this.grains(g));
    // How far a grain reaches along the world's axes, in cells; and its middle's place there.
    const far = [0, 1, 2].map((k) => Math.max(1e-3, (Math.abs(m[k]) * s[0] + Math.abs(m[4 + k]) * s[1] + Math.abs(m[8 + k]) * s[2]) / CELL)), det = Math.abs(m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]));
    const each = 0.5 * 255 * (det * s[0] * s[1] * s[2] / CELL ** 3) / (far[0] * far[1] * far[2]), sum = new Map(), at = [0, 0, 0];
    if (!(each * Math.min(1, far[0]) * Math.min(1, far[1]) * Math.min(1, far[2]) > 0.05)) return new Int16Array(0); // (too small to matter)
    if ([0, 1, 2].some((k) => s[k] * GRAIN * Math.hypot(m[k * 4], m[k * 4 + 1], m[k * 4 + 2]) > HUGE)) return new Int16Array(0);
    for (const i of full) {
      const u = min.x + (i % GRAIN + 0.5) * s[0], v = min.y + ((i / GRAIN | 0) % GRAIN + 0.5) * s[1], w = min.z + ((i / GRAIN / GRAIN | 0) + 0.5) * s[2];
      for (let k = 0; k < 3; k++) at[k] = (m[k] * u + m[4 + k] * v + m[8 + k] * w + m[12 + k]) / CELL - far[k] / 2;
      for (let y = Math.floor(at[1]); y < at[1] + far[1]; y++) { const wy = each * (Math.min(y + 1, at[1] + far[1]) - Math.max(y, at[1]));
        for (let z = Math.floor(at[2]); z < at[2] + far[2]; z++) { const wz = wy * (Math.min(z + 1, at[2] + far[2]) - Math.max(z, at[2]));
          for (let x = Math.floor(at[0]); x < at[0] + far[0]; x++) { const key = (x + 32768) + 65536 * ((z + 32768) + 65536 * (y + 1024)); sum.set(key, (sum.get(key) ?? 0) + wz * (Math.min(x + 1, at[0] + far[0]) - Math.max(x, at[0]))); } } }
    }
    const out = new Int16Array(sum.size * 4);
    let o = 0;
    for (const [key, v] of sum) { out[o] = key % 65536 - 32768; out[o + 1] = Math.floor(key / 65536 / 65536) - 1024; out[o + 2] = Math.floor(key / 65536) % 65536 - 32768; out[o + 3] = Math.min(255, Math.round(v)); o += 4; }
    return out;
  }
  /** Which of a shape's 8 x 8 x 8 grains its skin runs through. */
  grains(g) {
    const p = g.attributes.position, index = g.index, count = (index ? index.count : p.count) / 3, { min, max } = g.boundingBox, by = [max.x - min.x, max.y - min.y, max.z - min.z].map((v) => GRAIN / Math.max(1e-6, v)), full = new Uint8Array(GRAIN ** 3);
    const at = new Float32Array(p.count * 3), low = (v) => (v < 0 ? 0 : v > GRAIN - 1 ? GRAIN - 1 : v | 0);
    for (let i = 0; i < p.count; i++) { at[i * 3] = (p.getX(i) - min.x) * by[0]; at[i * 3 + 1] = (p.getY(i) - min.y) * by[1]; at[i * 3 + 2] = (p.getZ(i) - min.z) * by[2]; }
    for (let t = 0; t < count; t++) {
      const i = 3 * (index ? index.getX(t * 3) : t * 3), j = 3 * (index ? index.getX(t * 3 + 1) : t * 3 + 1), k = 3 * (index ? index.getX(t * 3 + 2) : t * 3 + 2);
      const ux = at[j] - at[i], uy = at[j + 1] - at[i + 1], uz = at[j + 2] - at[i + 2], vx = at[k] - at[i], vy = at[k + 1] - at[i + 1], vz = at[k + 2] - at[i + 2], n = Math.max(1, Math.ceil(Math.sqrt(Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz)) * 3));
      for (let q = 0; q <= n; q++) for (let w = 0; w <= n - q; w++) { const u = q / n, v = w / n; full[low(at[i] + ux * u + vx * v) + GRAIN * (low(at[i + 1] + uy * u + vy * v) + GRAIN * low(at[i + 2] + uz * u + vz * v))] = 1; }
    }
    const out = [];
    for (let i = 0; i < full.length; i++) if (full[i]) out.push(i);
    this.whole.set(g, out);
    return out;
  }
}
