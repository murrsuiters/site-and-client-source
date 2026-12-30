// Checks how the new client treats loose parts (client/experimental/src/loose.js) without a game, a server or a browser:
//   node client/experimental/build.mjs && node client/experimental/tests/loose.mjs
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (p) => fileURLToPath(new URL(p, import.meta.url)), out = join(mkdtempSync(join(tmpdir(), "loose-")), "all.mjs");
const canvas = () => new Proxy(function () {}, { get: (t, k) => (k === "width" || k === "height" ? 1 : k === "data" ? new Uint8ClampedArray(4) : k === Symbol.toPrimitive ? () => 0 : canvas()), set: () => true, apply: () => canvas() });
Object.assign(globalThis, { document: { createElement: canvas, createElementNS: canvas, body: canvas(), getElementById: canvas, addEventListener() {} }, innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { search: "", pathname: "/lite/1" }, addEventListener() {}, localStorage: { getItem: () => null, setItem() {} }, requestAnimationFrame() {}, Image: class {}, Worker: class { postMessage() {} addEventListener() {} } });
await build({ stdin: { contents: ["world", "links", "collide", "character", "loose", "ropes", "wire", "maths", "scene", "api"].map((n) => `export * as ${n} from "./${n}.js";`).join("\n") + 'export * as THREE from "three";', resolveDir: at("../src") }, outfile: out, bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], external: ["/lite/*", "/portal/*"], logLevel: "error" });
const L = await import(out), { THREE, maths: m } = L, { load } = await import(new URL("../../web/lite/physics.js", import.meta.url));
const make = await load(readFileSync(at("../../web/lite/physics.wasm"))), api = new L.api.Api(JSON.parse(readFileSync(at("../../web/lite/api.json"), "utf8")));
let bad = 0, clock = 1000; performance.now = () => clock;
const check = (what, ok, ...seen) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${what}${seen.length ? `: ${seen.map((v) => (typeof v === "number" ? v.toFixed(3) : v)).join(", ")}` : ""}`); };
const near = (a, b, by) => Math.abs(a - b) <= by;

/** The parts of main.js that matter here. */
function game() {
  const world = new L.world.World(api), links = new L.links.Links(world), colliders = new L.collide.Colliders(), rigs = new Map(), rigOf = new Map(), todo = new Set(), sent = [], drawn = { moves: 0, refreshed: 0 };
  let id = 100; world.service(1, "Workspace"); world.service(2, "Players");
  Object.defineProperty(world, "workspace", { get: () => world.services.get("Workspace") });
  const parts = { root: null, move() { drawn.moves++; }, refresh(p) { drawn.refreshed++; g.onPart(p, !p.gone && L.world.under(p, world.workspace)); } };
  const defaults = new Map(), get = (i, key) => { const own = i.p[key]; if (own !== undefined) return own; let d = defaults.get(i.className); if (!d) { d = {}; for (const p of api.of(i.className).props.values()) d[p.key] = p.def; defaults.set(i.className, d); } return d[key]; };
  const claim = (rig) => { for (const [p, r] of rigOf) if (r === rig && !rig.frames.has(p)) { rigOf.delete(p); parts.refresh(p); } rig.pose(); for (const p of rig.frames.keys()) if (rigOf.get(p) !== rig) { rigOf.set(p, rig); parts.refresh(p); } };
  const walker = new L.character.Walker(colliders), g = {
    world, links, colliders, rigs, rigOf, todo, sent, drawn, walker, me: null,
    addRig(root, mine = false, piece = null) { const rig = new L.character.Rig(root, links, mine); rig.loose = piece; rigs.set(root, rig); claim(rig); return rig; },
    dropRig(rig) { rigs.delete(rig.root); for (const [p, r] of rigOf) if (r === rig) { rigOf.delete(p); if (!p.gone) todo.add(p); } },
    onPart(p, there) {
      colliders.remove(p); p.solid = null; const rig = rigOf.get(p);
      if (!p.p.Anchored) loose.see(p, there && Boolean(p.p.CFrame)); else if (loose.of.has(p)) loose.see(p, false);
      if (!there || !p.p.CFrame || (rig && !rig.loose)) return;
      colliders.part(p, null, undefined, L.loose.solidPart(p));
    },
    joint(j) { for (const n of links.update(j)) { const p = world.byId.get(n); if (!p) continue; const rig = rigOf.get(p); loose.joint(p); if (rig?.loose) continue; if (rig) { rig.link(); claim(rig); } } },
    add(className, p, parent = world.workspace) { const i = ++id; world.record(i, className, parent.id, className === "Attachment" || !/Part|Seat/.test(className) ? p : { size: [2, 2, 2], CanCollide: true, Anchored: false, Material: 256, Color3uint8: [1, 1, 1], ...p }); return world.byId.get(i); },
    changes() {
      for (const i of world.removed) { if (L.world.isPart(i)) { loose.gone(i); colliders.remove(i); todo.delete(i); const r = rigs.get(i); rigOf.delete(i); if (r) g.dropRig(r); } else if (L.links.JOINT.test(i.className)) g.joint(i); else if (L.loose.BOND.test(i.className)) loose.unbond(i); } world.removed.length = 0;
      for (const i of world.changed) { if (L.world.isPart(i)) todo.add(i); else if (L.links.JOINT.test(i.className)) g.joint(i); else if (L.loose.BOND.test(i.className)) loose.bond(i); } world.changed.clear();
      for (const [i, name, value] of world.props) { if (i.gone) continue; if (name === "CFrame" && L.world.isPart(i)) { if (!loose.place(i, value)) todo.add(i); } else if (L.loose.BOND.test(i.className)) loose.bond(i); else if (name === "NetworkOwnerV3") loose.owns(i, value); else if (L.world.isPart(i)) todo.add(i); } world.props.length = 0;
      for (const p of todo) { todo.delete(p); parts.refresh(p); }
    },
    run(seconds, fps = 60, each) { for (let i = 0; i < seconds * fps; i++) { clock += 1000 / fps; g.changes(); each?.(i / fps); loose.step(1 / fps, clock); } },
    frame: (p) => { const r = rigOf.get(p)?.frames.get(p); return r ? cframe(r) : p.p.CFrame; }
  };
  const loose = (g.loose = new L.loose.Loose({ world, links, parts, colliders, rigs, rigOf, addRig: g.addRig, dropRig: g.dropRig, walker, camera: { position: new THREE.Vector3() }, todo, arriving: new Set(), stage: { frame: (p) => g.frame(p) }, me: () => g.me, send: (b) => sent.push(b), get, busy: () => false }));
  walker.carry = (k, a) => loose.carry(k, a); walker.shove = (...a) => loose.shove(...a); walker.drive = (dt) => loose.drive(dt);
  loose.sim = make(); loose.pair = (a, b) => (a < b ? `${a} ${b}` : `${b} ${a}`); world.loaded = true; loose.began = -1e6;
  g.floor = g.add("Part", { size: [400, 1, 400], CFrame: m.at([0, -0.5, 0]), Anchored: true });
  /** Your own character: a root, a torso and a head. */
  g.join = (p) => { const model = g.add("Model", { Name: "me" }); g.add("Humanoid", {}, model); const root = g.add("Part", { Name: "HumanoidRootPart", size: [2, 2, 1], CFrame: m.at(p), CanCollide: false }, model), torso = g.add("Part", { Name: "Torso", size: [2, 2, 1], CFrame: m.at(p) }, model); g.add("Motor6D", { Name: "RootJoint", Part0: root.id, Part1: torso.id }, model); g.changes(); const rig = g.addRig(root, true); g.me = { rig }; walker.teleport(m.at(p)); return root; };
  g.walk = (seconds, way = [0, 0, 0], jump = false) => { const move = new THREE.Vector3(...way), rig = g.me.rig; g.run(seconds, 60, () => { walker.step(1 / 60, move, jump); rig.place(walker.p, walker.yaw); rig.pose(); }); };
  return g;
}
const cframe = (k) => { const e = k.elements; return [e[12], e[13], e[14], e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]]; };

{ // falls, rests, becomes part of the map again, is woken by what hits it
  const g = game(), b = g.add("Part", { CFrame: m.at([0, 10, 0]) }); g.run(0.2); check("a part waits a moment, then falls", g.loose.pieces.size === 0 && near(b.p.CFrame[1], 10, 1e-6)); g.run(4);
  check("it lies on the floor, back in the map", near(b.p.CFrame[1], 1, 0.02) && !g.rigOf.has(b) && g.colliders.byKey.has(b), b.p.CFrame[1]);
  const quiet = g.drawn.moves; g.run(1); check("lying still it costs nothing", g.drawn.moves === quiet);
  const c = g.add("Part", { CFrame: m.at([0.7, 9, 0]) }); let woke = false; g.run(4, 60, () => { woke ||= g.rigOf.has(b); }); check("another one falls on it: it wakes, and both come to rest", woke && !g.rigOf.has(b) && !g.rigOf.has(c), b.p.CFrame[1], c.p.CFrame[1]);
}
{ // welds: one thing; anchored welds: none; the weld goes: it falls
  const g = game(), a = g.add("Part", { CFrame: m.at([0, 8, 0]) }), b = g.add("Part", { CFrame: m.at([2, 8, 0]) }), w = g.add("WeldConstraint", { Part0: a.id, Part1: b.id });
  const post = g.add("Part", { CFrame: m.at([20, 8, 0]), Anchored: true }), arm = g.add("Part", { CFrame: m.at([22, 8, 0]) }), hold = g.add("WeldConstraint", { Part0: post.id, Part1: arm.id });
  g.run(4); check("two welded parts fall as one", near(b.p.CFrame[0] - a.p.CFrame[0], 2, 0.01) && near(a.p.CFrame[1], 1, 0.05), a.p.CFrame[1], b.p.CFrame[0]); check("what is welded to something anchored stays", near(arm.p.CFrame[1], 8, 1e-6));
  g.world.drop(hold); g.run(4); check("without its weld it falls", near(arm.p.CFrame[1], 1, 0.05), arm.p.CFrame[1]);
  const was = b.p.CFrame.slice(0, 3); g.world.drop(w); g.world.put(a, "CFrame", m.at([0, 20, 40])); g.run(5); check("a script moves one of two that came apart: it falls from there, the other stays", near(a.p.CFrame[2], 40, 4) && near(a.p.CFrame[1], 1, 0.05) && near(m.length(m.sub(b.p.CFrame, was)), 0, 0.05), ...a.p.CFrame.slice(0, 3));
}
{ // the ground goes away; anchoring; nothing underneath
  const g = game(), shelf = g.add("Part", { size: [6, 1, 6], CFrame: m.at([0, 10, 0]), Anchored: true }), b = g.add("Part", { CFrame: m.at([0, 12, 0]) }); g.run(4); check("lies on a shelf", near(b.p.CFrame[1], 11.5, 0.05), b.p.CFrame[1]);
  g.world.drop(shelf); g.run(3); check("the shelf goes: it falls", near(b.p.CFrame[1], 1, 0.05), b.p.CFrame[1]);
  const c = g.add("Part", { CFrame: m.at([0, 30, 9]) }); g.run(0.6); g.world.put(c, "Anchored", true); g.run(0.1); const y = g.frame(c)[1]; g.run(1); check("anchored on its way it stops there", y < 30 && y > 1 && near(c.p.CFrame[1], y, 1e-6), y);
  const d = g.add("Part", { CFrame: m.at([1000, 30, 0]) }); g.loose.camera.position.set(1000, 30, 0); g.run(3); check("over nothing (its map isn't here yet) it waits", near(d.p.CFrame[1], 30, 1e-6)); g.loose.camera.position.set(0, 0, 0);
}
{ // you push it, stand on it, ride it
  const g = game(), b = g.add("Part", { size: [3, 3, 3], CFrame: m.at([6, 1.5, 0]) }); g.join([0, 3, 0]); g.run(2); g.walk(1, [1, 0, 0]);
  check("walking into a crate pushes it, nearly at walking speed", b.p.CFrame[0] > 11 && g.walker.p.x > 9 && g.walker.p.x < b.p.CFrame[0] - 2, b.p.CFrame[0], g.walker.p.x);
  const wall = g.add("Part", { size: [12, 12, 12], CFrame: m.at([0, 6, 20]), Material: 1088 }); g.walker.teleport(m.at([0, 3, 5])); g.run(2); g.walk(1.5, [0, 0, 1]); check("a big block of metal hardly moves", wall.p.CFrame[2] < 20.3 && g.walker.p.z < 14.5, wall.p.CFrame[2], g.walker.p.z);
  const raft = g.add("Part", { size: [10, 1, 10], CFrame: m.at([60, 0.5, 60]) }); g.run(3); g.walker.teleport(m.at([60, 4, 60])); g.walk(0.5); check("one stands on a loose raft", g.walker.ground && g.walker.on === raft && near(g.walker.p.y, 4, 0.1), g.walker.p.y);
  const from = g.walker.p.x; g.run(1, 60, () => { g.loose.fling(raft, "Velocity", [10, 0, 0]); g.walker.step(1 / 60, new THREE.Vector3(), false); }); check("and goes along with it", near(g.walker.p.x - from, 10, 1.2), g.walker.p.x - from);
}
{ // ropes: a lamp on a ceiling, a leash on you
  const g = game(), ceiling = g.add("Part", { size: [4, 1, 4], CFrame: m.at([0, 20, 0]), Anchored: true }), lamp = g.add("Part", { size: [1, 1, 1], CFrame: m.at([3, 16, 0]) }), a = g.add("Attachment", { CFrame: m.at([0, -0.5, 0]) }, ceiling), b = g.add("Attachment", { CFrame: m.at([0, 0.5, 0]) }, lamp);
  g.add("RopeConstraint", { Attachment0: a.id, Attachment1: b.id, Length: 6 }, ceiling); let low = 99; g.run(6, 60, () => { low = Math.min(low, g.frame(lamp)[1]); }); check("a lamp hangs on its rope", near(low, 13, 0.15), low);
  const root = g.join([40, 3, 0]), post = g.add("Part", { CFrame: m.at([40, 1, -10]), Anchored: true }), c = g.add("Attachment", {}, post), d = g.add("Attachment", {}, root), leash = g.add("RopeConstraint", { Attachment0: c.id, Attachment1: d.id, Length: 14 }, post);
  g.run(0.5); g.walk(2, [0, 0, 1]); check("a leash of 14 holds you", g.walker.p.z > 2 && g.walker.p.z < 6.5, g.walker.p.z); g.world.drop(leash); g.run(0.2); g.walk(1, [0, 0, 1]); check("until it is gone", g.walker.p.z > 14, g.walker.p.z);
  g.add("BodyVelocity", { Velocity: [0, 30, 0], MaxForce: [1e5, 1e5, 1e5] }, root); g.run(0.2); const y = g.walker.p.y; g.walk(1); check("BodyVelocity lifts you", g.walker.p.y - y > 24, g.walker.p.y - y);
}
{ // the server's word; ours to the server
  const g = game(), b = g.add("Part", { CFrame: m.at([0, 1, 0]) }); g.run(3); const word = (x, v) => ({ id: b.id, position: [x, 1, 0], rotation: m.ONE.slice(3), velocity: [v, 0, 0] });
  g.run(1, 60, (t) => { if (Math.round(t * 60) % 6 === 0) g.loose.heard(b, word(t * 10, 10)); }); check("follows what is sent", near(g.frame(b)[0], 9, 1.5), g.frame(b)[0]); g.loose.heard(b, word(10, 0)); g.run(2); check("and stays where the last word was", near(b.p.CFrame[0], 10, 0.05) && !g.rigOf.has(b) && g.sent.length === 0, b.p.CFrame[0], g.sent.length);
  const mine = g.add("Part", { CFrame: m.fromOrientation([20, 40, 60]).with(1, 12).with(0, 5), NetworkOwnerV3: 5 }); g.run(7); check("the one who owns them sends", g.loose.owner && g.sent.length > 5, g.sent.length);
  const last = g.sent.at(-1), v = new DataView(last.buffer, last.byteOffset); check("its last word: the right part, lying still", last[0] === 0x1b && last[17] === 0xf8 && last[18] === 1 && v.getUint32(19, true) === mine.id && last[27] === 0x60, v.getUint32(19, true), last[27]); const n = g.sent.length; g.run(1); check("then it is silent", g.sent.length === n);
  writeFileSync(join(tmpdir(), "loose-item.hex"), Buffer.from(g.sent[0]).toString("hex") + " " + mine.id);
}
{ // characters' own loose bits stay; others push things
  const g = game(), model = g.add("Model", { Name: "bot" }); g.add("Humanoid", {}, model); const bit = g.add("Part", { CFrame: m.at([0, 9, 0]) }, model); g.run(3); check("a character's unjoined part stays", near(bit.p.CFrame[1], 9, 1e-6));
  const b = g.add("Part", { CFrame: m.at([6, 1, 30]) }), root = g.add("Part", { Name: "HumanoidRootPart", size: [2, 2, 1], CFrame: m.at([0, 3, 30]), CanCollide: false }, model), torso = g.add("Part", { Name: "Torso", size: [2, 4, 1], CFrame: m.at([0, 2, 30]) }, model); g.add("Weld", { Part0: root.id, Part1: torso.id, C0: m.at([0, -1, 0]) }, model); g.run(3); const rig = g.rigOf.get(root) ?? g.addRig(root);
  g.run(1, 60, (t) => { rig.frames.get(root).setPosition(t * 16, 3, 30); rig.pose(); }); check("somebody else walks into a box", g.frame(b)[0] > 14, g.frame(b)[0]);
}
{ // ropes that are Visible are drawn, as long as they are
  const total = (p) => { let sum = 0; for (let i = 1; i < p.length; i++) sum += m.length(m.sub(p[i], p[i - 1])); return sum; };
  check("a rope hangs as long as it is", near(total(L.ropes.hang([0, 10, 0], [6, 9, 2], 12)), 12, 0.05) && near(total(L.ropes.hang([0, 10, 0], [0, 10, 0], 8)), 8, 0.05) && L.ropes.hang([0, 0, 0], [9, 0, 0], 8).length === 2);
  const g = game(), a = g.add("Part", { CFrame: m.at([0, 20, 0]), Anchored: true }), b = g.add("Part", { CFrame: m.at([3, 20, 0]) }), p = g.add("Attachment", {}, a), q = g.add("Attachment", {}, b), rope = g.add("RopeConstraint", { Attachment0: p.id, Attachment1: q.id, Length: 7, Visible: true, Color: 21 }, a), shown = new Set();
  const ropes = new L.ropes.Ropes({ parts: { refresh: (x) => shown.add(x), move() {}, clear: (x) => shown.delete(x) }, rigOf: g.rigOf, loose: g.loose, camera: g.loose.camera, get: g.loose.get, brick: (n) => api.brick(n), place: (x) => g.frame(x), workspace: () => g.world.workspace });
  g.run(3, 60, () => ropes.step(clock)); const piece = [...shown][0], long = [...shown].reduce((sum, x) => sum + new THREE.Vector3().setFromMatrixColumn(g.rigOf.get(x).frames.get(x), 0).length(), 0); check("its pieces reach from end to end", shown.size > 0 && long > 6.5 && long < 8, shown.size, long, String(piece?.p.Color3uint8));
  g.world.put(rope, "Visible", false); g.run(0.5, 60, () => ropes.step(clock)); check("not Visible: not drawn", shown.size === 0);
}
{ // every kind of constraint and mover, as it is when new: all that's asked for is there, and nothing breaks
  const kinds = ["RopeConstraint", "RodConstraint", "SpringConstraint", "TorsionSpringConstraint", "BallSocketConstraint", "HingeConstraint", "PrismaticConstraint", "CylindricalConstraint", "UniversalConstraint", "PlaneConstraint", "AlignPosition", "AlignOrientation", "LinearVelocity", "AngularVelocity", "VectorForce", "Torque", "LineForce", "BodyVelocity", "BodyPosition", "BodyGyro", "BodyAngularVelocity", "BodyForce", "BodyThrust"], unknown = new Set(), broken = [];
  for (const kind of kinds) for (const extra of [{}, { LimitsEnabled: true, TwistLimitsEnabled: true, WinchEnabled: true, RigidityEnabled: true, ReactionForceEnabled: true, ReactionTorqueEnabled: true, ActuatorType: 1, AngularActuatorType: 1, Mode: 0, ForceLimitMode: 1, ForceLimitsEnabled: false, RelativeTo: 1 }, { ActuatorType: 2, AngularActuatorType: 2, ForceLimitMode: 2, VelocityConstraintMode: 1, RelativeTo: 2, PrimaryAxisOnly: true, InverseSquareLaw: true, ApplyAtCenterOfMass: true }]) {
    const g = game(), post = g.add("Part", { CFrame: m.at([0, 20, 0]), Anchored: true }), b = g.add("Part", { CFrame: m.at([3, 20, 0]) }), a0 = g.add("Attachment", {}, post), a1 = g.add("Attachment", {}, b), props = api.of(kind).props, own = Object.fromEntries(Object.entries(extra).filter(([n]) => [...props.values()].some((p) => p.key === n)));
    g.add(kind, kind.startsWith("Body") ? own : { Attachment0: a1.id, Attachment1: a0.id, ...own }, b);
    const get = g.loose.get; g.loose.get = (i, name) => { const v = get(i, name); if (v === undefined || v === null) unknown.add(`${kind}.${name}`); return v; };
    g.run(1.5); if (!g.frame(b).every(Number.isFinite) || g.loose.not.has(b)) broken.push(kind);
  }
  check("every kind of constraint: nothing unknown", !unknown.size, [...unknown].join(" ")); check("nothing breaks", !broken.length, broken.join(" "));
}
console.log(bad ? `${bad} failed` : "all good"); process.exit(bad ? 1 : 0);
