// What the player can stand on and bump into: boxes and balls worked out
// directly, everything else by its triangles (three-mesh-bvh). Found through
// a grid of 32-stud cells, so only what is near is ever looked at.
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { matrixOf } from "./scene.js";
import { shape } from "./assets.js";

const CELL = 32, MANY = 512;
const A = new THREE.Vector3(), B = new THREE.Vector3(), D = new THREE.Vector3(), BOX = new THREE.Box3(), RAY = new THREE.Ray(), T = new THREE.Triangle(), HIT = new THREE.Vector3();

/** A cell's name in the grid, as a number: made for every cell every ray goes by. (Two far apart may share one: what is in it is looked at anyway.) */
const cell = (x, y, z) => ((x & 0x1ffff) * 0x20000 + (y & 0x1ffff)) * 0x20000 + (z & 0x1ffff);
/** Whether a ray meets a box within `max`; into: one over its direction. */
function meets(box, from, into, max) {
  const { min, max: top } = box;
  let a = (min.x - from.x) * into.x, b = (top.x - from.x) * into.x, near = a < b ? a : b, far = a < b ? b : a;
  a = (min.y - from.y) * into.y; b = (top.y - from.y) * into.y; near = Math.max(near, a < b ? a : b); far = Math.min(far, a < b ? b : a);
  a = (min.z - from.z) * into.z; b = (top.z - from.z) * into.z; near = Math.max(near, a < b ? a : b); far = Math.min(far, a < b ? b : a);
  return near <= far + 1e-3 && far >= -1e-3 && near <= max + 1e-3;
}
const INTO = new THREE.Vector3(), LIST = [];
const solidOnly = (c) => c.solid;
export const treeOf = (g) => (g.boundsTree ??= new MeshBVH(g, { maxLeafSize: 8 }));

export class Colliders {
  constructor() {
    this.cells = new Map();
    this.big = new Set(); // things over many cells
    this.byKey = new Map(); // part or terrain chunk -> collider
    this.stamp = 0;
    this.version = 0; // changes with what is in here (not when something only moves: follow)
  }
  remove(key) {
    const c = this.byKey.get(key);
    if (!c) return;
    this.version++;
    this.byKey.delete(key);
    this.lift(c);
  }
  lift(c) { if (c.cells) for (const k of c.cells) { const s = this.cells.get(k); s?.delete(c); if (s && !s.size) this.cells.delete(k); } else this.big.delete(c); }
  /** kind: "box" | "ball" | "mesh"; matrix places it (a box and a ball: without their size), half: a box's half size, geometry: a mesh's. */
  set(key, kind, matrix, { half = null, geometry = null, solid = true } = {}) {
    this.remove(key);
    const c = { key, kind, solid, matrix: matrix.clone(), inverse: matrix.clone().invert(), half, geometry, box: new THREE.Box3(), seen: 0, cells: null, span: "", local: null };
    if (this.lay(c)) { this.byKey.set(key, c); this.version++; }
  }
  /** Into the cells its box is over. Whether it is anywhere. */
  lay(c) {
    const { kind, half, geometry, matrix } = c;
    if (kind === "mesh") c.box.copy(geometry.boundingBox ?? (geometry.computeBoundingBox(), geometry.boundingBox)); else c.box.set(A.copy(half).negate(), half);
    c.box.applyMatrix4(matrix);
    const lo = c.box.min, hi = c.box.max;
    const span = [0, 1, 2].map((i) => [Math.floor(lo.getComponent(i) / CELL), Math.floor(hi.getComponent(i) / CELL)]);
    if (!span.flat().every(Number.isFinite)) return false;
    const key = String(span);
    if (key === c.span) return true;
    if (c.span) this.lift(c);
    c.span = key; c.cells = null;
    if (span.reduce((n, [a, b]) => n * (b - a + 1), 1) > MANY) this.big.add(c);
    else {
      c.cells = [];
      for (let x = span[0][0]; x <= span[0][1]; x++) for (let y = span[1][0]; y <= span[1][1]; y++) for (let z = span[2][0]; z <= span[2][1]; z++) {
        const k = cell(x, y, z);
        c.cells.push(k);
        let s = this.cells.get(k);
        if (!s) this.cells.set(k, (s = new Set()));
        s.add(c);
      }
    }
    return true;
  }
  /** Something loose goes to a new place (its part's). */
  follow(part, frame) {
    const c = this.byKey.get(part);
    if (!c) return;
    c.matrix.multiplyMatrices(frame, this.localOf(part)); c.inverse.copy(c.matrix).invert();
    this.lay(c);
  }
  /** Where a part's shape is as the part sees it (with a mesh's scale), or null. */
  localOf(part) { const c = this.byKey.get(part); return c ? (c.local ??= new THREE.Matrix4().copy(c.from).invert().multiply(c.matrix)) : null; }
  /** A part's collider from its shape. entry: the geometry entry (assets.js) of a mesh or union, when it has one. */
  part(part, entry, local, solid = true) {
    const p = part.p, s = p.size, m = matrixOf(p.CFrame), from = m.clone();
    this.shaped(part, entry, local, solid, p, s, m);
    const c = this.byKey.get(part); if (c) c.from = from;
  }
  shaped(part, entry, local, solid, p, s, m) {
    if (entry?.g) { this.set(part, "mesh", m.multiply(local), { geometry: entry.g, solid }); return; }
    const type = part.className === "WedgePart" ? 3 : part.className === "CornerWedgePart" ? 4 : part.className === "Part" ? p.shape ?? 1 : 1;
    if (type === 0) { const r = Math.min(...s) / 2; this.set(part, "ball", m, { half: new THREE.Vector3(r, r, r), solid }); }
    else if (type === 1) this.set(part, "box", m, { half: new THREE.Vector3(s[0] / 2, s[1] / 2, s[2] / 2), solid });
    else this.set(part, "mesh", m.scale(A.set(...(type === 2 ? [s[0], Math.min(s[1], s[2]), Math.min(s[1], s[2])] : s))), { geometry: shape(type === 2 ? "cylinder" : type === 3 ? "wedge" : "corner").g, solid });
  }

  /** Those near a box, as a list that is used again the next time. */
  gather(box) {
    const stamp = ++this.stamp, list = LIST, lo = box.min, hi = box.max; list.length = 0;
    for (const c of this.big) if (c.box.intersectsBox(box)) list.push(c);
    const x1 = Math.floor(hi.x / CELL), y1 = Math.floor(hi.y / CELL), z1 = Math.floor(hi.z / CELL), y0 = Math.floor(lo.y / CELL), z0 = Math.floor(lo.z / CELL);
    for (let x = Math.floor(lo.x / CELL); x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const s = this.cells.get(cell(x, y, z));
      if (s) for (const c of s) if (c.seen !== stamp) { c.seen = stamp; if (c.box.intersectsBox(box)) list.push(c); }
    }
    return list;
  }
  /** Every collider whose box meets this one. */
  *near(box) {
    const stamp = ++this.stamp;
    for (const c of this.big) if (c.box.intersectsBox(box)) yield c;
    const lo = box.min, hi = box.max;
    for (let x = Math.floor(lo.x / CELL); x <= Math.floor(hi.x / CELL); x++) for (let y = Math.floor(lo.y / CELL); y <= Math.floor(hi.y / CELL); y++) for (let z = Math.floor(lo.z / CELL); z <= Math.floor(hi.z / CELL); z++) {
      const s = this.cells.get(cell(x, y, z));
      if (s) for (const c of s) if (c.seen !== stamp) { c.seen = stamp; if (c.box.intersectsBox(box)) yield c; }
    }
  }

  /** The first thing along a ray: { distance, normal, key } or null. dir is a unit vector; accept says which count (what one bumps into, unless told). */
  ray(origin, dir, max, accept = solidOnly) {
    let best = null, limit = max;
    const slab = INTO.set(1 / (Math.abs(dir.x) > 1e-9 ? dir.x : 1e-9), 1 / (Math.abs(dir.y) > 1e-9 ? dir.y : 1e-9), 1 / (Math.abs(dir.z) > 1e-9 ? dir.z : 1e-9));
    // Long rays in steps, so a camera looking far doesn't gather the whole map at once.
    for (let start = 0; start < limit; start += CELL) {
      const end = Math.min(limit, start + CELL);
      A.copy(origin).addScaledVector(dir, start); B.copy(origin).addScaledVector(dir, end);
      BOX.makeEmpty().expandByPoint(A).expandByPoint(B);
      for (const c of this.gather(BOX)) {
        if (!meets(c.box, origin, slab, limit) || !accept(c)) continue;
        RAY.origin.copy(origin).applyMatrix4(c.inverse);
        RAY.direction.copy(dir).transformDirection(c.inverse);
        const scale = c.kind === "mesh" ? D.copy(dir).applyMatrix3(new THREE.Matrix3().setFromMatrix4(c.inverse)).length() : 1;
        let t = Infinity, normal = null;
        if (c.kind === "box") {
          let t0 = -Infinity, t1 = Infinity, axis = 0, sign = 0;
          for (let i = 0; i < 3; i++) {
            const o = RAY.origin.getComponent(i), d = RAY.direction.getComponent(i), h = c.half.getComponent(i);
            if (Math.abs(d) < 1e-9) { if (Math.abs(o) > h) { t0 = Infinity; break; } continue; }
            const a = (-h - o) / d, b = (h - o) / d, near = Math.min(a, b);
            if (near > t0) { t0 = near; axis = i; sign = -Math.sign(d); }
            t1 = Math.min(t1, Math.max(a, b));
          }
          if (t0 <= t1 && t0 >= 0) { t = t0; normal = new THREE.Vector3().setComponent(axis, sign).transformDirection(c.matrix); }
        } else if (c.kind === "ball") {
          const r = c.half.x, b = RAY.origin.dot(RAY.direction), q = RAY.origin.lengthSq() - r * r, disc = b * b - q;
          if (disc >= 0 && -b - Math.sqrt(disc) >= 0) { t = -b - Math.sqrt(disc); normal = RAY.at(t, new THREE.Vector3()).normalize().transformDirection(c.matrix); }
        } else {
          const hit = treeOf(c.geometry).raycastFirst(RAY, THREE.DoubleSide, 0, limit * scale);
          if (hit) { t = hit.distance / scale; normal = hit.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(c.matrix)).normalize(); if (normal.dot(dir) > 0) normal.negate(); }
        }
        if (t < limit) { limit = t; best = { distance: t, normal, key: c.key }; }
      }
      if (best && best.distance <= end) break;
    }
    return best;
  }

  /** Moves a ball out of everything it is in. Returns the pushes' directions (unit vectors; key: out of what, at: where it was touched). */
  push(center, radius) {
    const pushes = [];
    BOX.setFromCenterAndSize(center, D.setScalar(radius * 2));
    for (const c of [...this.near(BOX)]) {
      if (!c.solid || (this.passes?.(c.key))) continue;
      if (c.kind === "mesh") {
        const local = new THREE.Box3().setFromCenterAndSize(center, D.setScalar(radius * 2)).applyMatrix4(c.inverse);
        treeOf(c.geometry).shapecast({
          intersectsBounds: (box) => box.intersectsBox(local),
          intersectsTriangle: (tri) => {
            T.a.copy(tri.a).applyMatrix4(c.matrix); T.b.copy(tri.b).applyMatrix4(c.matrix); T.c.copy(tri.c).applyMatrix4(c.matrix);
            T.closestPointToPoint(center, HIT);
            this.out(center, radius, HIT, pushes, c.key);
            return false;
          }
        });
        continue;
      }
      A.copy(center).applyMatrix4(c.inverse);
      if (c.kind === "ball") { const l = A.length() || 1; HIT.copy(A).multiplyScalar(c.half.x / l).applyMatrix4(c.matrix); this.out(center, radius, HIT, pushes, c.key); continue; }
      const h = c.half;
      if (Math.abs(A.x) < h.x && Math.abs(A.y) < h.y && Math.abs(A.z) < h.z) {
        // The middle is inside the box: out through the closest side.
        const gaps = [h.x - Math.abs(A.x), h.y - Math.abs(A.y), h.z - Math.abs(A.z)], i = gaps.indexOf(Math.min(...gaps));
        const n = new THREE.Vector3().setComponent(i, Math.sign(A.getComponent(i)) || 1).transformDirection(c.matrix);
        n.key = c.key; n.at = center.clone();
        center.addScaledVector(n, gaps[i] + radius);
        pushes.push(n);
        continue;
      }
      HIT.set(Math.max(-h.x, Math.min(h.x, A.x)), Math.max(-h.y, Math.min(h.y, A.y)), Math.max(-h.z, Math.min(h.z, A.z))).applyMatrix4(c.matrix);
      this.out(center, radius, HIT, pushes, c.key);
    }
    return pushes;
  }
  out(center, radius, point, pushes, key) {
    const n = center.clone().sub(point), d = n.length();
    if (d >= radius || d < 1e-6) return;
    n.multiplyScalar(1 / d);
    center.addScaledVector(n, radius - d);
    n.key = key; n.at = point.clone(); // (what it was, and where)
    pushes.push(n);
  }
}
