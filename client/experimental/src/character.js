// Characters: the parts that hang together by joints and follow one root
// (a player's HumanoidRootPart, or a loose part the server moves).
import * as THREE from "three";
import { child } from "./world.js";
import { matrixOf } from "./scene.js";
import { placeIn } from "./skin.js";

const TURN = new THREE.Matrix4(), CARRY = new THREE.Matrix4(), BONE = new THREE.Matrix4(), ONE = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
// The order a client sends an R6 character's joint angles in (rna-game.mjs).
export const LIMBS = ["Right Shoulder", "Left Shoulder", "Right Hip", "Left Hip", "Neck", "RootJoint"];

export class Rig {
  constructor(root, links, mine = false) {
    this.root = root; this.mine = mine; this.links = links;
    this.model = root.parent;
    this.frames = new Map([[root, matrixOf(root.p.CFrame)]]); // part -> its place now
    this.posed = 0; // counts with every change of them (space.js)
    this.order = []; // [joint, from, to, before, after]: each part after the one it hangs on
    this.angles = {}; // joint name -> radians
    this.transforms = null; // Motor6D -> what its animations make of it (animate.js)
    this.goal = null; // where the server last said it is
    this.phase = 0;
    this.speed = 0;
    this.link();
  }
  /** Works out which parts hang on the root, through their joints; and what the root itself hangs on (a seat, somebody who carries it). */
  link() {
    this.order = []; this.held = null; this.fixed = Boolean(this.root.p.Anchored); // fixed: some of it is anchored
    const seen = new Set([this.root]), queue = [this.root], step = (joint, from, to) => {
      const forward = this.links.ends.get(joint)[0] === from.id;
      const { byId } = this.links.world, bone = (p) => { const e = byId.get(joint.p[p]); return e && (e.className === "Bone" || e.className === "Attachment") ? e : null; };
      const o = { bone: bone(forward ? "Part0" : "Part1"), end: bone(forward ? "Part1" : "Part0"), joint, from, to, before: null, after: null, motor: joint.className === "Motor6D" || joint.className === "Motor", back: !forward };
      if (joint.p.C0 && joint.p.C1 || /Weld$|Motor|Snap/.test(joint.className)) this.offsets(o);
      else if (joint.kept) { o.before = matrixOf(joint.kept); o.after = new THREE.Matrix4(); if (!forward) o.before.invert(); } // (a WeldConstraint, links.js)
      else { o.before = matrixOf(from.p.CFrame).invert().multiply(matrixOf(to.p.CFrame)); o.after = new THREE.Matrix4(); if (o.end) o.after.multiply(placeIn(o.end).invert()); }
      return o;
    };
    while (queue.length) {
      const from = queue.shift();
      for (const [joint, to] of this.links.from(from)) {
        if (seen.has(to) || !to.p.CFrame) continue;
        // Something that doesn't hang on us: it carries us instead (the first such joint counts; of two characters, the joint's Part0 carries).
        if (to.p.Anchored || (to.p.Name === "HumanoidRootPart" && to.parent !== this.model) || joint.p.Name === "SeatWeld") {
          const carries = to.p.Anchored || joint.p.Name === "SeatWeld" || this.links.ends.get(joint)[0] === to.id;
          if (to.p.Anchored) this.fixed = true;
          if (carries && !this.held && from === this.root) this.held = step(joint, to, from);
          continue;
        }
        seen.add(to); queue.push(to);
        this.order.push(step(joint, from, to));
      }
    }
    this.onBones = this.order.some((o) => o.bone) || Boolean(this.held?.bone); // (then a bone that moves moves parts too)
    for (const part of this.frames.keys()) if (!seen.has(part)) this.frames.delete(part);
    for (const part of seen) if (!this.frames.has(part)) this.frames.set(part, matrixOf(part.p.CFrame));
    this.stale = true; this.posed++;
  }
  /** A joint's own offsets (C0, C1) changed. False: this rig doesn't move by it. */
  reposed(joint) {
    const o = this.held?.joint === joint ? this.held : this.order.find((o) => o.joint === joint);
    if (!o) return false;
    this.offsets(o);
    this.stale = true;
    return true;
  }
  offsets(o) {
    const { joint, back } = o, c0 = matrixOf(joint.p.C0 ?? ONE), c1 = matrixOf(joint.p.C1 ?? ONE);
    [o.before, o.after] = back ? [c1, c0.invert()] : [c0, c1.invert()];
    // (a joint can hold on to a Bone: it goes along with it)
    if (o.end) o.after.multiply(placeIn(o.end).invert());
  }
  /** Where the thing that carries the root puts it, or null. frame: where a part is. */
  carried(frame) {
    const o = this.held;
    if (!o || o.from.gone) return null;
    const m = CARRY.multiplyMatrices(frame(o.from), o.before), turned = o.motor ? this.transforms?.get(o.joint) ?? o.joint.transform : null;
    if (turned) m.multiply(o.back ? TURN.copy(turned).invert() : turned);
    return m.multiply(o.after);
  }
  /** Puts every part where its joints say. */
  pose() {
    this.posed++;
    for (const o of this.order) {
      const f = this.frames.get(o.to).copy(this.frames.get(o.from));
      if (o.bone) f.multiply(placeIn(o.bone, BONE));
      f.multiply(o.before);
      const turned = o.motor ? this.transforms?.get(o.joint) ?? o.joint.transform : null, angle = !o.motor || turned ? 0 : o.joint.turning ? o.joint.turning.at : this.transforms ? 0 : this.angles[o.joint.p.Name];
      if (turned) f.multiply(o.back ? TURN.copy(turned).invert() : turned);
      else if (angle) f.multiply(TURN.makeRotationZ(o.back ? -angle : angle));
      f.multiply(o.after);
    }
  }
  /** Motors a script turns (SetDesiredAngle), at most MaxVelocity a 60th of a second. Whether any still moves. */
  motors(dt) {
    let any = false;
    for (const { joint, motor } of this.order) {
      const t = motor && joint.turning;
      if (!t || t.at === t.to) continue;
      const most = (joint.p.MaxVelocity || 0.1) * dt * 60, by = t.to - t.at;
      t.at = Math.abs(by) <= most ? t.to : t.at + Math.sign(by) * most; any = true;
    }
    if (any) this.stale = true;
    return any;
  }
  place(position, yaw, tilt = 0) { const m = this.frames.get(this.root).makeRotationY(yaw); if (Math.abs(tilt) > 1e-3) m.multiply(TURN.makeRotationX(-tilt)); m.setPosition(position); }

  /** Roblox's classic R6 walk: arms and legs swing against each other. */
  walk(dt, speed, onGround, seated = false, climb = null) {
    const amp = seated ? 0 : !onGround ? 0 : Math.min(1, speed / 14);
    this.phase += dt * 9 * Math.max(0.35, Math.min(2.5, speed / 16));
    const swing = Math.sin(this.phase) * amp;
    if (climb) this.reach = (this.reach ?? 0) + dt * 9 * Math.min(1, Math.abs(climb) / 11); // (climb: how fast, up or down)
    const pull = Math.sin(this.reach ?? 0);
    const goal = seated ? { "Right Shoulder": 1.57, "Left Shoulder": -1.57, "Right Hip": 1.57, "Left Hip": -1.57 }
      : climb !== null ? { "Right Shoulder": 2 + pull, "Left Shoulder": -2 + pull, "Right Hip": -pull / 2, "Left Hip": -pull / 2 }
      : !onGround ? { "Right Shoulder": 3.14, "Left Shoulder": -3.14, "Right Hip": 0, "Left Hip": 0 }
      : { "Right Shoulder": swing + 0.05, "Left Shoulder": swing - 0.05, "Right Hip": -swing, "Left Hip": -swing };
    const k = 1 - Math.exp(-dt * (onGround ? 18 : 10));
    for (const [name, to] of Object.entries(goal)) this.angles[name] = (this.angles[name] ?? 0) + (to - (this.angles[name] ?? 0)) * k;
  }

  // ---- somebody else's ----
  /** The server's word on where the root is (readMovement). */
  heard({ position, rotation, velocity }) {
    const m = matrixOf([...position, ...rotation]);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    m.decompose(p, q, s);
    this.goal = { p, q, v: new THREE.Vector3(...velocity), at: performance.now() };
    if (!this.now) this.now = { p: p.clone(), q: q.clone() };
    else if (this.now.p.distanceTo(p) > 40) { this.now.p.copy(p); this.now.q.copy(q); }
  }
  /** Puts it somewhere at once (a script here did), where it stays until the server says something else. */
  set(m) {
    this.frames.get(this.root).copy(m); const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
    if (this.goal) this.goal = { p, q, v: new THREE.Vector3(), at: performance.now() };
    if (this.now) this.now = { p: p.clone(), q: q.clone() };
    this.pose();
  }
  /** Glides towards it. Returns whether it moved. */
  follow(dt) {
    if (!this.goal) return false;
    const { p, q, v, at } = this.goal, age = Math.min(0.25, (performance.now() - at) / 1000);
    const target = p.clone().addScaledVector(v, age), k = 1 - Math.exp(-dt * 14);
    this.now.p.lerp(target, k);
    this.now.q.slerp(q, k);
    this.frames.get(this.root).compose(this.now.p, this.now.q, new THREE.Vector3(1, 1, 1));
    this.speed = Math.hypot(v.x, v.z);
    return this.speed > 0.1 || Math.abs(v.y) > 0.1 || this.now.p.distanceToSquared(target) > 1e-4 || this.now.q.angleTo(q) > 0.003 || this.stale;
  }
}

/** Your own character's movement: Roblox's humanoid as far as walking, jumping, steps, climbing, swimming and falling go. */
export class Walker {
  constructor(colliders) {
    this.colliders = colliders;
    this.p = new THREE.Vector3();
    this.v = new THREE.Vector3();
    this.yaw = 0;
    this.ground = false;
    this.stats = { speed: 16, jump: 50, hip: 0, gravity: 196.2 };
    this.stand = 3; // the root's height over the ground: half of itself, and an R6 character's legs
    this.sinceGround = 0;
    this.climbing = false; this.mayClimb = true; this.letGo = 0; // (letGo: seconds until it may take hold again, after a jump off)
    this.swimming = false; this.maySwim = true; this.water = null; // (water: how high it stands at a place, terrain.js)
    this.tilt = 0; // how far the body lies forward (radians)
    this.carry = this.drive = this.shove = null; // what loose things have to do with it (loose.js)
  }
  /** Puts the root somewhere (12 numbers), as scripts and the server do. */
  teleport(c) { this.p.set(c[0], c[1], c[2]); this.yaw = Math.atan2(c[5], c[11]); this.ground = this.climbing = this.swimming = false; this.tilt = 0; }
  /** One step: move is the wanted direction on the ground (length 0..1). */
  step(dt, move, jump) {
    const { speed, jump: power, gravity } = this.stats, v = this.v;
    this.letGo = Math.max(0, this.letGo - dt);
    if (this.climb(dt, move, jump)) { this.swimming = false; this.tilt = 0; return; }
    if (this.swim(dt, move, jump)) return;
    this.tilt *= Math.exp(-dt * 12);
    // What it stands on takes it along (a loose thing that moves, a conveyor), and a jump off that keeps the speed.
    const ride = this.ground ? this.carry?.(this.on, { x: this.p.x, y: this.p.y - this.stand, z: this.p.z }) : null;
    if (ride) { this.p.x += ride[0] * dt; this.p.y += ride[1] * dt; this.p.z += ride[2] * dt; this.yaw += ride[3] * dt; }
    // (On the ground full speed, or a stop, takes a thirtieth of a second: measured in a recording of the full client.)
    const k = 1 - Math.exp(-dt * (this.ground ? 60 : 6)), fell = v.y;
    v.x += (move.x * speed - v.x) * k;
    v.z += (move.z * speed - v.z) * k;
    if (jump && this.ground) { v.y = power; this.ground = false; this.sinceGround = 1; if (ride) { v.x += ride[0]; v.y += Math.max(0, ride[1]); v.z += ride[2]; } }
    if (!this.ground) v.y = Math.max(-300, v.y - gravity * dt);
    // (halfway between the speeds before and after, so a jump is as high at every frame rate)
    if (!this.ground && !jump && v.y > -300) this.p.y += (fell - v.y) * dt / 2;
    this.drive?.(dt); // (what a script put in it to push it: loose.js)
    // Fast movement in pieces no longer than half the body, so walls always count.
    const pieces = Math.max(1, Math.ceil((v.length() * dt) / 0.5));
    for (let i = 0; i < pieces; i++) {
      this.p.addScaledVector(v, dt / pieces);
      this.collide();
    }
    this.findGround(dt);
    if (Math.hypot(move.x, move.z) > 0.05) {
      let turn = Math.atan2(-move.x, -move.z) - this.yaw;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      this.yaw += turn * (1 - Math.exp(-dt * 14));
    }
  }
  /**
   * In deep water: any way it looks at (move goes up and down too), slowly up to the surface when left alone; at the surface a jump leaps out.
   * Returns whether it was one's step.
   */
  swim(dt, move, jump) {
    const was = this.swimming, v = this.v, top = this.maySwim && !this.letGo ? this.water?.(this.p) ?? null : null;
    this.swimming = false;
    if (top === null || this.p.y > top + (was ? 0.6 : -0.4)) return false; // (standing with the chest out: it walks)
    if (jump && this.p.y > top - 1.2) { v.y = this.stats.jump; this.letGo = 0.35; this.ground = false; this.sinceGround = 1; return false; }
    const rate = this.stats.speed * 0.875, float = top - 0.8, k = 1 - Math.exp(-dt * 8), wish = move.length();
    let up = jump ? rate : wish > 0.05 ? move.y * rate : 3;
    if (this.p.y > float) up = Math.min(up, (float - this.p.y) * 4);
    v.x += (move.x * rate - v.x) * k; v.y += (up - v.y) * k; v.z += (move.z * rate - v.z) * k;
    const pieces = Math.max(1, Math.ceil((v.length() * dt) / 0.5));
    for (let i = 0; i < pieces; i++) { this.p.addScaledVector(v, dt / pieces); this.collide(); }
    if (Math.hypot(move.x, move.z) > 0.05) {
      let turn = Math.atan2(-move.x, -move.z) - this.yaw; turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      this.yaw += turn * (1 - Math.exp(-dt * 14));
    }
    this.ground = false; this.sinceGround = 0.6; this.swimming = true;
    // Over the bottom it keeps its legs' length; where that lifts it out, it stands.
    const floor = this.colliders.ray(this.p, new THREE.Vector3(0, -1, 0), this.stand);
    if (floor && floor.normal.y > 0.2) {
      this.p.y += (this.stand - floor.distance) * (1 - Math.exp(-dt * 30)); v.y = Math.max(0, v.y);
      if (this.p.y > top - 0.4) { this.ground = true; this.sinceGround = 0; this.swimming = false; this.on = floor.key; v.y = 0; }
    }
    const ahead = -v.x * Math.sin(this.yaw) - v.z * Math.cos(this.yaw), lie = Math.abs(ahead) > 1 ? Math.max(-0.4, Math.min(2.2, Math.atan2(ahead, v.y) * 0.85)) : 0;
    this.tilt += (lie - this.tilt) * (1 - Math.exp(-dt * 6));
    return true;
  }
  /** On a ladder: up when walking at it, down when walking away from it, still otherwise. Returns whether it was one's step. */
  climb(dt, move, jump) {
    const was = this.climbing, v = this.v;
    this.climbing = false;
    if (!this.mayClimb || this.letGo) return false;
    const x = -Math.sin(this.yaw), z = -Math.cos(this.yaw), wish = Math.hypot(move.x, move.z), at = move.x * x + move.z * z; // (which way it faces)
    if (!was && at < 0.3) return false; // it takes hold only of what it walks at
    if (!this.ladder(x, z)) return false;
    const rate = this.stats.speed * 0.7;
    if (jump) {
      this.letGo = 0.4; this.ground = false; this.sinceGround = 1;
      v.set(-x * this.stats.speed, this.stats.jump, -z * this.stats.speed); // off, backwards
      return false;
    }
    const way = wish < 0.05 ? 0 : at > 0.2 ? 1 : at < -0.2 ? -1 : 0;
    v.set(0, way * rate * Math.min(1, wish), 0);
    if (way >= 0 && wish >= 0.05) {
      // Up against it (a ladder can lean) and facing it; walking mostly sideways turns away from it, and so lets go.
      const n = this.face, off = at > 0.5 && n ? 0.08 : 1, tx = off < 1 ? -n.x : move.x, tz = off < 1 ? -n.z : move.z;
      v.x = x * at * rate + (move.x - x * at) * rate * off; v.z = z * at * rate + (move.z - z * at) * rate * off;
      let turn = Math.atan2(-tx, -tz) - this.yaw; turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      this.yaw += turn * (1 - Math.exp(-dt * 14));
    } else if (way < 0) { v.x = x * 2; v.z = z * 2; }
    const up = v.y;
    this.p.addScaledVector(v, dt);
    this.collide();
    if (up > 0 && v.y > up) v.y = up;
    this.ground = false; this.sinceGround = 0.6; this.climbing = true;
    if (way <= 0) { this.findGround(dt); if (this.ground) this.climbing = false; } // down on the floor
    return true;
  }
  /** Whether what is in front can be climbed: a truss, or rungs no further apart than a step (Roblox looks at the shape, not at a name). */
  ladder(x, z) {
    const REACH = 1.7, STEP = 2.45, EACH = 0.25, way = new THREE.Vector3(x, 0, z), from = new THREE.Vector3(), low = this.p.y - this.stand + 0.2, hits = [];
    this.face = null;
    // (rays wide of the middle would find door frames: one line of them, from the feet to the top of the torso)
    for (let y = 0; y <= this.stand + 1; y += EACH) {
      const hit = this.colliders.ray(from.set(this.p.x, low + y, this.p.z), way, REACH, this.holds);
      if (hit && Math.abs(hit.normal.y) < 0.7) this.face ??= hit.normal;
      if (hit?.key.className === "TrussPart" && this.face) return true;
      // The ground is no ladder, nor is a mesh, which Roblox makes solid blocks of, unless it was asked to be exact (CollisionFidelity).
      if (hit && (!hit.key.p || (hit.key.className === "MeshPart" && hit.key.p.CollisionFidelity !== 3) || hit.key.p.CollisionFidelity === 1 || hit.key.p.CollisionFidelity === 2)) return false;
      hits.push(Boolean(hit));
    }
    // Rungs: held for at most 1.5 studs each, open in between, and the next one within a step.
    const rungs = []; let start = -1;
    hits.forEach((h, i) => { if (h && start < 0) start = i; if (start >= 0 && (!h || i === hits.length - 1)) { rungs.push([start * EACH, (h ? i + 1 : i) * EACH]); start = -1; } });
    return rungs.length > 1 && rungs[0][0] <= STEP && rungs.every(([a, b], i) => b - a <= 1.5 && (!i || a - rungs[i - 1][0] <= STEP));
  }
  holds = (c) => c.solid && !this.colliders.passes?.(c.key);
  collide() {
    // The torso and the head: two balls. The legs don't collide (Roblox's don't either), which is what climbs steps.
    for (const [y, r] of [[0, 0.95], [1.4, 0.8]]) {
      const c = new THREE.Vector3(this.p.x, this.p.y + y, this.p.z), was = c.clone();
      const pushes = this.colliders.push(c, r);
      if (!pushes.length) continue;
      this.p.add(c.sub(was));
      // (a loose thing gives way: shove says how fast)
      for (const n of pushes) { const into = this.v.dot(n); if (into < 0) this.v.addScaledVector(n, -into - (this.shove?.(n.key, n.at, n, -into) ?? 0)); }
    }
  }
  findGround(dt) {
    this.sinceGround += dt;
    if (this.v.y > 5 && this.sinceGround > 0.5) { this.ground = false; if (this.sinceGround < 1.05) return; }
    const down = new THREE.Vector3(0, -1, 0), reach = this.stand + (this.ground ? 1.1 : 0.1);
    let best = null;
    for (const [x, z] of [[0, 0], [0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]]) {
      const hit = this.colliders.ray(new THREE.Vector3(this.p.x + x, this.p.y + 0.2, this.p.z + z), down, reach + 0.2);
      if (hit && hit.normal.y > 0.2 && (!best || hit.distance < best.distance)) best = hit;
    }
    if (best && this.v.y <= 1) {
      const want = this.p.y + 0.2 - best.distance + this.stand;
      // Up steps quickly, down slopes softly.
      this.p.y += (want - this.p.y) * (1 - Math.exp(-dt * 30));
      this.v.y = 0;
      this.ground = true;
      this.sinceGround = 0;
      this.on = best.key;
    } else this.ground = false;
  }
}
export const rootOf = (model) => (model ? child(model, "Part", "HumanoidRootPart") ?? child(model, "MeshPart", "HumanoidRootPart") : null);

