// Loose parts: what isn't anchored, nor hangs on something that is, nor belongs to a character. Decides which there are, gives them to the
// physics (physics.js, fetched the first time there is one) with the map around them, and draws them where it puts them.
//
// On Roblox one side at a time works out each of them. Our server has no physics of its own: it lets one player do all of them (NetworkOwnerV3 = 5
// on the parts, server/native/replication server.rs), takes their word for where the parts are and tells the others. So here: the one who was told so sends
// where they go; everybody else follows what is sent, and lets fall and roll by themselves whatever nobody says anything about.
//
// What moves is a Rig (character.js) like everything that moves; once it lies still it goes back to being part of the map, and costs nothing.
import * as THREE from "three";
import { hold } from "./bonds.js";
import { shape as shapes } from "./assets.js";
import { treeOf } from "./collide.js";
import * as m from "./maths.js";
import { matrixOf } from "./scene.js";
import { placeIn } from "./skin.js";
import { massOf, stuffOf } from "./stuff.js";
import { looseItem } from "./wire.js";
import { child, isPart, under } from "./world.js";

const MOVER = /^Body(Velocity|Position|Gyro|AngularVelocity|Force|Thrust)$/, OLD = /^Rotate[PV]?$/;
export const BOND = /^((Rope|Rod|Spring|TorsionSpring|BallSocket|Hinge|Prismatic|Cylindrical|Universal|Plane|NoCollision)Constraint|AlignPosition|AlignOrientation|LinearVelocity|AngularVelocity|VectorForce|Torque|LineForce|Body(Velocity|Position|Gyro|AngularVelocity|Force|Thrust)|Rotate[PV]?)$/;
const TURNS = /^(BodyGyro|AlignOrientation|BodyAngularVelocity|AngularVelocity)$/;
const REACH = 400, CELL = 24, MANY = 3000; // (how far from the camera things fall; triangles of the map are taken a cell at a time from meshes with more than so many)
const PUSH = 15000; // the most a walking character pushes with
const BOX = new THREE.Box3(), HERE = new THREE.Box3(), M = new THREE.Matrix4(), V = new THREE.Vector3(), S = new THREE.Vector3(), DOWN = new THREE.Vector3(0, -1, 0);
const cframe = (k) => { const e = k.elements; return [e[12], e[13], e[14], e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]]; };
/** A matrix as a place and a scale. */
function apart(k) { const e = k.elements, s = [0, 4, 8].map((i) => Math.hypot(e[i], e[i + 1], e[i + 2]) || 1e-6); return [[e[12], e[13], e[14], e[0] / s[0], e[4] / s[1], e[8] / s[2], e[1] / s[0], e[5] / s[1], e[9] / s[2], e[2] / s[0], e[6] / s[1], e[10] / s[2]], s]; }
/** The character a part belongs to. */
export function characterOf(part) { for (let e = part.parent; e; e = e.parent) if (e.children && child(e, "Humanoid")) return e; return null; }
const looks = (p) => `${p.size}|${p.shape ?? 1}|${p.CanCollide}|${p.Material}|${p.CustomPhysicalProperties}|${p.Massless}|${p.MeshContent ?? ""}`;
const LIMB = new Set(["Left Arm", "Right Arm", "Left Leg", "Right Leg"]);
/** Whether things bump into it (a classic character's arms and legs never do). */
export const solidPart = (part) => Boolean(part.p.CanCollide) && part.parent?.className !== "Accessory" && !(LIMB.has(part.p.Name) && child(part.parent, "Humanoid"));
const still = () => ({ im: 0, iI: null, x: [0, 0, 0], v: [0, 0, 0], w: [0, 0, 0], at: m.ONE, seen: 0, place(at) { return m.mul(this.at, at); } });

export class Loose {
  /** g: world, links, parts, colliders, rigs, rigOf, addRig, dropRig, walker, camera, stage, todo, arriving (parts without a shape yet), me(), send(bytes), get(instance, property), busy(). */
  constructor(g) {
    Object.assign(this, g);
    this.of = new Map(); // part -> its piece: what hangs together { parts, root, body, rig, ... }
    this.pieces = new Set();
    this.due = new Map(); // part -> when to look at it
    this.not = new Set(); // looked at: not loose
    this.bonds = new Map(); // constraint or mover -> { i, a, b (parts), at, bt }
    this.statics = new Map(); // a collider of the map -> what the physics has of it
    this.owner = false; // whether the server takes our word for them
    this.sim = null; this.loading = null; this.sent = 0; this.seq = 0; this.looked = 0; this.came = 0; this.swept = 0; this.version = -1;
    this.own = { ...still(), own: true, iI: null }; // your own character, as far as something pulls at it
    this.weight = 0; this.weighed = 0;
  }
  get ws() { return this.world.workspace; }

  // ---- what there is ------------------------------------------------------------------
  /** A part came into the world, changed or went (scene.js looks at it again). */
  see(part, there) {
    const piece = this.of.get(part), p = part.p;
    if (!there || p.Anchored || !p.CFrame || !p.size) { if (piece) this.undo(piece); this.due.delete(part); this.not.delete(part); return; }
    if (piece) {
      if (piece.looks.get(part) !== looks(p)) { this.undo(piece); this.later(part, 60); }
      return;
    }
    const rig = this.rigOf.get(part);
    if (this.not.has(part) || this.due.has(part) || (rig && !rig.stray)) return;
    this.later(part, this.world.loaded && performance.now() - (this.began ??= performance.now()) > 5000 ? 250 : 1500);
  }
  later(part, ms) { this.not.delete(part); this.due.set(part, performance.now() + ms); }
  gone(part) { const piece = this.of.get(part); if (piece) { this.undo(piece); for (const p of piece.parts) if (p !== part && !p.gone) this.later(p, 60); } this.due.delete(part); this.not.delete(part); }
  /** A joint of a part came, changed or went. */
  joint(part) {
    const piece = this.of.get(part);
    if (piece) { this.undo(piece); for (const p of piece.parts) if (!p.gone) this.later(p, 60); } else if (!part.p.Anchored && !(this.rigOf.has(part) && !this.rigOf.get(part).stray)) this.later(part, 250);
  }
  owns(part, value) { if (!characterOf(part)) this.owner = value === 5; }
  /** A constraint or a mover came or changed. */
  bond(i) {
    if (i.gone || !i.parent || !under(i, this.ws)) { this.unbond(i); return; }
    let o = this.bonds.get(i);
    if (!o) this.bonds.set(i, (o = { i, kind: i.className, a: null, b: null, at: m.ONE, bt: m.ONE, tried: 0, get: (name) => this.get(i, name) }));
    o.stale = true;
    for (const part of [o.a, o.b]) { const piece = this.of.get(part); if (piece && this.sim) this.sim.wake(piece.body); }
  }
  /** An attachment moved in its part. */
  shift(id) { for (const o of this.bonds.values()) if (o.i.p.Attachment0 === id || o.i.p.Attachment1 === id) this.bond(o.i); }
  unbond(i) { const o = this.bonds.get(i); if (!o) return; this.bonds.delete(i); for (const part of [o.a, o.b]) { const piece = this.of.get(part); if (piece && this.sim) this.sim.wake(piece.body); } }
  /** The part an attachment is in, and where in it. */
  end(id) {
    const e = this.world.byId.get(id);
    if (!e) return null;
    let part = e; while (part && !isPart(part)) part = part.parent;
    return part?.p.CFrame && under(part, this.ws) ? [part, cframe(placeIn(e))] : null;
  }
  /** Finds a bond's two ends. Whether it holds anything. */
  ends(o, now) {
    const { i, kind } = o, p = i.p;
    if (!o.stale && now < o.tried) return Boolean(o.a);
    o.stale = false; o.tried = now + 1000; // (attachments come and go: a look a second)
    let a = null, b = null;
    if (p.Enabled !== false) {
      if (MOVER.test(kind)) { if (isPart(i.parent) && i.parent.p.CFrame) a = b = [i.parent, m.ONE]; }
      else if (kind === "NoCollisionConstraint" || OLD.test(kind)) {
        const [s, t] = [p.Part0, p.Part1].map((id) => this.world.byId.get(id));
        if (s?.p.CFrame && t?.p.CFrame) { a = [s, p.C0 ?? m.ONE]; b = [t, p.C1 ?? m.ONE]; }
      } else { a = this.end(p.Attachment0); b = this.end(p.Attachment1); if (!b && a && /^(AlignPosition|AlignOrientation|LinearVelocity|AngularVelocity|VectorForce|Torque)$/.test(kind)) b = [null, m.ONE]; }
    }
    const was = [o.a, o.b];
    [o.a, o.at] = a && b ? a : [null, m.ONE]; [o.b, o.bt] = a && b ? b : [null, m.ONE];
    if (was[0] !== o.a || was[1] !== o.b) { o.was = null; for (const part of [o.a, o.b]) if (part && !this.of.has(part) && !part.p.Anchored && !this.rigOf.has(part)) this.later(part, 60); }
    return Boolean(o.a);
  }

  // ---- pieces --------------------------------------------------------------------------
  gather(part) {
    const parts = new Set([part]), queue = [part]; let held = false;
    while (queue.length) for (const [j, to] of this.links.from(queue.pop())) {
      if (parts.has(to) || j.p.Name === "SeatWeld") continue; // (who sits on it doesn't make it theirs)
      const rig = this.rigOf.get(to);
      if (to.p.Anchored || (rig && !rig.loose && !rig.stray)) held = true;
      parts.add(to); queue.push(to);
    }
    return { parts, held };
  }
  /** Looks at a part that may be loose, and makes a piece of what hangs on it. Whether that is settled. */
  form(part, now, told = false) {
    const p = part.p;
    if (part.gone || p.Anchored || !p.CFrame || !p.size || this.of.has(part) || !under(part, this.ws)) return true;
    const rig = this.rigOf.get(part);
    if (rig && !rig.stray) return true;
    const { parts, held } = this.gather(part);
    if (held) { for (const q of parts) { this.due.delete(q); this.not.add(q); } return true; }
    if (!told && V.fromArray(p.CFrame).distanceToSquared(this.camera.position) > REACH ** 2) return false;
    const bonded = [...this.bonds.values()].some((o) => parts.has(o.a) || parts.has(o.b)), mine = characterOf(part);
    if (mine && !bonded) { for (const q of parts) { this.due.delete(q); this.not.add(q); } return true; } // (of a character, whose joint may still come: it stays where it is)
    if (!this.sim) { this.load(); return false; }
    const first = part.looseSince ??= now, waited = now - first;
    let solid = false;
    for (const q of parts) {
      if (this.owner === false && !mine && q.p.NetworkOwnerV3 === 5) this.owner = true;
      solid ||= solidPart(q);
      if (waited < 12000 && (this.todo.has(q) || (q.solid && !q.solid.g && !q.solid.failed))) return false; // (its shape is on its way)
    }
    if (!told && !bonded) {
      // Nothing under it: the map there isn't here yet. And what bumps into nothing falls out of the world, on the word of who owns it.
      if (solid ? !this.floor(p.CFrame, parts) : !this.owner) return false;
      if (waited < 12000 && this.hollow(p.CFrame)) return false;
    }
    if (!told && this.busy() && waited < 8000) return false;
    this.make(parts, bonded && mine !== null);
    return true;
  }
  /** Whether something anchored around there has no shape yet: a floor to fall through. */
  hollow(c) { for (const q of this.arriving) { const s = q.p.size, a = q.p.CFrame; if (q.p.Anchored && q.solid && !q.solid.g && !q.gone && a && Math.hypot(a[0] - c[0], a[2] - c[2]) < 6 + Math.max(...s) * 0.75) return true; } return false; }
  floor(c, parts) { return this.colliders.ray(V.set(c[0], c[1] + 0.5, c[2]), DOWN, 1500, (o) => o.solid && !parts.has(o.key)); }
  make(parts, worn) {
    let root = null; for (const q of parts) { const r = this.rigOf.get(q); if (r?.stray) root = r.root; } // (the server named it)
    if (!root) for (const q of parts) if (!root || q.id < root.id) root = q; // (the same one stage.js names)
    for (const q of parts) { const r = this.rigOf.get(q); if (r?.stray) this.dropRig(r); }
    const piece = { parts, root, worn, body: null, rig: null, looks: new Map(), rel: new Map(), led: false, word: 0, quick: false, stir: true, asked: new THREE.Vector3(1e9, 0, 0), told: false };
    for (const q of parts) { this.of.set(q, piece); this.due.delete(q); this.not.delete(q); piece.looks.set(q, looks(q.p)); }
    this.pieces.add(piece);
    piece.rig = this.addRig(root, false, piece);
    const base = cframe(piece.rig.frames.get(root)), back = m.inverse(base), heavy = [...parts].some((q) => !q.p.Massless);
    piece.body = this.sim.body(base, { v: root.p.Velocity, w: root.p.RotVelocity });
    delete root.p.Velocity; delete root.p.RotVelocity; delete root.looseSince; // (from here on the physics knows its speed)
    for (const q of parts) {
      const at = piece.rig.frames.get(q), rel = at ? m.mul(back, cframe(at)) : m.mul(back, q.p.CFrame), stuff = [...stuffOf(q)];
      piece.rel.set(q, rel);
      if (heavy && q.p.Massless && q !== root) stuff[0] = 0;
      const solid = solidPart(q), apart = [...this.bonds.values()].some((o) => o.kind === "NoCollisionConstraint" && (o.a === q || o.b === q));
      this.sim.shape(piece.body, { ...(solid ? this.formOf(q) : { kind: "box", half: m.times(q.p.size, 0.5) }), stuff, meets: solid ? "loose" : "none", id: apart ? q.id : 0, ...(solid ? this.inside(q, rel) : { at: rel }) });
    }
    this.sim.weigh(piece.body);
    return piece;
  }
  /** A part's own shape for the physics: boxes, balls and tubes as they are, everything else by its hull. */
  formOf(part) {
    const s = part.p.size, c = part.className, kind = c === "Part" ? part.p.shape ?? 1 : c === "WedgePart" ? 3 : c === "CornerWedgePart" ? 4 : 1;
    if (part.solid?.g && part.p.CollisionFidelity !== 2) return { kind: "hull" };
    if (kind === 0) return { kind: "ball", half: [Math.min(...s) / 2] };
    if (kind === 2) return { kind: "tube", half: [s[0] / 2, Math.min(s[1], s[2]) / 2] };
    if (kind === 3 || kind === 4) return { kind: "hull", entry: shapes(kind === 3 ? "wedge" : "corner") };
    return { kind: "box", half: m.times(s, 0.5) };
  }
  /** Where that sits in its piece; a hull's points too, moved there. */
  inside(part, rel) {
    const form = this.formOf(part);
    if (form.kind !== "hull") return { at: rel };
    const local = form.entry ? new THREE.Matrix4().makeScale(...part.p.size) : this.colliders.localOf(part);
    if (!local) return { kind: "box", half: m.times(part.p.size, 0.5), at: rel };
    return { points: pointsOf((form.entry ?? part.solid).g, matrixOf(rel).multiply(local)), at: m.ONE };
  }
  /** Not a piece any more: its parts stay where they are. */
  undo(piece) {
    if (!this.pieces.delete(piece)) return;
    for (const q of piece.parts) if (this.of.get(q) === piece) this.of.delete(q);
    if (piece.rig) this.settle(piece);
    const { body, root } = piece;
    if (!body) return;
    if (!body.resting && !root.gone && !root.p.Anchored) { root.p.Velocity = [...body.v]; root.p.RotVelocity = [...body.w]; }
    this.sim.drop(body);
  }
  /** Lying still: part of the map again. */
  settle(piece) { const { rig } = piece; piece.rig = null; if (!rig) return; for (const [q, f] of rig.frames) if (!q.gone) q.p.CFrame = cframe(f); if (this.rigs.get(rig.root) === rig) this.dropRig(rig); }
  raise(piece) { if (piece.rig || piece.root.gone) return; piece.rig = this.addRig(piece.root, false, piece); }

  // ---- what others ask -------------------------------------------------------------------
  /** Puts a part, and what hangs on it, somewhere (a script, the server). */
  place(part, to) {
    const piece = this.of.get(part);
    if (!piece) return false;
    const base = part === piece.root ? to : m.mul(to, m.inverse(piece.rel.get(part)));
    this.sim.place(piece.body, [...base]); this.raise(piece); this.show(piece); piece.asked.x = 1e9;
    if (piece.led) piece.rig.now = null;
    return true;
  }
  velocity(part, key) { const b = this.of.get(part)?.body; return b ? [...(key === "Velocity" ? b.v : b.w)] : null; }
  fling(part, key, v) { const b = this.of.get(part)?.body; if (!b) return false; this.sim.speed(b, key === "Velocity" ? v : null, key === "Velocity" ? null : v); return true; }
  /** An impulse at a point (null: the middle), or a turning one. */
  impulse(part, v, at, turning) {
    const b = this.of.get(part)?.body; if (!b) return false;
    if (turning) { const I = b.iI; if (I) this.sim.speed(b, null, [b.w[0] + I[0] * v[0] + I[1] * v[1] + I[2] * v[2], b.w[1] + I[1] * v[0] + I[3] * v[1] + I[4] * v[2], b.w[2] + I[2] * v[0] + I[4] * v[1] + I[5] * v[2]]); } else this.sim.push(b, at ?? b.x, v);
    return true;
  }
  /** The server's word on where a loose part is. Whether it was for us. */
  heard(part, word) {
    let piece = this.of.get(part);
    if (!piece && this.sim && !this.not.has(part) && this.form(part, performance.now(), true)) piece = this.of.get(part);
    if (!piece) return false;
    if (part !== piece.root) { const base = m.mul([...word.position, ...word.rotation], m.inverse(piece.rel.get(part))); word = { ...word, position: base.slice(0, 3), rotation: base.slice(3) }; }
    this.raise(piece);
    if (!piece.led) { piece.led = true; this.sim.lead(piece.body, true); piece.rig.now = null; const c = piece.body.frame; piece.rig.heard({ position: c.slice(0, 3), rotation: c.slice(3), velocity: [0, 0, 0] }); }
    piece.rig.heard(word); piece.word = performance.now(); piece.quick = m.length(word.velocity) > 0.5;
    return true;
  }
  /** Your character walks into something at `at` with `speed`; n points out of it. How fast it gives way (character.js). */
  shove(key, at, n, speed) {
    const piece = this.of.get(key);
    if (!piece || !this.sim || Math.abs(n.y) > 0.8) return 0;
    const b = piece.body, way = [-n.x, -n.y, -n.z], p = [at.x, Math.min(at.y, b.x[1]), at.z], now = m.dot(this.sim.speedAt(b, p), way);
    if (now >= speed || !b.im) return Math.min(speed, Math.max(0, now));
    const give = this.sim.give(b, p, way), j = Math.min((speed - now) / (give + 1 / Math.max(5, this.weight)), PUSH / 60);
    this.sim.push(b, p, m.times(way, j));
    return Math.max(0, Math.min(speed, now + j * give));
  }
  /** What your character stands on moves under it: [x, y, z, turn] a second, or null. */
  carry(key, at) {
    const b = this.of.get(key)?.body;
    if (b) { if (b.resting) return null; const v = this.sim.speedAt(b, [at.x, at.y, at.z]); return [...v, b.w[1]]; }
    const p = key?.p, v = p?.Velocity, w = p?.RotVelocity; // (a conveyor: anchored, with a speed)
    if (!v && !w) return null;
    return m.length(v ?? m.ONE) < 1e-3 && !w ? null : [...m.add(v ?? [0, 0, 0], w ? m.cross(w, m.sub([at.x, at.y, at.z], p.CFrame)) : [0, 0, 0]), w?.[1] ?? 0];
  }

  // ---- the frame -------------------------------------------------------------------------
  load() {
    this.loading ??= import("/lite/physics.js").then(async ({ load }) => { const r = await fetch("/lite/physics.wasm"); if (!r.ok) throw new Error(`physics.wasm: ${r.status}`); const make = await load(new Uint8Array(await r.arrayBuffer())); this.sim = make(); this.pair = (a, b) => (a < b ? `${a} ${b}` : `${b} ${a}`); })
      .catch((error) => { console.error(`loose parts stay where they are: ${error.message}`); });
  }
  step(dt, now) {
    if (now > this.looked) { this.looked = now + 100; this.look(now); }
    const { sim } = this;
    if (!sim || !this.pieces.size) return;
    sim.gravity = this.ws?.p.Gravity || 196.2;
    // Whoever leads goes first; what nobody leads any more falls by itself.
    for (const piece of this.pieces) {
      const { rig, body } = piece;
      if (!piece.led || !rig) continue;
      if (now - piece.word > (piece.quick ? 1500 : 600)) { piece.led = false; sim.lead(body, false); if (piece.quick) sim.speed(body, [0, 0, 0], [0, 0, 0]); else sim.sleep(body); continue; }
      rig.follow(dt); body.goal = cframe(rig.frames.get(rig.root)); body.x = body.goal.slice(0, 3); body.v = rig.goal.v.toArray();
    }
    this.surround(now);
    this.bodies();
    this.fill(dt, now);
    if (this.walker.ground && !this.seated()) { const piece = this.of.get(this.walker.on); if (piece && !piece.led) { const w = this.walker.p; sim.push(piece.body, [w.x, w.y - this.walker.stand, w.z], [0, -Math.min(this.weight, 4 * sim.mass(piece.body)) * sim.gravity * dt, 0]); } }
    const { own, walker } = this;
    own.im = this.me()?.rig && !this.seated() ? 1 / Math.max(5, this.weight) : 0; own.x = walker.p.toArray(); own.v = walker.v.toArray(); own.w = [0, 0, 0];
    const pulled = sim.bonds.some((o) => o.a.own || o.b.own);
    sim.step(dt);
    if (pulled && own.im) { walker.v.fromArray(own.v); if (own.v[1] > 5) walker.ground = false; }
    const lost = this.ws?.p.FallenPartsDestroyHeight ?? -500;
    for (const piece of this.pieces) {
      const { body } = piece;
      if (!body.frame.every(Number.isFinite)) { this.undo(piece); for (const q of piece.parts) this.not.add(q); continue; }
      if (body.frame[1] < lost && !piece.led) { this.undo(piece); for (const q of piece.parts) if (!q.gone) this.world.drop(q); continue; }
      if (body.resting && !piece.led) { if (piece.rig) { this.show(piece); this.settle(piece); piece.told = true; } continue; }
      this.raise(piece); this.show(piece);
    }
    if (now - this.sent > 48) this.report(now);
  }
  seated() { return Boolean(this.me()?.rig?.held); }
  show(piece) {
    const { rig } = piece;
    if (!rig) return;
    if (!piece.led) rig.frames.get(rig.root).copy(matrixOf(piece.body.frame));
    rig.pose();
    for (const [q, f] of rig.frames) { q.p.CFrame = cframe(f); this.parts.move(q); this.colliders.follow(q, f); }
  }
  /** Ten times a second: what may be loose, what holds. */
  look(now) {
    let left = 40;
    for (const [part, at] of this.due) {
      if (at > now) continue;
      if (this.form(part, now)) this.due.delete(part); else this.due.set(part, now + (now - (part.looseSince ?? now) > 15000 ? 3000 : 400));
      if (--left < 0) break;
    }
    this.live = [];
    for (const o of this.bonds.values()) {
      if (o.i.gone || !this.ends(o, now)) continue;
      const mine = (part) => part && this.rigOf.get(part)?.mine;
      if (this.of.has(o.a) || this.of.has(o.b)) this.live.push(o); else if (o.kind !== "NoCollisionConstraint" && (mine(o.a) || mine(o.b))) this.live.push(o);
    }
    if (now > this.weighed) { this.weighed = now + 2000; let w = 0; for (const q of this.me()?.rig?.frames.keys() ?? []) if (!q.p.Massless && q.p.size) w += massOf(q); this.weight = Math.min(400, w); }
  }
  /** The body a bond's end is on: a piece's, your own character, or something that goes its own way. */
  bodyOf(o, side, dt) {
    const part = o[side];
    if (!part) return (o[`${side}s`] ??= still());
    const piece = this.of.get(part);
    if (piece) { const at = side === "a" ? o.at : o.bt; o[`${side}l`] = part === piece.root ? at : m.mul(piece.rel.get(part), at); return piece.body; }
    const f = this.stage.frame(part), mine = this.rigOf.get(part)?.mine;
    if (mine) { return (o[`${side}m`] ??= Object.create(this.own, { place: { value: (at) => m.mul(this.stage.frame(part), at) } })); }
    const s = (o[`${side}s`] ??= still()), was = s.x;
    s.at = f; s.x = f.slice(0, 3); s.v = s.seen && dt ? m.times(m.sub(s.x, was), 1 / dt) : [0, 0, 0]; if (m.length(s.v) > 200) s.v = [0, 0, 0]; s.seen = 1;
    return s;
  }
  /** Gives the physics what holds and drives the pieces. */
  fill(dt, now) {
    const { sim } = this, apart = new Set();
    sim.bonds.length = 0;
    for (const o of this.live ?? []) {
      if (o.i.gone || (!this.of.has(o.a) && !this.of.has(o.b))) continue;
      if (o.kind === "NoCollisionConstraint") { apart.add(this.pair(o.a.id, o.b.id)); continue; }
      const a = this.bodyOf(o, "a", dt), b = this.bodyOf(o, "b", dt);
      if (a === b && !MOVER.test(o.kind)) continue; // (within one piece, which is stiff)
      sim.bonds.push(Object.assign((o.job ??= { kind: o.kind, get: o.get }), { a, b, at: o.al ?? o.at, bt: o.bl ?? o.bt }));
      o.al = o.bl = undefined;
    }
    sim.apart = apart;
  }
  /** What pulls or drives your own character only (character.js, between its speeding up and its going): flying, dashes, leashes. */
  drive(dt) {
    const live = this.live?.filter((o) => !o.i.gone && o.kind !== "NoCollisionConstraint" && o.a && !this.of.has(o.a) && !this.of.has(o.b));
    if (!live?.length || !this.me()?.rig) return;
    const { own, walker } = this, jobs = [];
    own.im = 1 / Math.max(5, this.weight); own.x = walker.p.toArray(); own.v = walker.v.toArray(); own.w = [0, 0, 0];
    for (const o of live) {
      const a = this.bodyOf(o, "a", dt), b = this.bodyOf(o, "b", dt);
      if (TURNS.test(o.kind)) { this.face(o, dt); continue; }
      if (a.own && b.own && !MOVER.test(o.kind)) continue;
      jobs.push(Object.assign((o.job ??= { kind: o.kind, get: o.get }), { a, b, f: a.place(o.at), g: b.place(o.bt) }));
    }
    if (!jobs.length) return;
    hold(jobs, dt);
    walker.v.fromArray(own.v);
    if (walker.v.y > 5) { walker.ground = false; walker.sinceGround = Math.max(walker.sinceGround, 0.6); }
  }
  /** Something turns your character: which way it faces is all of that a walking one follows. */
  face(o, dt) {
    const { walker } = this, g = o.get;
    if (/Velocity$/.test(o.kind)) { walker.yaw += (g("AngularVelocity")?.[1] ?? 0) * dt; return; }
    if (o.kind === "BodyGyro" && !(g("MaxTorque")[1] > 0)) return;
    const to = o.kind === "BodyGyro" || g("Mode") === 0 ? g("CFrame") : o.b ? m.mul(this.stage.frame(o.b), o.bt) : null;
    if (!to) return;
    const by = Math.atan2(to[5], to[11]) - walker.yaw; walker.yaw += Math.atan2(Math.sin(by), Math.cos(by)) * (1 - Math.exp(-dt * (g("Responsiveness") ?? 15)));
  }
  /** Characters near loose things, as bodies they bump into. */
  bodies() {
    const { sim } = this; let n = (this.tick = (this.tick ?? 0) + 1);
    for (const rig of this.rigs.values()) {
      if (rig.loose) continue;
      const root = rig.frames.get(rig.root).elements;
      if (n++ % 6 === 0 || rig.nearLoose === undefined) { rig.nearLoose = false; for (const piece of this.pieces) { const f = piece.body.frame; if ((f[0] - root[12]) ** 2 + (f[1] - root[13]) ** 2 + (f[2] - root[14]) ** 2 < 400) { rig.nearLoose = true; break; } } }
      if (!rig.nearLoose) { if (rig.bumper) { sim.drop(rig.bumper); rig.bumper = null; } continue; }
      const at = cframe(rig.frames.get(rig.root));
      if (!rig.bumper) {
        rig.bumper = sim.body(at, { glides: true });
        const back = m.inverse(at), stuff = [0.7, 0.3, 0.2];
        if (rig.mine) for (const [y, r] of [[0, 0.88], [1.4, 0.72]]) sim.shape(rig.bumper, { kind: "ball", half: [r], at: m.at([0, y, 0]), stuff, meets: "body" });
        else for (const [q, f] of rig.frames) if (q.p.size && solidPart(q)) sim.shape(rig.bumper, { kind: "box", half: m.times(q.p.size, 0.5), at: m.mul(back, cframe(f)), stuff, meets: "body" });
        (this.bumpers ??= new Set()).add(rig);
      } else if (m.length(m.sub(at, rig.bumper.frame)) > 10) sim.place(rig.bumper, at); else rig.bumper.goal = at;
    }
    for (const rig of this.bumpers ?? []) if (this.rigs.get(rig.root) !== rig) { this.bumpers.delete(rig); if (rig.bumper) sim.drop(rig.bumper); rig.bumper = null; }
  }
  /** The map around what moves. */
  surround(now) {
    const { sim, colliders } = this;
    if (this.version !== colliders.version) {
      for (const [c, made] of this.statics) if (colliders.byKey.get(c.key) !== c || this.of.has(c.key)) { for (const s of made.values()) if (s) sim.unshape(s); this.statics.delete(c); }
      for (const piece of this.pieces) piece.stir = true;
      this.version = colliders.version;
    }
    for (const piece of this.pieces) {
      const { body } = piece;
      if (body.resting || piece.led) continue;
      const [x, y, z] = body.frame;
      if (!piece.stir && Math.abs(x - piece.asked.x) + Math.abs(y - piece.asked.y) + Math.abs(z - piece.asked.z) < 1) continue;
      piece.stir = false; piece.asked.set(x, y, z);
      BOX.makeEmpty(); for (const q of piece.parts) { const c = colliders.byKey.get(q); if (c) BOX.union(c.box); else BOX.expandByPoint(V.set(x, y, z)); }
      BOX.expandByScalar(2 + Math.min(12, m.length(body.v) * 0.1));
      for (const c of [...colliders.near(BOX)]) if (c.solid && !this.of.has(c.key)) this.wall(c, BOX);
    }
    if (now > this.swept) {
      this.swept = now + 5000;
      for (const [c, made] of this.statics) { HERE.copy(c.box).expandByScalar(24); let used = false; for (const piece of this.pieces) { const f = piece.body.frame; if (HERE.containsPoint(V.set(f[0], f[1], f[2]))) { used = true; break; } } if (!used) { for (const s of made.values()) if (s) sim.unshape(s); this.statics.delete(c); } }
    }
  }
  wall(c, box) {
    let made = this.statics.get(c);
    if (!made) this.statics.set(c, (made = new Map()));
    const part = c.key.p ? c.key : null, stuff = part ? stuffOf(part) : [1, 0.5, 0.15], count = c.geometry ? (c.geometry.index?.count ?? c.geometry.attributes.position.count) / 3 : 0;
    if (c.kind !== "mesh" || count <= MANY) {
      if (made.has("all")) return;
      made.set("all", this.sim.shape(null, { ...this.wallForm(c, part), stuff }));
      return;
    }
    // A big mesh (terrain, a building in one): only the triangles about here.
    HERE.copy(box).intersect(c.box); if (HERE.isEmpty()) return;
    for (let x = Math.floor(HERE.min.x / CELL); x <= Math.floor(HERE.max.x / CELL); x++) for (let y = Math.floor(HERE.min.y / CELL); y <= Math.floor(HERE.max.y / CELL); y++) for (let z = Math.floor(HERE.min.z / CELL); z <= Math.floor(HERE.max.z / CELL); z++) {
      const key = `${x},${y},${z}`;
      if (made.has(key)) continue;
      const cell = new THREE.Box3(new THREE.Vector3(x, y, z).multiplyScalar(CELL), new THREE.Vector3(x + 1, y + 1, z + 1).multiplyScalar(CELL)).applyMatrix4(c.inverse), points = [];
      treeOf(c.geometry).shapecast({ intersectsBounds: (b) => b.intersectsBox(cell), intersectsTriangle: (t) => { if (t.intersectsBox?.(cell) ?? true) for (const p of [t.a, t.b, t.c]) { V.copy(p).applyMatrix4(c.matrix); points.push(V.x, V.y, V.z); } return false; } });
      made.set(key, points.length ? this.sim.shape(null, { kind: "mesh", points: new Float32Array(points), faces: Uint32Array.from({ length: points.length / 3 }, (_, i) => i), stuff }) : null);
    }
  }
  wallForm(c, part) {
    if (c.kind !== "mesh") return { kind: c.kind, half: [c.half.x, c.half.y, c.half.z], at: cframe(c.matrix) };
    const g = c.geometry, fidelity = part?.p.CollisionFidelity;
    if (part && fidelity === 2) return { kind: "box", half: m.times(part.p.size, 0.5), at: part.p.CFrame };
    if (g === shapes("cylinder").g) { const [at, s] = apart(c.matrix); return { kind: "tube", half: [s[0] / 2, s[1] / 2], at }; }
    const points = pointsOf(g, c.matrix);
    if (fidelity === 1 || g === shapes("wedge").g || g === shapes("corner").g) return { kind: "hull", points };
    return { kind: "mesh", points, faces: g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: points.length / 3 }, (_, i) => i) };
  }
  /** To the server, 20 times a second: where what moves is. */
  report(now) {
    this.sent = now;
    if (!this.owner) { for (const piece of this.pieces) piece.told = false; return; }
    const list = [];
    for (const piece of this.pieces) {
      if (piece.led || piece.worn || (!piece.rig && !piece.told)) continue;
      const b = piece.body, over = !piece.rig; piece.told = false;
      list.push({ id: piece.root.id, frame: b.frame, velocity: over ? null : b.v, spin: over ? null : b.w });
    }
    for (let i = 0; i < list.length; i += 24) this.send(looseItem(list.slice(i, i + 24), Math.round(now), ++this.seq));
  }
}
/** A mesh's points, moved by a matrix. */
function pointsOf(g, matrix) {
  const from = g.attributes.position, out = new Float32Array(from.count * 3);
  for (let i = 0; i < from.count; i++) { V.fromBufferAttribute(from, i).applyMatrix4(matrix); out[i * 3] = V.x; out[i * 3 + 1] = V.y; out[i * 3 + 2] = V.z; }
  return out;
}
