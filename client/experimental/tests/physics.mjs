// Checks the new client's physics on its own (no game, no browser): node client/experimental/build.mjs && node client/experimental/tests/physics.mjs
import { readFileSync } from "node:fs";
import * as m from "../src/maths.js";
const at = (p) => new URL(`../../web/lite/${p}`, import.meta.url);
const { load } = await import(at("physics.js")), bytes = readFileSync(at("physics.wasm"));
const make = await load(bytes);
const PLASTIC = [0.7, 0.3, 0.5], place = (x, y, z, turn = [0, 0, 0]) => m.moved(m.fromOrientation(turn), [x, y, z]);
let bad = 0;
const check = (what, ok, ...seen) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${what}${seen.length ? `: ${seen.map((v) => (typeof v === "number" ? v.toFixed(3) : v)).join(", ")}` : ""}`); };
const near = (a, b, by) => Math.abs(a - b) <= by;
const world = (floor = true) => { const s = make(); if (floor) s.shape(null, { kind: "box", half: [200, 0.5, 200], at: place(0, -0.5, 0), stuff: PLASTIC }); return s; };
const box = (s, frame, half = [1, 1, 1], stuff = PLASTIC) => { const b = s.body(frame); s.shape(b, { kind: "box", half, stuff, meets: "loose" }); s.weigh(b); return b; };
const run = (s, seconds, fps = 60, each) => { for (let i = 0; i < seconds * fps; i++) { each?.(i / fps); s.step(1 / fps); } };
const GROUND = { im: 0, iI: null, x: [0, 0, 0], v: [0, 0, 0], w: [0, 0, 0], place: (f) => f };
const bond = (kind, a, at, b, bt, given = {}) => ({ kind, a, b: b ?? GROUND, at, bt: bt ?? m.ONE, get: (n) => given[n] });

{ // a fall takes as long as it should, and ends lying on the floor
  const s = world(), b = box(s, place(0, 20.5, 0)); let when = 0;
  for (let i = 0; i < 240; i++) { s.step(1 / 60); if (!when && b.frame[1] < 1.1) when = (i + 1) / 60; }
  check("fall of 19.5 studs takes 0.446 s", near(when, Math.sqrt(2 * 19.5 / 196.2), 0.03), when);
  check("lies on the floor, asleep", near(b.frame[1], 1, 0.05) && b.resting, b.frame[1], b.resting);
  check("mass: size x density", near(s.mass(b), 8 * 0.7, 0.01), s.mass(b));
}
{ // a stack of eight stands
  const s = world(), all = Array.from({ length: 8 }, (_, i) => box(s, place(0, 1 + i * 2, 0)));
  run(s, 6); check("a stack of 8 stands still", all.every((b, i) => Math.hypot(b.frame[0], b.frame[2]) < 0.1 && near(b.frame[1], 1 + i * 2, 0.15)) && all.every((b) => b.resting), all.at(-1).frame[1]);
}
for (const fps of [30, 60, 144]) { // a rope's end
  const s = world(false), b = box(s, place(3, 0, 0), [0.5, 0.5, 0.5]);
  s.bonds = [bond("RopeConstraint", b, place(0, 0.5, 0), null, place(0, 10, 0), { Length: 10 })];
  let most = 0, low = 1e9; run(s, 6, fps, () => { const p = m.point(b.frame, [0, 0.5, 0]), d = Math.hypot(p[0], p[1] - 10, p[2]); most = Math.max(most, d); low = Math.min(low, b.frame[1]); });
  check(`rope of 10 at ${fps} fps: never longer than 10.1, swings`, most < 10.1 && Math.abs(low + 0.5) < 0.1, most, low);
}
{ // a chain of ropes hangs straight down
  const s = world(false), links = Array.from({ length: 6 }, (_, i) => box(s, place(1 + i * 1.5, 10, 0), [0.25, 0.25, 0.25]));
  s.bonds = links.map((b, i) => bond("RopeConstraint", b, m.ONE, links[i - 1] ?? null, i ? m.ONE : place(0, 10, 0), { Length: 1.5 }));
  let long = 0, top = 0; run(s, 20, 60, () => { links.forEach((b, i) => { const p = links[i - 1]?.frame ?? [0, 10, 0]; long = Math.max(long, m.length(m.sub(b.frame.slice(0, 3), p.slice(0, 3)))); top = Math.max(top, b.frame[1]); }); });
  check("six on ropes, let fall: no rope longer than 1.75, none swings higher than it started", long < 1.75 && top < 10.3, long, top);
}
{ // a door on a hinge, turned by a servo to 90 degrees, stays on its hinge
  const s = world(false), b = box(s, place(2, 5, 0), [2, 4, 0.2]), up = m.mul(place(0, 0, 0), m.fromOrientation([0, 0, 90])); // (attachment X along the world's Y)
  const given = { ActuatorType: 2, TargetAngle: 90, AngularSpeed: 2, ServoMaxTorque: 1e5, LimitsEnabled: false, AngularResponsiveness: 45 };
  s.bonds = [{ ...bond("HingeConstraint", null, m.moved(up, [0, 5, 0]), b, m.moved(up, [-2, 0, 0]), given), a: GROUND, b, at: m.moved(up, [0, 5, 0]), bt: m.moved(up, [-2, 0, 0]) }];
  run(s, 0.4); const mid = m.orientation(b.frame)[1]; run(s, 3); const pin = m.point(b.frame, [-2, 0, 0]);
  check("hinge servo: about 46 degrees after 0.4 s, 90 at the end", near(Math.abs(mid), 46, 8) && near(Math.abs(m.orientation(b.frame)[1]), 90, 1.5), mid, m.orientation(b.frame)[1]);
  check("the door stays on its hinge", m.length(m.sub(pin, [0, 5, 0])) < 0.1, m.length(m.sub(pin, [0, 5, 0])));
  given.ActuatorType = 1; given.AngularVelocity = 3; given.MotorMaxTorque = 1e5; given.MotorMaxAcceleration = 5e5; s.wake(b); run(s, 1); check("hinge motor turns at 3 rad/s", near(Math.abs(b.w[1]), 3, 0.1), b.w[1]);
  Object.assign(given, { ActuatorType: 0, LimitsEnabled: true, LowerAngle: -45, UpperAngle: 45 }); s.place(b, m.mul(m.moved(m.ONE, [0, 5, 0]), place(2, 0, 0)), true); s.speed(b, null, [0, 6, 0]); let far = 0; run(s, 2, 60, () => { far = Math.max(far, Math.abs(m.orientation(b.frame)[1])); }); check("hinge limits hold 45 degrees", near(far, 45, 4), far);
}
{ // a spring rests where its pull is its load's weight
  const s = world(false), b = box(s, place(0, 5, 0), [0.5, 0.5, 0.5]); s.bonds = [bond("SpringConstraint", b, m.ONE, null, place(0, 10, 0), { Stiffness: 100, Damping: 10, FreeLength: 4, MaxForce: Infinity })];
  run(s, 8); check("spring: 4 + weight / stiffness = 5.37", near(10 - b.frame[1], 4 + 0.7 * 196.2 / 100, 0.05), 10 - b.frame[1]);
}
{ // ball and socket with a cone; prismatic with limits
  const s = world(false), b = box(s, place(2, 10, 0), [1, 0.3, 0.3]), down = m.fromOrientation([0, 0, -90]);
  s.bonds = [{ ...bond("BallSocketConstraint", b, m.ONE, null), a: GROUND, at: m.moved(down, [0, 10, 0]), b, bt: place(-2, 0, 0), get: (n) => ({ LimitsEnabled: true, UpperAngle: 40 })[n] }];
  run(s, 1); const x = [b.frame[3], b.frame[6], b.frame[9]], a = Math.acos(-x[1]) * 180 / Math.PI; check("ball and socket: within its cone of 40 degrees, at its point", a < 44 && m.length(m.sub(m.point(b.frame, [-2, 0, 0]), [0, 10, 0])) < 0.1, a);
  const t = world(false), l = box(t, place(0, 10, 0)), upright = m.fromOrientation([0, 0, 90]);
  t.bonds = [{ kind: "PrismaticConstraint", a: GROUND, at: m.moved(upright, [0, 10, 0]), b: l, bt: upright, get: (n) => ({ LimitsEnabled: true, LowerLimit: -3, UpperLimit: 3 })[n] }];
  run(t, 3); check("prismatic: slides down to its limit of 3, upright", near(l.frame[1], 7, 0.1) && Math.hypot(l.frame[0], l.frame[2]) < 0.05 && l.frame[7] > 0.999, l.frame[1], l.frame[0]);
}
{ // the older movers
  const s = world(false), b = box(s, place(0, 5, 0));
  s.bonds = [{ kind: "BodyPosition", a: b, b, at: m.ONE, bt: m.ONE, get: (n) => ({ Position: [4, 12, 0], MaxForce: [4e4, 4e4, 4e4], P: 10000, D: 1250 })[n] }, { kind: "BodyGyro", a: b, b, at: m.ONE, bt: m.ONE, get: (n) => ({ CFrame: m.fromOrientation([0, 70, 0]), MaxTorque: [4e5, 4e5, 4e5], P: 3000, D: 500 })[n] }];
  run(s, 4); check("BodyPosition and BodyGyro bring it there", m.length(m.sub(b.frame, [4, 12, 0])) < 0.3 && near(m.orientation(b.frame)[1], 70, 2), ...b.frame.slice(0, 3), m.orientation(b.frame)[1]);
  const t = world(false), c = box(t, place(0, 5, 0)); t.bonds = [{ kind: "BodyVelocity", a: c, b: c, at: m.ONE, bt: m.ONE, get: (n) => ({ Velocity: [0, 10, 0], MaxForce: [4e4, 4e4, 4e4], P: 1250 })[n] }];
  run(t, 2); check("BodyVelocity: up at 10, a little less for the weight", near(c.v[1], 10 - 5.6 * 196.2 / 1250, 0.3), c.v[1]);
  const u = world(), d = box(u, place(0, 1, 0)); u.bonds = [{ kind: "AlignPosition", a: d, b: GROUND, at: m.ONE, bt: m.ONE, get: (n) => ({ Mode: 0, Position: [0, 9, 5], MaxForce: 1e5, MaxVelocity: 20, Responsiveness: 20 })[n] }];
  run(u, 3); check("AlignPosition brings it there", m.length(m.sub(d.frame, [0, 9, 5])) < 0.3, ...d.frame.slice(0, 3));
}
{ // somebody walks into it: a character's body, led, pushes a crate that slept
  const s = world(), b = box(s, place(0, 1, 0)); run(s, 3); const slept = b.resting, who = s.body(place(-6, 3, 0), { glides: true }); s.shape(who, { kind: "box", half: [1, 1, 0.5], stuff: PLASTIC, meets: "body", at: place(0, -1, 0) });
  let x = -6; run(s, 1, 60, () => { x += 16 / 60; who.goal = place(x, 3, 0); }); check("a walking body wakes and pushes a crate", slept && b.frame[0] > 6, slept, b.frame[0]);
}
{ // a wedge-shaped hull and a ball on a mesh slope
  const s = world(), points = new Float32Array([-10, 10, -5, 10, 0, -5, 10, 0, 5, -10, 10, 5]); s.shape(null, { kind: "mesh", points, faces: new Uint32Array([0, 2, 1, 0, 3, 2]), stuff: PLASTIC });
  const b = s.body(place(-6, 10, 0)); s.shape(b, { kind: "ball", half: [1], stuff: PLASTIC, meets: "loose" }); s.weigh(b); run(s, 2); check("a ball rolls down a slope of triangles", b.frame[0] > 10 && near(b.frame[1], 1, 0.3), b.frame[0], b.frame[1]);
}
{ // parts that never meet
  const s = world(), a = s.body(place(0, 1, 0)), b = s.body(place(0, 6, 0)); s.shape(a, { kind: "box", half: [1, 1, 1], stuff: PLASTIC, meets: "loose", id: 5 }); s.weigh(a); s.shape(b, { kind: "box", half: [1, 1, 1], stuff: PLASTIC, meets: "loose", id: 9 }); s.weigh(b);
  s.apart.add("5 9"); run(s, 3); check("NoCollisionConstraint: through each other", near(b.frame[1], 1, 0.1) && near(a.frame[1], 1, 0.1), b.frame[1]);
}
{ // speed
  const s = world(), all = []; for (let i = 0; i < 200; i++) all.push(box(s, place((i % 10) * 2.5, 2 + Math.floor(i / 20) * 2.5, (Math.floor(i / 10) % 2) * 2.5)));
  const t = performance.now(); run(s, 2); const each = (performance.now() - t) / 120; run(s, 6); const q = performance.now(); run(s, 2); console.log(`     200 falling: ${each.toFixed(2)} ms a frame; at rest: ${((performance.now() - q) / 120).toFixed(3)} ms`);
}
console.log(bad ? `${bad} failed` : "all good"); process.exit(bad ? 1 : 0);
