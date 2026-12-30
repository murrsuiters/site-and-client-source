// What holds or drives loose parts besides welds: Roblox's constraints (ropes, hinges, springs...) and its older BodyMovers.
// Before each small step of the physics (physics.js) every one of them says how fast its two ends may move against each other,
// as rows; going over the rows a few times gives speeds that suit them all (sequential impulses). Studs, seconds, radians,
// Roblox's own mass units. No three.js here: this goes into the file that is only fetched when a place has loose parts.
import * as m from "./maths.js";

const { add, sub, times, dot, cross, length, unit } = m, RAD = Math.PI / 180, FAR = 1e30;
const axis = (f, n) => [f[3 + n], f[6 + n], f[9 + n]], spot = (f) => [f[0], f[1], f[2]];
const clamp = (v, most) => Math.max(-most, Math.min(most, v));
const mulI = (I, v) => (I ? [I[0] * v[0] + I[1] * v[1] + I[2] * v[2], I[1] * v[0] + I[3] * v[1] + I[4] * v[2], I[2] * v[0] + I[4] * v[1] + I[5] * v[2]] : [0, 0, 0]);
/** Two directions square to one. */
function across(n) { const a = unit(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); return [a, cross(n, a)]; }
/** The turn from one place's rotation to another's: a vector along its axis, as long as its angle. */
export function turnTo(from, to) {
  const [x, y, z, w] = m.quat(m.mul(m.moved(to, [0, 0, 0]), m.inverse(m.moved(from, [0, 0, 0])))), s = Math.hypot(x, y, z);
  if (s < 1e-7) return [0, 0, 0];
  let a = 2 * Math.atan2(s, w); if (a > Math.PI) a -= 2 * Math.PI;
  return [x * a / s, y * a / s, z * a / s];
}

// A body here: { im: 1 / mass (0: nothing moves it), iI: its inverse inertia in the world (six numbers) or null, x: its centre, v, w }.
class Rows {
  constructor(h, was) { this.h = h; this.list = []; this.was = was; }
  put(row, key) {
    const { a, b, n } = row;
    let k = row.soft;
    if (row.turns) { row.ia = mulI(a.iI, n); row.ib = mulI(b.iI, n); k += dot(n, row.ia) + dot(n, row.ib); }
    else {
      row.ca = cross(row.ra, n); row.cb = cross(row.rb, n); row.ia = mulI(a.iI, row.ca); row.ib = mulI(b.iI, row.cb);
      k += a.im + b.im + dot(row.ca, row.ia) + dot(row.cb, row.ib);
    }
    if (k < 1e-12) return;
    row.m = 1 / k; row.key = key; row.imp = Math.max(row.lo, Math.min(row.hi, (this.was?.get(key) ?? 0) * 0.9));
    if (row.imp) push(row, row.imp);
    this.list.push(row);
  }
  /** Along a line: the end on b against the end on a goes at `goal` along n. */
  line(key, a, b, at, bt, n, goal, lo = -FAR, hi = FAR, soft = 0) { this.put({ a, b, n, ra: sub(at, a.x), rb: sub(bt, b.x), goal, lo, hi, soft, turns: false }, key); }
  /** About an axis: b against a turns at `goal`. */
  turn(key, a, b, n, goal, lo = -FAR, hi = FAR, soft = 0) { this.put({ a, b, n, goal, lo, hi, soft, turns: true }, key); }
}
function push(r, l) {
  const { a, b, n } = r;
  if (!r.turns) for (let i = 0; i < 3; i++) { a.v[i] -= n[i] * l * a.im; b.v[i] += n[i] * l * b.im; }
  if (a.iI) for (let i = 0; i < 3; i++) a.w[i] -= r.ia[i] * l;
  if (b.iI) for (let i = 0; i < 3; i++) b.w[i] += r.ib[i] * l;
}
function settle(r) {
  const { a, b, n } = r, now = r.turns ? dot(n, b.w) - dot(n, a.w) : dot(n, b.v) + dot(r.cb, b.w) - dot(n, a.v) - dot(r.ca, a.w);
  const was = r.imp, to = Math.max(r.lo, Math.min(r.hi, was + (r.goal - now - r.soft * was) * r.m));
  r.imp = to;
  if (to !== was) push(r, to - was);
}
/** A spring and damper as a soft row: [goal, soft] (worked out for the end of the step, so it never blows up). */
const springy = (h, k, c, off) => { const s = h * (c + h * k); return s > 1e-9 ? [-off * h * k / s, 1 / s] : null; };

const GROUND = { im: 0, iI: null, x: [0, 0, 0], v: [0, 0, 0], w: [0, 0, 0] };
const HOLD = 0.2; // how much of an error goes in one step
/** One value between limits: a row for each limit it could reach in this step. */
function between(put, h, now, lo, hi) { if (now - lo < 0.5 || now < lo) put("lo", (lo - now) * (now < lo ? HOLD : 1) / h, 0, FAR); if (hi - now < 0.5 || now > hi) put("hi", (hi - now) * (now > hi ? HOLD : 1) / h, -FAR, 0); }
/** A motor or servo along or about one value. g: reads the constraint's own numbers, by these names. */
function driven(put, h, speedNow, now, { kind, speed, force, rate, servo, servoForce, target, eager }) {
  if (kind === 1) put("drive", speedNow + clamp(speed - speedNow, rate * h), -force * h, force * h);
  else if (kind === 2) put("drive", clamp((target - now) * Math.min(eager, 0.5 / h), Math.abs(servo)), -servoForce * h, servoForce * h);
}
/** The middle where a constraint keeps two attachments at one point. */
function joined(rows, a, b, p, q) { const d = sub(q, p); for (let i = 0; i < 3; i++) { const n = [0, 0, 0]; n[i] = 1; rows.line(`p${i}`, a, b, p, q, n, -d[i] * HOLD / rows.h); } }
/** Keeps two axes along each other. */
function alongside(rows, a, b, x, y) { const off = cross(x, y), [s, t] = across(x), flip = dot(x, y) < 0 ? Math.PI : 1; rows.turn("s", a, b, s, -dot(off, s) * flip * HOLD / rows.h); rows.turn("t", a, b, t, -dot(off, t) * flip * HOLD / rows.h); }
const angleOn = (x, y, z) => Math.atan2(dot(cross(y, z), x), dot(y, z));
function hinge(rows, a, b, f, g, get, axisOf = 0, refer = 1) {
  const x = axis(f, axisOf), h = rows.h;
  joined(rows, a, b, spot(f), spot(g));
  alongside(rows, a, b, x, axis(g, axisOf));
  if (!get) return;
  const now = angleOn(x, axis(f, refer), axis(g, refer)), put = (key, goal, lo, hi) => rows.turn(key, a, b, x, goal, lo, hi), speed = dot(x, b.w) - dot(x, a.w);
  spin(put, h, speed, now, get, "LimitsEnabled", "ActuatorType");
}
function spin(put, h, speed, now, get, limits, actuator, more = "MotorMaxAcceleration") {
  if (get(limits)) between(put, h, now, get("LowerAngle") * RAD, get("UpperAngle") * RAD);
  let target = get("TargetAngle") * RAD;
  if (!get(limits)) target = now + Math.atan2(Math.sin(target - now), Math.cos(target - now));
  driven(put, h, speed, now, { kind: get(actuator), speed: get("AngularVelocity"), force: get("MotorMaxTorque"), rate: get(more) || 5e5, servo: get("AngularSpeed"), servoForce: get("ServoMaxTorque"), target, eager: get("AngularResponsiveness") ?? 45 });
}
/** What may slide along the first end's axis. */
function slides(rows, a, b, f, g, get) {
  const x = axis(f, 0), p = spot(f), q = spot(g), d = sub(q, p), h = rows.h;
  across(x).forEach((n, i) => rows.line(`p${i}`, a, b, q, q, n, -dot(d, n) * HOLD / h)); // (both sides pushed where the second end is)
  const now = dot(d, x), put = (key, goal, lo, hi) => rows.line(`along ${key}`, a, b, q, q, x, goal, lo, hi);
  const speed = dot(x, sub(add(b.v, cross(b.w, sub(q, b.x))), add(a.v, cross(a.w, sub(q, a.x)))));
  if (get("LimitsEnabled")) between(put, h, now, get("LowerLimit") ?? 0, get("UpperLimit") ?? 5);
  driven(put, h, speed, now, { kind: get("ActuatorType") ?? 0, speed: get("Velocity") ?? 0, force: get("MotorMaxForce") ?? 0, rate: get("MotorMaxAcceleration") || 5e5, servo: get("Speed") ?? 0, servoForce: get("ServoMaxForce") ?? 0, target: get("TargetPosition") ?? 0, eager: get("LinearResponsiveness") ?? 45 });
}
/** Drives a body's speed at a point (or its middle) to a wanted one, with no more than so much force along each axis (world). */
function drive(rows, a, b, at, goal, force, soft = 0) { for (let i = 0; i < 3; i++) if (force[i] > 0) { const n = [0, 0, 0]; n[i] = 1; rows.line(`v${i}`, a, b, at, at, n, goal[i], -force[i] * rows.h, force[i] * rows.h, soft); } }
function driveTurn(rows, a, b, goal, torque, soft = 0) { for (let i = 0; i < 3; i++) if (torque[i] > 0) { const n = [0, 0, 0]; n[i] = 1; rows.turn(`w${i}`, a, b, n, goal[i], -torque[i] * rows.h, torque[i] * rows.h, soft); } }
const all = (v) => [v, v, v], limited = (v, most) => { const l = length(v); return l > most ? times(v, most / l) : v; };
function force(b, at, f, h) { if (!b.im) return; for (let i = 0; i < 3; i++) b.v[i] += f[i] * b.im * h; if (b.iI) { const t = mulI(b.iI, cross(sub(at, b.x), f)); for (let i = 0; i < 3; i++) b.w[i] += t[i] * h; } }
const torque = (b, t, h) => { if (!b.iI) return; const w = mulI(b.iI, t); for (let i = 0; i < 3; i++) b.w[i] += w[i] * h; };
/** A vector given against an attachment or the world (Enum.ActuatorRelativeTo). */
const against = (v, to, f, g) => (to === 0 ? m.turn(f, v) : to === 1 && g ? m.turn(g, v) : v);

// name -> (rows, a, b, f, g, get): a and b the bodies of Attachment0 and Attachment1 (the parent part twice, for a BodyMover), f and g where
// those are now, get(name) one of the constraint's properties.
const KINDS = {
  RopeConstraint(rows, a, b, f, g, get, bond) {
    const p = spot(f), q = spot(g), d = sub(q, p), long = length(d), h = rows.h;
    bond.length ??= get("Length"); if (bond.told !== get("Length")) bond.length = bond.told = get("Length");
    if (get("WinchEnabled")) bond.length += clamp(get("WinchTarget") - bond.length, get("WinchSpeed") * h);
    const spare = bond.length - long;
    if (long > 1e-4 && spare < 1) rows.line("r", a, b, p, q, times(d, 1 / long), spare * (spare < 0 ? HOLD : 1) / h, -FAR, 0);
  },
  RodConstraint(rows, a, b, f, g, get) {
    const p = spot(f), q = spot(g), d = sub(q, p), long = length(d);
    if (long > 1e-4) rows.line("r", a, b, p, q, times(d, 1 / long), (get("Length") - long) * HOLD / rows.h);
  },
  SpringConstraint(rows, a, b, f, g, get) {
    const p = spot(f), q = spot(g), d = sub(q, p), long = length(d), n = long > 1e-4 ? times(d, 1 / long) : [0, 1, 0], h = rows.h, s = springy(h, get("Stiffness"), get("Damping"), long - get("FreeLength")), most = Math.min(FAR, get("MaxForce") * h);
    if (s) rows.line("r", a, b, p, q, n, s[0], -most, most, s[1]);
    if (get("LimitsEnabled")) between((key, goal, lo, hi) => rows.line(key, a, b, p, q, n, goal, lo, hi), h, long, get("MinLength"), get("MaxLength"));
  },
  BallSocketConstraint(rows, a, b, f, g, get) {
    joined(rows, a, b, spot(f), spot(g));
    const x = axis(f, 0), y = axis(g, 0), h = rows.h;
    if (get("LimitsEnabled")) {
      const off = cross(x, y), s = length(off), now = Math.atan2(s, dot(x, y)), most = get("UpperAngle") * RAD;
      if (now > most - 0.3) rows.turn("cone", a, b, s > 1e-5 ? times(off, 1 / s) : across(x)[0], (most - now) * (now > most ? HOLD : 1) / h, -FAR, 0);
      if (get("TwistLimitsEnabled")) { const [qx, , , qw] = m.quat(m.mul(m.inverse(f), g)); let t = 2 * Math.atan2(qx, qw); t = Math.atan2(Math.sin(t), Math.cos(t)); between((key, goal, lo, hi) => rows.turn(`twist ${key}`, a, b, x, goal, lo, hi), h, t, get("TwistLowerAngle") * RAD, get("TwistUpperAngle") * RAD); }
    }
    const rub = get("MaxFrictionTorque") || get("MaxFrictionTorqueXml");
    if (rub) driveTurn(rows, a, b, [0, 0, 0], all(rub));
  },
  HingeConstraint(rows, a, b, f, g, get) { hinge(rows, a, b, f, g, get); },
  PrismaticConstraint(rows, a, b, f, g, get) { slides(rows, a, b, f, g, get); const off = turnTo(f, g); for (let i = 0; i < 3; i++) { const n = [0, 0, 0]; n[i] = 1; rows.turn(`t${i}`, a, b, n, -off[i] * HOLD / rows.h); } },
  CylindricalConstraint(rows, a, b, f, g, get) {
    slides(rows, a, b, f, g, get);
    const x = axis(f, 0);
    alongside(rows, a, b, x, axis(g, 0));
    spin((key, goal, lo, hi) => rows.turn(`round ${key}`, a, b, x, goal, lo, hi), rows.h, dot(x, b.w) - dot(x, a.w), angleOn(x, axis(f, 1), axis(g, 1)), get, "AngularLimitsEnabled", "AngularActuatorType", "MotorMaxAngularAcceleration");
  },
  UniversalConstraint(rows, a, b, f, g, get) {
    joined(rows, a, b, spot(f), spot(g));
    const y = axis(f, 1), z = axis(g, 2), n = cross(y, z), l = length(n);
    if (l > 1e-3) rows.turn("u", a, b, times(n, 1 / l), -Math.asin(clamp(dot(y, z), 1)) * -HOLD / rows.h);
    if (get("LimitsEnabled")) { const x = axis(f, 0), off = cross(x, axis(g, 0)), s = length(off), now = Math.atan2(s, dot(x, axis(g, 0))), most = get("MaxAngle") * RAD; if (now > most) rows.turn("cone", a, b, times(off, 1 / s), (most - now) * HOLD / rows.h, -FAR, 0); }
  },
  PlaneConstraint(rows, a, b, f, g) { const x = axis(f, 0); rows.line("p", a, b, spot(g), spot(g), x, -dot(sub(spot(g), spot(f)), x) * HOLD / rows.h); alongside(rows, a, b, x, axis(g, 0)); },
  TorsionSpringConstraint(rows, a, b, f, g, get) {
    const x = axis(f, 0), y = axis(g, 0), off = cross(x, y), s = length(off), now = Math.atan2(s, dot(x, y)), n = s > 1e-5 ? times(off, 1 / s) : across(x)[0], h = rows.h, k = springy(h, get("Stiffness"), get("Damping"), now), most = Math.min(FAR, get("MaxTorque") * h);
    if (k) { rows.turn("r", a, b, n, k[0], -most, most, k[1]); if (get("Damping")) rows.turn("d", a, b, cross(x, n), 0, -most, most, 1 / (h * get("Damping"))); }
    if (get("LimitsEnabled") && now > get("MaxAngle") * RAD) rows.turn("cone", a, b, n, (get("MaxAngle") * RAD - now) * HOLD / h, -FAR, 0);
  },
  AlignPosition(rows, a, b, f, g, get) {
    const two = get("Mode") !== 0, to = two ? spot(g) : get("Position"), at = get("ApplyAtCenterOfMass") ? a.x : spot(f), off = sub(to, spot(f)), stiff = get("RigidityEnabled"), h = rows.h;
    const other = two && get("ReactionForceEnabled") ? b : GROUND, goal = limited(times(off, stiff ? 0.5 / h : Math.min(get("Responsiveness"), 0.5 / h)), get("MaxVelocity"));
    drive(rows, other, a, at, two && other === GROUND ? add(goal, add(b.v, cross(b.w, sub(to, b.x)))) : goal, stiff ? all(FAR) : get("ForceLimitMode") === 1 ? get("MaxAxesForce") : all(get("MaxForce")));
  },
  AlignOrientation(rows, a, b, f, g, get) {
    const two = get("Mode") !== 0, to = two ? g : get("CFrame"), type = get("AlignType"), one = get("PrimaryAxisOnly") || type === 0 || type === 2, stiff = get("RigidityEnabled"), h = rows.h;
    const off = one ? cross(axis(f, 0), two ? axis(g, 0) : unit(get("PrimaryAxis"))) : turnTo(f, to), goal = limited(times(off, stiff ? 0.5 / h : Math.min(get("Responsiveness"), 0.5 / h)), get("MaxAngularVelocity"));
    driveTurn(rows, two && get("ReactionTorqueEnabled") ? b : GROUND, a, goal, all(stiff ? FAR : get("MaxTorque")));
  },
  LinearVelocity(rows, a, b, f, g, get) {
    const to = get("RelativeTo"), mode = get("VelocityConstraintMode"), h = rows.h, at = spot(f), most = get("ForceLimitsEnabled") === false ? FAR : get("ForceLimitMode") === 1 ? null : get("MaxForce"), other = to === 1 && b !== a ? b : GROUND;
    if (mode === 0) rows.line("l", other, a, at, at, unit(against(get("LineDirection"), to, f, g)), get("LineVelocity"), -(most ?? get("MaxAxesForce")[0]) * h, (most ?? get("MaxAxesForce")[0]) * h);
    else if (mode === 1) [["PrimaryTangentAxis", 0], ["SecondaryTangentAxis", 1]].forEach(([n, i]) => { const l = (most ?? get("MaxPlanarAxesForce")[i]) * h; rows.line(`l${i}`, other, a, at, at, unit(against(get(n), to, f, g)), get("PlaneVelocity")[i], -l, l); });
    else drive(rows, other, a, at, against(get("VectorVelocity"), to, f, g), most === null ? get("MaxAxesForce") : all(most));
  },
  AngularVelocity(rows, a, b, f, g, get) { const to = get("RelativeTo"); driveTurn(rows, get("ReactionTorqueEnabled") && b !== a ? b : GROUND, a, against(get("AngularVelocity"), to, f, g), all(get("MaxTorque"))); },
  VectorForce(rows, a, b, f, g, get) { force(a, get("ApplyAtCenterOfMass") ? a.x : spot(f), against(get("Force"), get("RelativeTo"), f, g), rows.h); },
  Torque(rows, a, b, f, g, get) { torque(a, against(get("Torque"), get("RelativeTo"), f, g), rows.h); },
  LineForce(rows, a, b, f, g, get) {
    const d = sub(spot(g), spot(f)), long = Math.max(0.05, length(d)), of = Math.min(get("MaxForce"), get("Magnitude") / (get("InverseSquareLaw") ? long * long : 1)), way = times(d, of / long), own = get("ApplyAtCenterOfMass");
    force(a, own ? a.x : spot(f), way, rows.h);
    if (get("ReactionForceEnabled")) force(b, own ? b.x : spot(g), times(way, -1), rows.h);
  },
  // (the older ones: they work on the part they are in; their forces have a limit for each axis)
  BodyVelocity(rows, a, b, f, g, get) { const p = get("P"); if (p > 0) drive(rows, GROUND, a, a.x, get("Velocity"), get("MaxForce"), 1 / (rows.h * p)); },
  BodyPosition(rows, a, b, f, g, get) {
    const to = get("Position"), h = rows.h, most = get("MaxForce");
    for (let i = 0; i < 3; i++) { const s = springy(h, get("P"), get("D"), f[i] - to[i]), n = [0, 0, 0]; n[i] = 1; if (s && most[i] > 0) rows.line(`v${i}`, GROUND, a, a.x, a.x, n, s[0], -most[i] * h, most[i] * h, s[1]); }
  },
  BodyGyro(rows, a, b, f, g, get) {
    const off = turnTo(get("CFrame"), f), h = rows.h, most = get("MaxTorque");
    for (let i = 0; i < 3; i++) { const s = springy(h, get("P"), get("D"), off[i]), n = [0, 0, 0]; n[i] = 1; if (s && most[i] > 0) rows.turn(`w${i}`, GROUND, a, n, s[0], -most[i] * h, most[i] * h, s[1]); }
  },
  BodyAngularVelocity(rows, a, b, f, g, get) { const p = get("P"); if (p > 0) driveTurn(rows, GROUND, a, get("AngularVelocity"), get("MaxTorque"), 1 / (rows.h * p)); },
  BodyForce(rows, a, b, f, g, get) { force(a, a.x, get("Force"), rows.h); },
  BodyThrust(rows, a, b, f, g, get) { force(a, m.point(f, get("Location")), m.turn(f, get("Force")), rows.h); },
  // (joints made by old hinge surfaces: they turn about their own Z)
  Rotate(rows, a, b, f, g) { hinge(rows, a, b, f, g, null, 2, 1); }, RotateP(rows, a, b, f, g) { hinge(rows, a, b, f, g, null, 2, 1); }, RotateV(rows, a, b, f, g) { hinge(rows, a, b, f, g, null, 2, 1); }
};
/** One step's worth of all of them. bonds: [{ kind, a, b, f, g, get }]. */
export function hold(bonds, h, times = 10) {
  const every = [];
  for (const bond of bonds) {
    const rows = new Rows(h, bond.was);
    KINDS[bond.kind](rows, bond.a, bond.b, bond.f, bond.g, bond.get, bond);
    bond.rows = rows.list; every.push(...rows.list);
  }
  const back = [...every].reverse();
  for (let i = 0; i < times; i++) for (const r of i & 1 ? back : every) settle(r);
  for (const bond of bonds) { bond.was = new Map(bond.rows.map((r) => [r.key, r.imp])); bond.rows = null; }
}
