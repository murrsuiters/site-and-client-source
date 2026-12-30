// The physics of loose parts: Rapier (Apache-2.0, https://rapier.rs) for what falls, lies and bumps, bonds.js for what holds and drives.
// Its own file, client/web/lite/physics.js, fetched (with physics.wasm) only once a place has something loose; loose.js decides what goes in.
// Places are twelve numbers as everywhere (maths.js); studs and seconds; masses as Roblox has them.
import * as glue from "@dimforge/rapier3d/rapier_wasm3d_bg.js";
import * as R from "@dimforge/rapier3d";
import * as m from "./maths.js";
import { hold } from "./bonds.js";

const xyz = (v) => ({ x: v[0], y: v[1], z: v[2] }), turnOf = (f) => { const [x, y, z, w] = m.quat(f); return { x, y, z, w }; };
const placeOf = (p, q) => {
  const { x, y, z, w } = q;
  return [p.x, p.y, p.z, 1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
};
// Who meets whom (Rapier's groups: what one is, what one looks for).
const MAP = 1, LOOSE = 2, BODY = 4, group = (is, meets) => (is << 16) | meets, GROUPS = { map: group(MAP, LOOSE), loose: group(LOOSE, MAP | LOOSE | BODY), body: group(BODY, LOOSE), none: 0 };
// Directions to find a shape's outermost points in: enough for a hull that looks and rolls right, without all its thousands of points.
const WAYS = Array.from({ length: 90 }, (_, i) => { const y = 1 - (2 * i + 1) / 90, r = Math.sqrt(1 - y * y), a = i * 2.399963; return [r * Math.cos(a), y, r * Math.sin(a)]; });
function outermost(points) {
  if (points.length <= 270) return points;
  const kept = new Set();
  for (const [x, y, z] of WAYS) { let best = -Infinity, at = 0; for (let i = 0; i < points.length; i += 3) { const d = points[i] * x + points[i + 1] * y + points[i + 2] * z; if (d > best) { best = d; at = i; } } kept.add(at); }
  const out = new Float32Array(kept.size * 3); let n = 0;
  for (const i of kept) { out[n++] = points[i]; out[n++] = points[i + 1]; out[n++] = points[i + 2]; }
  return out;
}

/** Starts the engine (once): gives what makes a world. */
export async function load(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes, { "./rapier_wasm3d_bg.js": glue });
  glue.__wbg_set_wasm(instance.exports);
  return () => new Sim();
}

class Sim {
  constructor() {
    this.world = new R.World({ x: 0, y: -196.2, z: 0 });
    const p = this.world.integrationParameters;
    p.lengthUnit = 3; p.numSolverIterations = 6; p.numInternalPgsIterations = 4; p.contact_natural_frequency = 60; // (stiffer than usual: gravity is 55 m/s² here, and stacks would sink into each other)
    this.bodies = new Set(); this.gliding = new Set(); // (gliding: moved by somebody else: characters, what another player simulates)
    this.bonds = []; // what holds and drives: loose.js fills it before each step
    this.gravity = 196.2;
    this.apart = new Set(); // "id id" of parts that never meet (NoCollisionConstraint)
    this.hooks = { filterContactPair: (a, b) => (this.apart.has(pairOf(this.names.get(a), this.names.get(b))) ? null : R.SolverFlags.COMPUTE_IMPULSE), filterIntersectionPair: () => true };
    this.names = new Map(); // collider -> the id of its part, where that matters
  }
  /** Something that moves: loose (led by the physics) or, glides true, led by its `goal`. */
  body(frame, { glides = false, v = null, w = null } = {}) {
    const d = glides ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.dynamic();
    d.setTranslation(frame[0], frame[1], frame[2]).setRotation(turnOf(frame)); if (v) d.setLinvel(...v); if (w) d.setAngvel(xyz(w));
    const b = { rb: this.world.createRigidBody(d), frame, goal: null, glides, held: false, resting: false, im: 0, iI: null, x: [0, 0, 0], v: [0, 0, 0], w: [0, 0, 0] };
    this.bodies.add(b); if (glides) this.gliding.add(b);
    return b;
  }
  drop(b) { if (this.bodies.delete(b)) { this.gliding.delete(b); this.world.removeRigidBody(b.rb); } }
  /**
   * A shape on a body, or (body null) of the map. kind: "box" (half), "ball" (half[0]), "tube" (half: along X, and the radius), "hull" (points) or
   * "mesh" (points, faces); at: where, as the body sees it; stuff: [density, friction, elasticity, ...]; group: what it meets; id: its part's, if some
   * other part never meets it.
   */
  shape(body, { kind, half, points, faces, at = m.ONE, stuff, meets = "map", id = 0 }) {
    const C = R.ColliderDesc, thin = 0.025;
    let d = null, turned = at;
    if (kind === "ball") d = C.ball(Math.max(thin, half[0]));
    else if (kind === "tube") { d = C.cylinder(Math.max(thin, half[0]), Math.max(thin, half[1])); turned = m.mul(at, [0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 1]); } // (Roblox's lies along X, Rapier's stands along Y)
    else if (kind === "hull") d = C.convexHull(outermost(points));
    else if (kind === "mesh") d = C.trimesh(points, faces, R.TriMeshFlags.FIX_INTERNAL_EDGES);
    if (!d) d = C.cuboid(...(half ?? [0.5, 0.5, 0.5]).map((v) => Math.max(thin, v)));
    d.setTranslation(turned[0], turned[1], turned[2]).setRotation(turnOf(turned)).setCollisionGroups(GROUPS[meets]).setDensity(body && !body.glides ? stuff[0] : 0).setFriction(stuff[1]).setRestitution(stuff[2]);
    if (id) d.setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
    const c = this.world.createCollider(d, body?.rb);
    if (id) this.names.set(c.handle, id);
    return c;
  }
  unshape(c) { this.names.delete(c.handle); this.world.removeCollider(c, true); }
  /** After its shapes are on it. */
  weigh(b) { b.rb.recomputeMassPropertiesFromColliders(); if (b.rb.mass() < 0.01) b.rb.setAdditionalMass(0.01, false); this.look(b); }
  mass(b) { return b.rb.mass(); }
  /** Reads what the solving needs to know of a body. */
  look(b) {
    const { rb } = b, t = rb.translation(), c = rb.worldCom(), v = rb.linvel(), w = rb.angvel();
    b.frame = placeOf(t, rb.rotation()); b.x = [c.x, c.y, c.z]; b.v = [v.x, v.y, v.z]; b.w = [w.x, w.y, w.z];
    if (b.glides) return;
    b.im = 1 / Math.max(1e-6, rb.mass());
    const e = rb.effectiveWorldInvInertia().elements; b.iI = [e[0], e[1], e[2], e[3], e[4], e[5]];
  }
  place(b, frame, still = false) { b.rb.setTranslation(xyz(frame), true); b.rb.setRotation(turnOf(frame), true); b.frame = frame; b.goal = null; b.resting = false; if (still) { b.rb.setLinvel(xyz([0, 0, 0]), true); b.rb.setAngvel(xyz([0, 0, 0]), true); } }
  speed(b, v, w) { if (v) { b.rb.setLinvel(xyz(v), true); b.v = [...v]; } if (w) { b.rb.setAngvel(xyz(w), true); b.w = [...w]; } b.resting = false; }
  wake(b) { b.rb.wakeUp(); b.resting = false; }
  sleep(b) { b.rb.sleep(); b.resting = true; }
  /** From falling to being led, and back. */
  lead(b, glides) { if (b.glides === glides) return; b.glides = glides; b.rb.setBodyType(glides ? R.RigidBodyType.KinematicPositionBased : R.RigidBodyType.Dynamic, true); if (glides) { this.gliding.add(b); b.im = 0; b.iI = null; } else { this.gliding.delete(b); b.goal = null; b.rb.setGravityScale(b.held ? 0 : 1, true); this.look(b); } }
  /** The speed of a point of a body. */
  speedAt(b, at) { return m.add(b.v, m.cross(b.w, m.sub(at, b.x))); }
  /** How much a unit push along n at a point speeds that point up. */
  give(b, at, n) { if (!b.im) return 0; const c = m.cross(m.sub(at, b.x), n), I = b.iI; return b.im + c[0] * (I[0] * c[0] + I[1] * c[1] + I[2] * c[2]) + c[1] * (I[1] * c[0] + I[3] * c[1] + I[4] * c[2]) + c[2] * (I[2] * c[0] + I[4] * c[1] + I[5] * c[2]); }
  push(b, at, impulse) { if (b.glides) return; b.rb.applyImpulseAtPoint(xyz(impulse), xyz(at), true); b.resting = false; const v = b.rb.linvel(), w = b.rb.angvel(); b.v = [v.x, v.y, v.z]; b.w = [w.x, w.y, w.z]; }

  /** dt seconds on, in small steps. before(h): called ahead of each. */
  step(dt, before) {
    const { bonds } = this, n = Math.max(1, Math.min(6, Math.ceil(dt * (bonds.length ? 130 : 65)))), h = dt / n;
    this.world.gravity.y = -this.gravity;
    this.world.timestep = h;
    // Bodies that something holds or drives feel gravity here, together with what holds them.
    const held = new Set(); for (const o of bonds) for (const b of [o.a, o.b]) if (b.rb && !b.glides) held.add(b);
    for (const b of this.bodies) if (!b.glides && b.held !== held.has(b)) { b.held = !b.held; b.rb.setGravityScale(b.held ? 0 : 1, false); }
    const from = new Map(); for (const b of this.gliding) if (b.goal) from.set(b, b.frame);
    for (let i = 1; i <= n; i++) {
      for (const [b, f] of from) { const to = i === n ? b.goal : m.lerp(f, b.goal, i / n); b.rb.setNextKinematicTranslation(xyz(to)); b.rb.setNextKinematicRotation(turnOf(to)); }
      before?.(h);
      if (bonds.length) this.hold(h, held);
      if (this.apart.size) this.world.step((this.events ??= new R.EventQueue(true)), this.hooks); else this.world.step(); // (Rapier only asks its hooks when there is a queue for events)
    }
    for (const [b] of from) { b.frame = b.goal; b.goal = null; }
    for (const b of this.bodies) { if (b.glides) continue; b.resting = b.rb.isSleeping(); if (!b.resting) this.look(b); }
  }
  hold(h, held) {
    const { bonds } = this;
    // One end moving wakes the other.
    for (const o of bonds) for (const [b, c] of [[o.a, o.b], [o.b, o.a]]) if (b.rb && !b.glides && b.rb.isSleeping() && (c.rb && !c.glides ? !c.rb.isSleeping() && m.length(c.v) + m.length(c.w) > 0.3 : m.length(c.v) > 0.05)) b.rb.wakeUp();
    const live = [...held].filter((b) => !b.rb.isSleeping()), up = new Set(live);
    if (!live.length && !bonds.some((o) => o.a.own || o.b.own)) return;
    for (const b of live) { this.look(b); b.v[1] -= this.gravity * h; }
    const at = bonds.filter((o) => up.has(o.a) || up.has(o.b) || o.a.own || o.b.own);
    for (const o of at) { o.f = o.a.rb ? m.mul(o.a.frame, o.at) : o.a.place(o.at); o.g = o.b.rb ? m.mul(o.b.frame, o.bt) : o.b.place(o.bt); }
    hold(at, h, at.length > 60 ? 6 : 12);
    for (const b of live) { b.rb.setLinvel(xyz(b.v), false); b.rb.setAngvel(xyz(b.w), false); }
  }
}
const pairOf = (a, b) => (a < b ? `${a} ${b}` : `${b} ${a}`);
export { pairOf };
