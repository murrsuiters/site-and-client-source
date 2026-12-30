// Ropes, rods and springs that are Visible, drawn as Roblox does: tubes of plastic between their two attachments; a rope longer than the way hangs through.
// Each is a few cylinders like any part's, only that no script, ray or collision knows of them.
import * as THREE from "three";
import * as m from "./maths.js";

const KINDS = /^(Rope|Rod|Spring)Constraint$/, FAR = 260, MOST = 48, SEGMENTS = 12;
const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();

/** Points of a rope of a length between two places: a curve that hangs, as long as the rope. */
export function hang(a, b, length, n = SEGMENTS) {
  const at = (sag) => Array.from({ length: n + 1 }, (_, i) => { const t = i / n; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * sag * t * (1 - t), a[2] + (b[2] - a[2]) * t]; });
  if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) >= length * 0.999) return [a, b];
  let low = 0, high = length;
  for (let i = 0; i < 14; i++) { const mid = (low + high) / 2, p = at(mid); let sum = 0; for (let k = 1; k <= n; k++) sum += Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1], p[k][2] - p[k - 1][2]); if (sum < length) low = mid; else high = mid; }
  return at((low + high) / 2);
}
/** Points of a spring: straight out of each end, turns in between. */
export function coil(a, b, radius, coils) {
  const way = m.sub(b, a), long = m.length(way);
  if (long < 1e-3) return [a, b];
  const x = m.times(way, 1 / long), side = Math.abs(x[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], y = m.unit(m.cross(x, side)), z = m.cross(x, y), n = Math.max(6, Math.min(72, Math.round(coils * 10))), out = [a];
  for (let i = 0; i <= n; i++) { const t = i / n, turn = t * coils * 2 * Math.PI, along = long * (0.08 + 0.84 * t); out.push(m.add(a, m.add(m.times(x, along), m.add(m.times(y, Math.cos(turn) * radius), m.times(z, Math.sin(turn) * radius))))); }
  return [...out, b];
}

export class Ropes {
  /** g: parts, rigOf, loose, camera, brick(number), get(instance, property), place(part) (twelve numbers), workspace() */
  constructor(g) { Object.assign(this, g); this.drawn = new Map(); this.looked = 0; }
  step(now) {
    if (now > this.looked) { this.looked = now + 300; this.look(); }
    for (const [o, r] of this.drawn) {
      if (o.i.gone || !o.a || !o.b) { this.end(o); continue; }
      const a = m.mul(this.place(o.a), o.at).slice(0, 3), b = m.mul(this.place(o.b), o.bt).slice(0, 3), sign = `${a.map((v) => v.toFixed(3))} ${b.map((v) => v.toFixed(3))} ${r.long()}`;
      if (sign !== r.sign) { r.sign = sign; this.lay(r, r.points(a, b)); }
    }
  }
  /** Which there are to draw: the nearest, a few times a second. */
  look() {
    const near = [], eye = this.camera.position;
    for (const o of this.loose.bonds.values()) {
      if (!KINDS.test(o.kind) || o.i.gone || !o.a || !o.b || !this.get(o.i, "Visible")) continue;
      const f = this.place(o.a), d = Math.hypot(f[0] - eye.x, f[1] - eye.y, f[2] - eye.z);
      if (d < FAR) near.push([d, o]);
    }
    near.sort((a, b) => a[0] - b[0]);
    const keep = new Set(near.slice(0, MOST).map((e) => e[1]));
    for (const o of [...this.drawn.keys()]) if (!keep.has(o)) this.end(o);
    for (const o of keep) {
      const g = (name) => this.get(o.i, name), thick = Math.max(0.02, g("Thickness") ?? 0.1), looks = `${thick} ${g("Color")}`, r = this.drawn.get(o);
      if (r?.looks === looks) continue;
      if (r) this.end(o);
      const spring = o.kind === "SpringConstraint", rope = o.kind === "RopeConstraint";
      this.drawn.set(o, { looks, thick, color: this.brick(g("Color")).map((v) => Math.round(v * 255)), pieces: [], frames: new Map(), sign: "",
        long: () => (rope ? g("Length") : spring ? `${g("Radius")} ${g("Coils")}` : 0),
        points: (a, b) => (rope ? hang(a, b, g("Length")) : spring ? coil(a, b, g("Radius") ?? 0.4, Math.min(8, g("Coils") ?? 3)) : [a, b]) });
    }
  }
  lay(r, points) {
    const { parts, rigOf } = this, n = points.length - 1, rig = (r.rig ??= { frames: r.frames, loose: true, root: null });
    while (r.pieces.length > n) this.drop(r, r.pieces.pop());
    for (let i = 0; i < n; i++) {
      const from = points[i], to = points[i + 1]; let part = r.pieces[i];
      X.set(to[0] - from[0], to[1] - from[1], to[2] - from[2]); const long = X.length() || 1e-3; X.divideScalar(long);
      Y.set(0, 1, 0); if (Math.abs(X.y) > 0.95) Y.set(1, 0, 0); Z.crossVectors(X, Y).normalize(); Y.crossVectors(Z, X);
      const fresh = !part;
      if (fresh) { part = { id: 0, className: "Part", drawn: true, own: true, children: [], parent: this.workspace(), gone: false, p: { Name: "", size: [1, r.thick, r.thick], shape: 2, CFrame: [...from, 1, 0, 0, 0, 1, 0, 0, 0, 1], Anchored: true, CanCollide: false, CanQuery: false, Color3uint8: r.color, Material: 272, Transparency: 0 } }; r.pieces.push(part); r.frames.set(part, new THREE.Matrix4()); rigOf.set(part, rig); }
      // (a little longer than the way, so bends have no gaps; the length is in the frame, so nothing is built anew when it changes)
      r.frames.get(part).makeBasis(X.multiplyScalar(long + (n > 1 ? r.thick * 0.3 : 0)), Y, Z).setPosition((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2);
      if (fresh) parts.refresh(part); else parts.move(part);
    }
  }
  drop(r, part) { part.gone = true; this.parts.clear(part); this.rigOf.delete(part); r.frames.delete(part); }
  end(o) { const r = this.drawn.get(o); if (!r) return; this.drawn.delete(o); for (const part of r.pieces) this.drop(r, part); }
}
