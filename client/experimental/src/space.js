// What scripts find in the world: rays, the parts in a box, what touches
// what. The map's parts are in the grid (collide.js); characters move all
// the time, so theirs are looked at one by one.
import * as THREE from "three";
import { vec3 } from "./api.js";
import * as m from "./maths.js";

const O = new THREE.Vector3(), D = new THREE.Vector3(), BOX = new THREE.Box3();
export class Space {
  constructor(scripts, colliders, rigs, frame) { this.scripts = scripts; this.colliders = colliders; this.rigs = rigs; this.frame = frame; this.turn = 0; } // (turn: counts the frames, stage.js)
  /** A filter from scripts' RaycastParams. */
  filter(include, list, respect) {
    const set = new Set(); for (const i of Array.isArray(list) ? list : list ? Object.values(list) : []) if (i?.className) set.add(i);
    const inside = (part) => { for (let e = part; e; e = e.parent) if (set.has(e)) return true; return false; };
    return (part) => part?.p && part.p.CanQuery !== false && !(respect && part.p.CanCollide === false) && (set.size ? inside(part) === include : !include);
  }
  /** A character's parts, each with the ball around it (at: x, y, z, radius of each), and the ball around them all. Kept while it stands still. */
  crowd(rig) {
    const root = rig.frames.get(rig.root)?.elements, was = rig.crowd;
    if (was && was.turn === this.turn && was.posed === rig.posed && (!root || was.root.every((v, i) => v === root[i]))) return was;
    const parts = [], at = was?.at ?? []; let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, n = 0;
    for (const [part, { elements: e }] of rig.frames) {
      const s = part.p.size; if (!s) continue;
      const x = e[12], y = e[13], z = e[14], r = Math.sqrt(s[0] * s[0] + s[1] * s[1] + s[2] * s[2]) / 2;
      parts.push(part); at[n++] = x; at[n++] = y; at[n++] = z; at[n++] = r;
      x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r); z0 = Math.min(z0, z - r); x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r); z1 = Math.max(z1, z + r);
    }
    return (rig.crowd = { turn: this.turn, posed: rig.posed, root: root ? root.slice() : [], parts, at, ball: parts.length ? [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2] : null });
  }
  /** The parts of characters that come within `reach` of the line from `from`, `long` along `way`. */
  moving(from, way = [0, 0, 0], long = 0, reach = 0) {
    const out = [], [fx, fy, fz] = from, [wx, wy, wz] = way;
    const far = (b, i) => { const x = b[i] - fx, y = b[i + 1] - fy, z = b[i + 2] - fz, r = b[i + 3] + reach, t = Math.min(long, Math.max(0, x * wx + y * wy + z * wz)), a = x - wx * t, c = y - wy * t, d = z - wz * t; return a * a + c * c + d * d > r * r; };
    for (const rig of this.rigs.values()) {
      if (rig.loose) continue;
      const { parts, at, ball } = this.crowd(rig); if (!ball || far(ball, 0)) continue;
      for (let i = 0; i < parts.length; i++) if (!far(at, i * 4)) out.push(parts[i]);
    }
    return out;
  }
  /** The first part on a ray: { part, distance, normal } (part null: the terrain). */
  cast(from, way, max, accept) {
    O.fromArray(from); D.fromArray(way);
    const terrain = this.scripts.childOf(this.scripts.world.workspace, "Terrain"), hit = this.colliders.ray(O, D, max, (c) => (c.key.p ? accept(c.key) : terrain ? accept(terrain) : false));
    let best = hit ? { part: hit.key.p ? hit.key : terrain, distance: hit.distance, normal: hit.normal.toArray() } : null;
    for (const part of this.moving(from, way, best?.distance ?? max)) {
      if (!accept(part)) continue;
      const f = this.frame(part), s = part.p.size, inv = m.inverse(f), a = m.point(inv, from), b = m.turn(inv, way);
      let t0 = -Infinity, t1 = Infinity, axis = 0;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(b[i]) < 1e-9) { if (Math.abs(a[i]) > s[i] / 2) t0 = Infinity; continue; }
        const x = (-s[i] / 2 - a[i]) / b[i], y = (s[i] / 2 - a[i]) / b[i];
        if (Math.min(x, y) > t0) { t0 = Math.min(x, y); axis = i; }
        t1 = Math.min(t1, Math.max(x, y));
      }
      if (t0 > t1 || t0 < 0 || t0 > (best?.distance ?? max)) continue;
      const n = [0, 0, 0]; n[axis] = -Math.sign(b[axis]);
      best = { part, distance: t0, normal: m.turn(f, n) };
    }
    return best;
  }
  raycast(origin, direction, include, list, respect) {
    const long = m.length(direction.v);
    if (long < 1e-6) return null;
    const hit = this.cast(origin.v, m.times(direction.v, 1 / long), Math.min(long, 15000), this.filter(include, list, respect));
    return hit && { Instance: hit.part, Position: vec3(...m.add(origin.v, m.times(direction.v, hit.distance / long))), Normal: vec3(...hit.normal), Distance: hit.distance, Material: this.scripts.api.enum("Material", hit.part?.p.Material ?? (hit.part?.className === "Terrain" ? 1280 : 256)) };
  }
  /** Whether something solid (and not see-through) is between: for labels. three.js vectors. */
  sight(eye, way, max, but) { return this.colliders.ray(eye, way, max, (c) => c.key !== but && c.key.parent !== but && !(c.key.p && ((c.key.p.Transparency ?? 0) > 0.4))); }
  /** The parts of characters between the eye and a board `reach` around `at`: for each, a test of whether a ray from the eye meets it within d. */
  between(eye, at, reach, but) {
    const from = eye.toArray(), to = at.toArray(), way = m.sub(to, from), long = m.length(way), out = [];
    for (const part of this.moving(from, m.times(way, 1 / long), long, reach)) {
      if (part === but || (part.p.Transparency ?? 0) > 0.4) continue;
      const f = this.frame(part), s = part.p.size, near = m.sub([f[0], f[1], f[2]], from), r = m.length(s) / 2, t = m.dot(near, way) / (long * long);
      if (t * long < -r || t * long > long + reach || m.length(m.sub(near, m.times(way, t))) > reach * Math.min(1, Math.max(0, t)) + r) continue;
      const inv = m.inverse(f), a = m.point(inv, from);
      out.push((dir, d) => {
        const b = m.turn(inv, [dir.x, dir.y, dir.z]);
        let t0 = 0, t1 = d - 0.1;
        for (let i = 0; i < 3; i++) {
          if (Math.abs(b[i]) < 1e-9) { if (Math.abs(a[i]) > s[i] / 2) return false; continue; }
          const x = (-s[i] / 2 - a[i]) / b[i], y = (s[i] / 2 - a[i]) / b[i];
          t0 = Math.max(t0, Math.min(x, y)); t1 = Math.min(t1, Math.max(x, y));
        }
        return t0 <= t1;
      });
    }
    return out;
  }
  /** The parts that meet a box (a CFrame and a size). */
  box(frame, size, accept, max = 0) {
    const out = [], half = m.times(size, 0.5), r = [0, 1, 2].map((a) => Math.abs(frame[3 + a * 3]) * half[0] + Math.abs(frame[4 + a * 3]) * half[1] + Math.abs(frame[5 + a * 3]) * half[2]);
    BOX.min.set(frame[0] - r[0], frame[1] - r[1], frame[2] - r[2]); BOX.max.set(frame[0] + r[0], frame[1] + r[1], frame[2] + r[2]);
    const look = (part) => { if (accept(part) && meets(frame, size, this.frame(part), part.p.size)) out.push(part); return max && out.length >= max; };
    for (const c of this.colliders.near(BOX)) if (c.key.p && look(c.key)) return out;
    for (const part of this.moving(frame, undefined, 0, m.length(half))) if (look(part)) return out;
    return out;
  }
  ball(at, radius, accept, max = 0) { return this.box(m.at(at), [radius * 2, radius * 2, radius * 2], (part) => { if (!accept(part)) return false; const l = m.point(m.inverse(this.frame(part)), at), s = part.p.size, gap = l.map((v, a) => Math.max(0, Math.abs(v) - s[a] / 2)); return m.length(gap) <= radius; }, max); }
  touching(part) { return part.p.size ? this.box(this.frame(part), part.p.size, (o) => o !== part) : []; }
  table() {
    const ops = {};
    ops.raycast = (o, d, include, list, respect) => this.raycast(o, d, include, list, respect);
    ops.partsInBox = (f, s, include, list, respect, group, max) => this.box(f.v, s.v, this.filter(include, list, respect), max);
    ops.partsInBall = (at, r, include, list, respect, group, max) => this.ball(at.v, r, this.filter(include, list, respect), max);
    ops.partsInPart = (part, include, list, respect, group, max) => { const ok = this.filter(include, list, respect); return this.box(this.frame(part), part.p.size, (o) => o !== part && ok(o), max); };
    return ops;
  }
}
/** Whether two boxes meet (separating axes). */
export function meets(fa, sa, fb, sb) {
  const d = m.sub([fb[0], fb[1], fb[2]], [fa[0], fa[1], fa[2]]), A = [0, 1, 2].map((i) => [fa[3 + i], fa[6 + i], fa[9 + i]]), B = [0, 1, 2].map((i) => [fb[3 + i], fb[6 + i], fb[9 + i]]);
  const apart = (axis) => { const l = m.dot(axis, axis); if (l < 1e-8) return false; let r = 0; for (let i = 0; i < 3; i++) r += Math.abs(m.dot(A[i], axis)) * sa[i] / 2 + Math.abs(m.dot(B[i], axis)) * sb[i] / 2; return Math.abs(m.dot(d, axis)) > r + 1e-4; };
  for (const a of A) if (apart(a)) return false;
  for (const b of B) if (apart(b)) return false;
  for (const a of A) for (const b of B) if (apart(m.cross(a, b))) return false;
  return true;
}
