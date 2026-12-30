// The place's parts on the graphics card. Parts that share a shape and a
// look are drawn together (one draw call per shape, look and 256-stud square),
// which is what lets thousands of parts run on a phone.
import * as THREE from "three";
import { shape, trussShape, mesh, union, texture, madeTexture, remake, remade, urlOf, stats } from "./assets.js";
import { child, isPart, under } from "./world.js";
import { Skin, bending, hasBones } from "./skin.js";
import { cutOf, cutting } from "./cut.js";
import { dress, fineOf, holed, kindOf, moveOf, shadeOf } from "./look.js";
import { low } from "./quality.js";
import { compositeOf, loadImage, BODY_MESH } from "../../../website/public/portal/avatar-render.js";

const CHUNK = 256;
const M = new THREE.Matrix4(), M2 = new THREE.Matrix4(), V = new THREE.Vector3();

/** A CFrame (x, y, z, then the rotation's rows) as a matrix. */
export const matrixOf = (c, m = new THREE.Matrix4()) => m.set(c[3], c[4], c[5], c[0], c[6], c[7], c[8], c[1], c[9], c[10], c[11], c[2], 0, 0, 0, 1);

/** A MeshPart's own scale and place: its mesh's box, made the part's size. */
export function fitted(g, size) {
  const d = g.boundingBox.getSize(new THREE.Vector3()), c = g.boundingBox.getCenter(new THREE.Vector3());
  const k = [0, 1, 2].map((i) => size[i] / Math.max(1e-4, d.getComponent(i)));
  return new THREE.Matrix4().makeScale(...k).setPosition(-c.x * k[0], -c.y * k[1], -c.z * k[2]);
}

// ---- looks -----------------------------------------------------------------------
const NEON = 288, GLASS = 1568, FORCE = 1584, MIRRORS = new Set([undefined, 256, 272, GLASS]); // (what Reflectance works on: Plastic, SmoothPlastic, Glass)
const materials = new Map();
// A picture on one side of a mesh, union or wedge: only the triangles that face that way have it, and it lies flat over them all, seen from there. As in Roblox, whose tables
// say for each side which way the picture counts (from the left: z, x, x...; from the top: y, z, y...), and where its middle is that of the part.
const SIDES = [[2, -1, 1, -1], [0, -1, 2, -1], [0, 1, 1, -1], [2, 1, 1, -1], [0, -1, 2, 1], [0, -1, 1, -1]]; // (by NormalId: the axis to the right, its sign, the axis down, its sign)
/** Such a picture as aTile: how fast it runs along the mesh's own two axes, twice the side plus where it starts, and where it starts from below. */
function sided({ face, u, v, du, dv }, local) {
  const [a, right, b, down] = SIDES[face], e = local.elements, start = right * e[12 + a] / u + du;
  return [right * e[a * 5] / u, -down * e[b * 5] / v, face * 2 + start - Math.floor(start), 1 - dv - down * e[12 + b] / v];
}
const SIDE_OF = /* glsl */`{ highp vec3 f = cross(dFdx(vRaw), dFdy(vRaw)), a = abs(f); a.z *= 1.001;
  int side = a.x > a.y && a.x > a.z ? (f.x > 0.0 ? 0 : 3) : a.y > a.z ? (f.y > 0.0 ? 1 : 4) : (f.z > 0.0 ? 2 : 5); if (side != vSide) discard; }`;
/** Pictures over a colour: "under" shows the part's colour where the picture is see-through; tiles repeat by aTile. */
function pictured(m, { under: over, tiled, sided = false, cut, map, fine = null }) {
  const pure = Boolean(map?.over);
  return dress(m, null, { fine, key: `pictured${over ? 1 : 0}${sided ? 2 : tiled ? 1 : 0}${pure ? 1 : 0}${cut ? 1 : 0}`, more: (s) => {
    if (sided) {
      s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\n attribute vec4 aTile; varying highp vec3 vRaw; flat varying int vSide;")
        .replace("#include <uv_vertex>", "#include <uv_vertex>\n vRaw = position; vSide = int(aTile.z * 0.5); vMapUv = vec2(vSide == 0 || vSide == 3 ? position.z : position.x, vSide == 1 || vSide == 4 ? position.z : position.y) * aTile.xy + vec2(aTile.z - float(vSide) * 2.0, aTile.w);");
      s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\n varying highp vec3 vRaw; flat varying int vSide;");
    } else if (tiled) s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\n attribute vec4 aTile;").replace("#include <uv_vertex>", "#include <uv_vertex>\n vMapUv = uv * aTile.xy + aTile.zw;");
    // The part's colour is only for behind the picture, so it isn't multiplied in.
    s.fragmentShader = s.fragmentShader.replace("#include <map_fragment>", `${sided ? SIDE_OF : ""} vec4 pic = texture2D(map, vMapUv);${pure ? " pic.rgb /= max(pic.a, 0.004);" : ""}${over ? "" : " diffuseColor *= pic;"}`);
    // Its edges are as see-through as the picture says: that share of a pixel's samples is drawn (alphaToCoverage).
    if (cut) s.fragmentShader = s.fragmentShader.replace("#include <alphatest_fragment>", "if (diffuseColor.a < 0.1) discard;");
    if (over) s.fragmentShader = s.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>\n diffuseColor.rgb = mix(vColor.rgb, pic.rgb * diffuse, pic.a);");
  } });
}
function material(look, bent = false, cut = false) {
  const key = `${look.key}${bent ? "|bent" : ""}${cut ? "|cut" : ""}`;
  let m = materials.get(key);
  if (!m) { m = freshMaterial(look); if (bent) m = bending(m); if (cut) m = cutting(m, bent); materials.set(key, m); }
  return m;
}
function freshMaterial(look) {
  let m;
  const see = look.alpha < 1;
  const options = { transparent: see || Boolean(look.blend), opacity: look.alpha, depthWrite: !see && !look.blend, side: look.double ? THREE.DoubleSide : THREE.FrontSide, vertexColors: Boolean(look.painted) };
  if (look.map) {
    m = pictured(new THREE.MeshLambertMaterial({ ...options, map: look.map.t, alphaTest: look.cut ? 0.4 : look.blend || look.mix ? 0.02 : 0 }), look);
    if (look.cut && !see) holed(m);
    if (look.tint) m.color.setRGB(...look.tint);
    if (look.blend) { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -4; }
  } else if (look.glass) {
    m = dress(new THREE.MeshLambertMaterial({ ...options, transparent: true, depthWrite: look.alpha === 1 }), "parts", { as: "glass" });
    Object.assign(m, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
  } else if (look.stain) {
    m = dress(new THREE.MeshBasicMaterial({ ...options, transparent: true, depthWrite: false }), null, { as: "tint" });
    Object.assign(m, { blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor });
  } else if (look.force) m = dress(new THREE.MeshLambertMaterial({ ...options, transparent: true, depthWrite: false, side: THREE.DoubleSide }), "parts", { as: "force" });
  else m = look.neon ? dress(new THREE.MeshBasicMaterial(options)) : dress(new THREE.MeshLambertMaterial(options), "parts");
  return m;
}

/**
 * Where something is drawn: `frame` times `local`, into its own matrix and straight into the numbers for the graphics card. All of these are places
 * (their last row is 0 0 0 1), and the list is always the same kind: half the work of three.js's way, for the hundreds of parts that move every frame.
 */
function put(frame, local, own, list, o) {
  const a = frame.elements, b = local.elements, e = own.elements, a0 = a[0], a1 = a[1], a2 = a[2], a4 = a[4], a5 = a[5], a6 = a[6], a8 = a[8], a9 = a[9], a10 = a[10];
  for (let i = 0; i < 16; i += 4) {
    const x = b[i], y = b[i + 1], z = b[i + 2], w = i === 12 ? 1 : 0;
    list[o + i] = e[i] = a0 * x + a4 * y + a8 * z + (w && a[12]);
    list[o + i + 1] = e[i + 1] = a1 * x + a5 * y + a9 * z + (w && a[13]);
    list[o + i + 2] = e[i + 2] = a2 * x + a6 * y + a10 * z + (w && a[14]);
    list[o + i + 3] = e[i + 3] = w;
  }
}

// ---- parts drawn together ---------------------------------------------------------
const borrowed = new WeakMap(); // shape -> how many batches draw from it
const MOVING = /\|(rig|me|go)$/; // batches of what moves: characters, one's own, and parts on their way
class Batch {
  constructor(owner, geometry, mat, key, tiled, cut, bends, level) {
    this.level = level; // of detail (0: the finest)
    this.owner = owner; this.key = key; this.mat = mat; this.tiled = tiled; this.cut = cut; this.bends = bends;
    this.items = [];
    this.size = 0;
    this.reach = 0; // the biggest thing in it (a radius, studs): small things are left out sooner
    this.shape = geometry;
    this.grow(4);
  }
  /** The shape's own data, which every batch of it shares; each adds one entry per part. */
  borrow() {
    const { shape } = this, g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
    const { levels, list } = shape.userData; g.setIndex(list ?? shape.index);
    if (levels) g.setDrawRange(...levels[this.level]);
    g.boundingBox = shape.boundingBox; g.boundingSphere = shape.boundingSphere;
    borrowed.set(shape, (borrowed.get(shape) ?? 0) + 1);
    return g;
  }
  /** Gives it back. The shape's own data leaves the graphics card with its last batch only: others still draw from it. */
  giveBack(g) {
    const left = borrowed.get(this.shape) - 1;
    borrowed.set(this.shape, left);
    if (left) { for (const name in this.shape.attributes) g.deleteAttribute(name); g.setIndex(null); }
    g.dispose();
  }
  grow(size) {
    const old = this.mesh, before = this.geometry;
    this.geometry = this.borrow();
    const mesh = new THREE.InstancedMesh(this.geometry, this.mat, size);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(size * 3), 3);
    const extra = this.tiled ? new THREE.InstancedBufferAttribute(new Float32Array(size * 4), 4) : new THREE.InstancedBufferAttribute(new Float32Array(size * 3), 3), cuts = this.cut ? new THREE.InstancedBufferAttribute(new Float32Array(size * 4), 4) : null, bones = this.bends ? new THREE.InstancedBufferAttribute(new Float32Array(size), 1) : null;
    if (old) {
      mesh.instanceMatrix.array.set(old.instanceMatrix.array); mesh.instanceColor.array.set(old.instanceColor.array); extra.array.set(this.extra.array); cuts?.array.set(this.cuts.array); bones?.array.set(this.bones.array);
      this.owner.root.remove(old); old.dispose();
      this.giveBack(before);
    }
    this.geometry.setAttribute(this.tiled ? "aTile" : "aKind", extra);
    if (cuts) this.geometry.setAttribute("aCut", cuts);
    if (bones) this.geometry.setAttribute("aBones", bones);
    this.extra = extra; this.cuts = cuts; this.bones = bones; this.mesh = mesh; this.size = size;
    mesh.count = this.items.length;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = !this.mat.transparent ? 0 : this.key.includes("|stain|") ? 0.5 : 1; // (what glass does to the picture behind it comes before anything else that is see-through)
    if (this.key.includes("|s|")) { mesh.layers.enable(1); if (MOVING.test(this.key)) this.owner.movers.add(this); else mesh.layers.enable(2); mesh.userData.shade = shadeOf(this.mat.alphaTest > 0 ? this.mat.map : null, this.mat.side, this.cut, this.bends); }
    // (characters are always near and always moving: not worth the check, but for meshes with bones, which are dense)
    if (!this.bends && (this.key.endsWith("|rig") || this.key.endsWith("|me"))) mesh.frustumCulled = false;
    mesh.visible = old ? old.visible : true;
    this.owner.root.add(mesh);
    this.bounds = true;
  }
  add(item) {
    if (this.items.length === this.size) this.grow(this.size * 2);
    item.at = this.items.length;
    this.items.push(item);
    this.mesh.count = this.items.length;
    this.write(item);
  }
  write(item) {
    const m = this.mesh;
    this.reach = Math.max(this.reach, this.geometry.boundingSphere.radius * item.matrix.getMaxScaleOnAxis());
    m.setMatrixAt(item.at, item.matrix);
    m.instanceColor.setXYZ(item.at, item.color[0], item.color[1], item.color[2]);
    if (this.tiled) this.extra.setXYZW(item.at, ...item.tile); else this.extra.setXYZ(item.at, item.kind, item.move[0], item.move[1]);
    if (this.cut) this.recut(item);
    if (this.bends) { this.bones.setX(item.at, item.skin.base); this.bones.needsUpdate = true; }
    m.instanceMatrix.needsUpdate = m.instanceColor.needsUpdate = this.extra.needsUpdate = true;
    this.bounds = true;
    this.owner.dirty.add(this);
  }
  recut(item) { this.cuts.setXYZW(item.at, ...item.cut); this.cuts.needsUpdate = true; }
  move(item, frame) { const list = this.mesh.instanceMatrix; put(frame, item.local, item.matrix, list.array, item.at * 16); list.needsUpdate = true; this.bounds = true; this.owner.dirty.add(this); }
  remove(item) {
    const last = this.items.pop();
    if (last !== item) { last.at = item.at; this.items[item.at] = last; this.write(last); }
    this.mesh.count = this.items.length;
    if (!this.items.length) { this.owner.root.remove(this.mesh); this.mesh.dispose(); this.giveBack(this.geometry); this.owner.batches.delete(this.key); this.owner.movers.delete(this); }
  }
}

// Faces by Enum.NormalId: outwards, right and up as seen from outside, and which sizes they span.
const FACES = [
  { n: [1, 0, 0], r: [0, 0, -1], u: [0, 1, 0], w: 2, h: 1, d: 0 }, { n: [0, 1, 0], r: [-1, 0, 0], u: [0, 0, 1], w: 0, h: 2, d: 1 }, { n: [0, 0, 1], r: [1, 0, 0], u: [0, 1, 0], w: 0, h: 1, d: 2 },
  { n: [-1, 0, 0], r: [0, 0, 1], u: [0, 1, 0], w: 2, h: 1, d: 0 }, { n: [0, -1, 0], r: [-1, 0, 0], u: [0, 0, -1], w: 0, h: 2, d: 1 }, { n: [0, 0, -1], r: [-1, 0, 0], u: [0, 1, 0], w: 0, h: 1, d: 2 }
];
/** Whether a part belongs to a character (their pictures stay sharp on phones too). */
const humanoidOf = (part) => { for (let e = part.parent; e?.className === "Model" || e?.className === "Accessory"; e = e.parent) if (child(e, "Humanoid")) return true; return false; };
const BODY_PARTS = ["", "Torso", "Left Arm", "Right Arm", "Left Leg", "Right Leg"]; // Enum.BodyPart + 1
const rgb = (c) => [c[0], c[1], c[2]]; // (as written: the shader squares it, light.js)
const rgb255 = (c) => rgb([c[0] / 255, c[1] / 255, c[2] / 255]);
const hex = (c) => c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");

const E = new THREE.Vector3();
const NOTHING = { key: "none", t: new THREE.DataTexture(new Uint8Array(4), 1, 1) }; NOTHING.t.needsUpdate = true; // a picture that is all see-through
/** The ball around something as it is drawn now: its middle into `at`, how big it is back. */
function ballOf({ shape: { g }, skin, matrix }, at) {
  if (skin) { at.copy(skin.at).applyMatrix4(matrix); return skin.r; }
  const ball = g.boundingSphere; if (!ball) { at.setFromMatrixPosition(matrix); return matrix.getMaxScaleOnAxis(); }
  at.copy(ball.center).applyMatrix4(matrix); return ball.radius * matrix.getMaxScaleOnAxis();
}
const BALL = new THREE.Sphere();
export class Parts {
  constructor(world) {
    this.world = world;
    this.root = new THREE.Group(); this.root.matrixAutoUpdate = false; // (stands still, as every batch in it)
    this.batches = new Map();
    this.dirty = new Set();
    this.drawn = new Map(); // part -> its items
    this.skins = new Set(); // meshes with bones
    this.movers = new Set(); // batches of what moves and casts shadows
    this.going = new Map(); // parts no rig has that are on their way (moved by a script), and when they last moved: apart from what stands still, whose shadows are kept
    this.now = 0; this.spots = new Float32Array(256); this.of = []; this.count = 0; // (see gather)
    this.rigOf = () => null; // character.js: the moving group a part belongs to
    this.onPart = null; // (part, drawn?) for collisions
    this.eye = new THREE.Vector3();
    this.changed = 0; // goes up with every thing that comes or goes (room.js)
  }

  /** Look at a part again: what it is made of, where it is. */
  refresh(part) {
    this.clear(part);
    const workspace = this.world.workspace;
    if (part.gone || !part.p.CFrame || !part.p.size || !under(part, workspace)) { this.onPart?.(part, false); return; }
    this.onPart?.(part, true);
    const items = [];
    this.describe(part, (d) => items.push(d));
    if (!items.length) return;
    this.drawn.set(part, items);
    for (const item of items) this.show(part, item);
  }
  /** Low Graphics went on or off: what has bumps and shine of its own (fine) is looked at again. Nothing else about it changed. */
  refit() {
    const told = this.onPart; this.onPart = null;
    try { for (const part of [...this.drawn.keys()]) if (!part.gone && child(part, "SurfaceAppearance")) this.refresh(part); } finally { this.onPart = told; }
  }
  clear(part) {
    const items = this.drawn.get(part);
    if (!items) return;
    this.drawn.delete(part);
    for (const item of items) { item.off = true; if (item.skin) { this.skins.delete(item.skin); item.skin.end(); item.skin = null; } if (item.batch) { item.batch.remove(item); if (!this.rigOf(part)) { this.note(part); if (!this.going.has(part)) this.stir(item); } } item.batch = null; }
  }

  /** Puts one item on screen once its geometry and picture have arrived. */
  show(part, item) {
    if (item.off) return;
    const waiting = [item.shape, item.look.map].filter((e) => e && !(e.g || e.t) && !e.failed);
    if (waiting.length) { Promise.all(waiting.map((e) => e.wait)).then(() => this.show(part, item)); return; }
    if (item.shape.failed || !item.shape.g) return;
    if (item.look.map?.failed) { if (item.look.blend) return; item.lacks = item.look.map; item.look = { key: `plain|${item.look.alpha}`, alpha: item.look.alpha }; item.kind = 0; }
    if (item.fit) { item.local.copy(fitted(item.shape.g, part.p.size)); item.fit = false; }
    if (item.side) item.tile = sided(item.side, item.local);
    if (item.bent && item.shape.g.userData.bones && !item.skin) { item.skin = new Skin(part, item.shape.g, item.local); item.skin.item = item; this.skins.add(item.skin); }
    item.matrix.multiplyMatrices(this.frame(part), item.local);
    item.cut = cutOf(part, item.local);
    this.place(part, item);
    if (!this.rigOf(part) && part.p.CastShadow !== false) { this.note(part); if (item.casts && !this.going.has(part)) this.stir(item); }
  }
  /** Into the batch it belongs to now. */
  place(part, item) {
    const rig = this.rigOf(part), c = part.p.CFrame;
    const place = rig ? (rig.mine ? "me" : "rig") : this.going.has(part) ? "go" : `${Math.floor(c[0] / CHUNK)},${Math.floor(c[1] / CHUNK)},${Math.floor(c[2] / CHUNK)}`;
    // (as in a picture of the full client: whole up to a Transparency of 0.7, none from 0.8; neon, glass and force fields too)
    const cast = item.casts = part.p.CastShadow !== false && item.look.alpha > 0.25 && !item.look.blend && !item.look.stain;
    const { levels } = item.shape.g.userData, level = item.level = levels && (rig || item.skin || this.going.has(part)) ? this.levelOf(item) : 0; item.part = part;
    const key = `${item.shape.key}|${item.look.key}|${cast ? "s|" : ""}${item.cut ? "cut|" : ""}${!item.skin ? "" : (levels ? levels[level][1] : item.shape.g.index.count) > 24000 ? `b${part.id}|` : "bent|"}${level ? `l${level}|` : ""}${place}`; // (a dense mesh with bones by itself: left out as soon as it is out of sight)
    let batch = this.batches.get(key);
    if (!batch) this.batches.set(key, (batch = new Batch(this, item.shape.g, material(item.look, Boolean(item.skin), Boolean(item.cut)), key, item.look.tiled, Boolean(item.cut), Boolean(item.skin), level)));
    if (rig?.mine) batch.mesh.visible = !this.hideMe;
    item.batch = batch;
    batch.add(item);
  }
  /** Something came, went or moved, for the light in rooms (room.js); less than a cubic stud takes no light there that anybody could see. */
  note(part) { const s = part.p.size; if (!s || s[0] * s[1] * s[2] >= 1) this.changed++; }
  /** Which of its mesh's levels of detail something needs: enough triangles for how big it is on the screen, so that nobody can tell. */
  levelOf(item) {
    if (!this.scale) return 0;
    const { levels } = item.shape.g.userData, r = ballOf(item, E), big = (2 * r * this.scale) / Math.max(0.5, E.distanceTo(this.eye) - r); // (pixels)
    const last = Math.min(levels.length - 1, item.skin ? 1 : 9), need = big * (item.skin ? 72 : 45); let l = Math.min(last, item.level ?? 0); // (what bones stretch falls apart in the coarsest ones)
    while (l > 0 && levels[l][1] < need) l--;
    while (l < last && levels[l + 1][1] > need * 1.35) l++;
    return l;
  }
  /** Things that move come closer or go away. */
  relevel() {
    const other = [], look = (item) => { if (item.batch && item.shape.g.userData.levels && this.levelOf(item) !== item.level) other.push(item); };
    for (const b of this.batches.values()) if (b.shape.userData.levels && (b.bends || MOVING.test(b.key))) b.items.forEach(look);
    for (const item of other) { item.batch.remove(item); this.place(item.part, item); }
  }
  /** A part no rig has starts to move, or has come to rest: over to the others that do. */
  shift(part, on) {
    const items = this.drawn.get(part) ?? [];
    if (on) this.going.set(part, this.now); else this.going.delete(part);
    if (part.p.CastShadow !== false) this.note(part);
    for (const item of items) if (item.batch) { if (item.casts) this.stir(item, on); item.batch.remove(item); this.place(part, item); }
  }
  /** A mesh or picture came after all: the parts that wanted it. */
  wanting(e) { const out = []; for (const [part, items] of this.drawn) if (items.some((i) => i.shape === e || i.look.map === e || i.look.fine === e || i.lacks === e)) out.push(part); return out; }
  frame(part) { return this.rigOf(part)?.frames.get(part) ?? matrixOf(part.p.CFrame, M2); }
  /** The part moved, and nothing else about it changed. */
  move(part) {
    const items = this.drawn.get(part);
    if (!items) return;
    const frame = this.frame(part);
    if (!this.rigOf(part)) { if (this.going.has(part)) this.going.set(part, this.now); else this.shift(part, true); }
    for (const item of items) if (item.batch) item.batch.move(item, frame);
  }
  /** The part's cut changed (cut.js). */
  recut(part) {
    const items = this.drawn.get(part);
    if (!items) return;
    const still = !this.rigOf(part) && !this.going.has(part);
    for (const item of items) {
      if (!item.batch) continue; // (not here yet: it looks at the cut when it is)
      const cut = cutOf(part, item.local);
      if (!cut !== !item.cut) { this.refresh(part); return; }
      if (cut) { item.cut = cut; item.batch.recut(item); if (still) this.stir(item); }
    }
  }
  /** The shadows here have to be drawn again. soon: without waiting for their turn (what threw them is leaving). */
  stir(item, soon = false) { const r = ballOf(item, E); this.onStir?.(E, r, soon); }
  setHidden(hide) { if (this.hideMe === hide) return; this.hideMe = hide; for (const [key, b] of this.batches) if (key.endsWith("|me")) b.mesh.visible = !hide; }

  /** What a part looks like: calls out({ shape, look, color, kind, local, ... }) for each thing to draw. */
  describe(part, out) {
    const p = part.p, size = p.size, model = part.parent;
    const alpha = Math.round((1 - (p.Transparency ?? 0)) * 20) / 20;
    const rank = Math.hypot(p.CFrame[0] - this.eye.x, p.CFrame[1] - this.eye.y, p.CFrame[2] - this.eye.z) - Math.max(...size);
    const move = moveOf(part), item = (e, look, color, local, more = {}) => {
      if (look.glass) out({ shape: e, look: { key: `plain|stain|${alpha}|${look.painted ? 1 : 0}`, alpha, stain: true, painted: look.painted }, color, kind: 0, move, local: local.clone(), matrix: new THREE.Matrix4(), at: -1, batch: null, ...more });
      out({ shape: e, look, color, kind: 0, move, local, matrix: new THREE.Matrix4(), at: -1, batch: null, ...more });
    };
    const color = rgb255(p.Color3uint8 ?? [163, 162, 165]);
    const neon = p.Material === NEON, glass = p.Material === GLASS, force = p.Material === FORCE, kind = (MIRRORS.has(p.Material) && p.Reflectance > 0 && -Math.min(1, p.Reflectance)) || kindOf(p.Material, p.MaterialVariantSerialized);
    const plain = (more = {}) => ({ key: `plain|${alpha}|${neon ? 1 : glass ? "glass" : force ? "force" : 0}|${more.painted ? 1 : 0}`, alpha, neon, glass, force, ...more });
    const withPicture = (url, mode) => { const map = texture(url, rank, humanoidOf(part) ? 640 : 0, true); return { key: `${mode}|${map.key}|${alpha}`, map, alpha, cut: mode === "cut", mix: mode === "mix", under: mode === "under", double: true }; };
    const sizeMatrix = (s = size, o = [0, 0, 0]) => new THREE.Matrix4().makeScale(s[0], s[1], s[2]).setPosition(o[0], o[1], o[2]);

    if (alpha > 0.01) {
      let special = null, clothed = false;
      if (part.children) for (const c of part.children) if (["SpecialMesh", "BlockMesh", "CylinderMesh"].includes(c.className)) special = c;
      const humanoid = model && child(model, "Humanoid");
      if (humanoid && !special && (humanoid.p.RigType ?? 0) === 0 && BODY_MESH[p.Name]) clothed = this.body(part, model, alpha, item);
      if (clothed) { /* drawn */ }
      else if (special) this.special(part, special, { alpha, color, kind, plain, withPicture, item, rank });
      else if (part.className === "MeshPart") {
        const url = urlOf(p.MeshContent);
        const surface = child(part, "SurfaceAppearance");
        const map = force ? null : urlOf(surface?.p.ColorMapContent) ?? urlOf(p.TextureContent ?? p.TextureID);
        // A picture's see-through spots show the part's colour, and are only see-through on a part that is itself (however slightly) transparent.
        const own = surface && !map && (surface.p.NormalMapContent || surface.p.RoughnessMapContent || surface.p.MetalnessMapContent); // (bumps on its plain colour)
        const look = own ? { key: `under|none|${alpha}`, map: NOTHING, alpha, under: true } : map ? withPicture(map, surface ? ((surface.p.AlphaMode ?? 0) === 0 ? "under" : "cut") : alpha < 1 ? "mix" : "under") : plain();
        if (surface && !look.neon) this.fine(surface, look); // (bumps and shine: not with Low Graphics, but its Color is)
        if (Boolean(look.double) !== Boolean(p.DoubleSided)) { look.double = Boolean(p.DoubleSided); look.key += look.double ? "|2" : "|1"; }
        if (url) item(mesh(url, rank), look, map && !look.under ? [1, 1, 1] : color, new THREE.Matrix4(), { fit: true, kind: map ? 0 : kind, bent: hasBones(part) });
        else item(shape("box"), plain(), color, sizeMatrix(), { kind });
      } else if (p.MeshData?.length > 60) {
        const e = union(p.MeshData), first = p.InitialSize ?? size, painted = !p.UsePartColor;
        if (e.g) item(e, plain({ painted }), painted ? [1, 1, 1] : color, sizeMatrix(size.map((v, i) => v / Math.max(1e-4, first[i]))), { kind });
      } else if (part.className.endsWith("Operation")) { /* its shape can't be had: Roblox draws nothing for it either */
      } else if (part.className === "TrussPart") {
        item(trussShape(size, p.style), plain(), color, new THREE.Matrix4(), { kind });
      } else {
        const kindOf = part.className === "WedgePart" ? "wedge" : part.className === "CornerWedgePart" ? "corner" : p.shape === 0 && part.className === "Part" ? "ball" : p.shape === 2 ? "cylinder" : p.shape === 3 ? "wedge" : p.shape === 4 ? "corner" : "box";
        const s = kindOf === "ball" ? Array(3).fill(Math.min(...size)) : kindOf === "cylinder" ? [size[0], Math.min(size[1], size[2]), Math.min(size[1], size[2])] : size;
        item(shape(kindOf), plain(), color, sizeMatrix(s), { kind });
      }
    }
    // Pictures on its faces (a head has its face on its own shape).
    const boxy = part.className === "Part" ? (p.shape ?? 1) === 1 : ["Seat", "SpawnLocation", "TrussPart", "VehicleSeat"].includes(part.className);
    if (part.children) for (const d of part.children) {
      if (d.className !== "Decal" && d.className !== "Texture") continue;
      const url = urlOf(d.p.TextureContent), see = Math.round((1 - (d.p.Transparency ?? 0)) * 20) / 20;
      if (!url || see < 0.02) continue;
      const tint = rgb(d.p.Color3 ?? [1, 1, 1]), map = texture(url, rank + 20, 0, true);
      const sm = child(part, "SpecialMesh");
      if (p.Name === "Head" && sm && sm.p.MeshType === 0) {
        if (d.p.Face === 5) item(shape("face"), { key: `face|${url}|${see}`, map, alpha: see, blend: true }, tint, this.headMatrix(part, sm));
        continue;
      }
      // On a mesh (a head's own shape, a MeshPart) it goes where the mesh's own picture would, whichever Face it names.
      const own = part.className === "MeshPart" ? !sm && urlOf(p.MeshContent) : sm?.p.MeshType === 5 && urlOf(sm.p.MeshContent);
      if (own && d.className === "Decal") {
        const local = new THREE.Matrix4();
        if (sm) local.makeScale(...(sm.p.Scale ?? [1, 1, 1])).setPosition(...(sm.p.Offset ?? [0, 0, 0]));
        item(mesh(own, rank), { key: `face|${url}|${see}`, map, alpha: see, blend: true }, tint, local, sm ? {} : { fit: true, bent: hasBones(part) });
        continue;
      }
      const p0 = p.InitialSize ?? size, texel = d.className === "Texture", form = sm ? null : part.className === "MeshPart" ? texel && own && mesh(own, rank) : p.MeshData?.length > 60 ? union(p.MeshData) : part.className === "WedgePart" ? shape("wedge") : null;
      if (form) {
        const face = d.p.Face ?? 5, u = texel ? d.p.StudsPerTileU || 2 : size[SIDES[face][0]], v = texel ? d.p.StudsPerTileV || 2 : size[SIDES[face][2]];
        const side = { face, u, v, du: texel ? (d.p.OffsetStudsU ?? 0) / u : 0.5, dv: texel ? (d.p.OffsetStudsV ?? 0) / v : 0.5 };
        item(form, { key: `face|${url}|${see}|s`, map, alpha: see, blend: true, tiled: true, sided: true }, tint, sizeMatrix(part.className === "WedgePart" ? size : size.map((v, i) => v / Math.max(1e-4, p0[i]))), { side, fit: part.className === "MeshPart", bent: part.className === "MeshPart" && hasBones(part) });
        continue;
      }
      if (!boxy || sm || child(part, "CylinderMesh")) continue;
      const bm = child(part, "BlockMesh"), s = bm ? size.map((v, i) => v * (bm.p.Scale?.[i] ?? 1)) : size;
      const f = FACES[d.p.Face ?? 5], w = s[f.w], hh = s[f.h];
      const local = new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.r).multiplyScalar(w), new THREE.Vector3(...f.u).multiplyScalar(hh), new THREE.Vector3(...f.n));
      const off = s[f.d] / 2 + 0.005;
      local.setPosition(f.n[0] * off + (bm?.p.Offset?.[0] ?? 0), f.n[1] * off + (bm?.p.Offset?.[1] ?? 0), f.n[2] * off + (bm?.p.Offset?.[2] ?? 0));
      let tile = [1, 1, 0, 0];
      if (d.className === "Texture") { const tu = d.p.StudsPerTileU || 2, tv = d.p.StudsPerTileV || 2; tile = [w / tu, hh / tv, (d.p.OffsetStudsU ?? 0) / tu, 1 - hh / tv - (d.p.OffsetStudsV ?? 0) / tv]; }
      item(shape("quad"), { key: `face|${url}|${see}|t`, map, alpha: see, blend: true, tiled: true }, tint, local, { tile });
    }
  }
  /** What a SurfaceAppearance has besides its picture: bumps, roughness, metal and a tint. */
  fine(surface, look) {
    const p = surface.p, c = p.Color;
    if (!low) look.fine = fineOf({ normal: urlOf(p.NormalMapContent), rough: urlOf(p.RoughnessMapContent), metal: urlOf(p.MetalnessMapContent) });
    if (look.fine) look.key += `|${look.fine.key}|${remade(look.fine.key)}`;
    if (c && c.some((v) => v < 0.999)) { look.tint = c; look.key += `|${hex(c)}`; }
  }
  headMatrix(part, sm) {
    // Roblox's head mesh is made for a 1-stud part with Scale 1.25. It stays round: as wide as the narrower side (a 2x1x1 head, a tall thin post).
    const [x, y, z] = part.p.size, round = Math.min(x, z), by = [round, y, round];
    const k = (sm.p.Scale ?? [1.25, 1.25, 1.25]).map((v, i) => (v / 1.25) * by[i]), o = sm.p.Offset ?? [0, 0, 0];
    return new THREE.Matrix4().makeScale(...k).setPosition(...o);
  }
  special(part, sm, { alpha, color, kind, plain, withPicture, item, rank }) {
    const s = sm.p.Scale ?? [1, 1, 1], o = sm.p.Offset ?? [0, 0, 0], size = part.p.size;
    const type = sm.className === "SpecialMesh" ? sm.p.MeshType ?? 0 : sm.className === "CylinderMesh" ? 4 : 6;
    const url = urlOf(sm.p.MeshContent), picture = type === 5 ? urlOf(sm.p.TextureContent) : null;
    if (type === 5) {
      if (!url) return;
      const v = sm.p.VertexColor ?? [1, 1, 1];
      // A head's picture is painted on its skin (a dynamic head's is only its eyes and mouth); anything else's cuts its shape out.
      const skin = picture && part.p.Name === "Head" && humanoidOf(part);
      const look = picture ? withPicture(picture, skin ? "under" : "cut") : plain();
      if (skin && v.some((c) => c !== 1)) { look.tint = v; look.key += `|${hex(v)}`; }
      // Only a face's front shows, as in Roblox: glass domes are made inside out, to see the head through their near side.
      // (A mirrored scale turns the faces around: both sides, then.)
      if (picture && s[0] * s[1] * s[2] > 0) { look.double = false; look.key += "|1"; }
      item(mesh(url, rank), look, picture && !skin ? rgb(v) : color, new THREE.Matrix4().makeScale(...s).setPosition(...o), { kind: picture ? 0 : kind });
      return;
    }
    if (type === 0) { item(mesh("/portal/head.mesh", -50), plain(), color, this.headMatrix(part, sm), { kind }); return; }
    const name = type === 2 ? "wedge" : type === 3 ? "ball" : type === 4 ? "cylinder" : type === 11 ? "corner" : "box";
    const k = size.map((v, i) => v * s[i]);
    if (type === 4 && sm.className === "SpecialMesh") k[1] = k[2] = Math.min(k[1], k[2]); // (a cylinder stays round)
    const local = new THREE.Matrix4();
    // A CylinderMesh stands up (along Y); a SpecialMesh cylinder lies along X.
    if (sm.className === "CylinderMesh") local.makeRotationZ(Math.PI / 2).premultiply(M.makeScale(...k)); else local.makeScale(...k);
    item(shape(name), plain(), color, local.setPosition(...o), { kind });
  }

  /** An R6 body part with the character's clothes on it. */
  body(part, model, alpha, item) {
    const name = part.p.Name, own = {};
    let shirt = null, pants = null, tshirt = null, colors = null;
    for (const c of model.children) {
      if (c.className === "Shirt") shirt = urlOf(c.p.ShirtTemplateContent);
      else if (c.className === "Pants") pants = urlOf(c.p.PantsTemplateContent);
      else if (c.className === "ShirtGraphic") tshirt = urlOf(c.p.GraphicContent);
      else if (c.className === "BodyColors") colors = c.p;
      else if (c.className === "CharacterMesh" && BODY_PARTS[c.p.BodyPart ?? 0] === name) { own.mesh = urlOf(c.p.MeshContent); own.base = urlOf(c.p.BaseTextureContent); own.overlay = urlOf(c.p.OverlayTextureContent); }
    }
    const tones = {};
    for (const n of Object.keys(BODY_MESH)) {
      const limb = child(model, "Part", n);
      tones[n] = colors?.[`${n.replace(" ", "")}Color3`] ? hex(colors[`${n.replace(" ", "")}Color3`]) : hex((limb?.p.Color3uint8 ?? [163, 162, 165]).map((v) => v / 255));
    }
    const key = JSON.stringify([tones, shirt, pants, tshirt, own.base ?? null, own.overlay ?? null]);
    const map = madeTexture(key, async () => {
      const urls = [shirt, pants, tshirt, own.base, own.overlay], pictures = await Promise.all(urls.map((u) => loadImage(u))), [a, b, c, base, overlay] = pictures, whole = urls.every((u, i) => !u || pictures[i]);
      if (!whole) remake(key);
      const made = await compositeOf(tones, { shirt: a, pants: b, tshirt: c, base, overlay }, whole ? [key] : [key, performance.now()]);
      if (whole && !made) remake(key);
      return made;
    });
    const std = name === "Torso" ? [2, 2, 1] : [1, 2, 1], s = part.p.size;
    item(mesh(own.mesh ?? `/portal/r6/${BODY_MESH[name]}.mesh`, -50), { key: `body|${key}|${remade(key)}|${alpha}`, map, alpha }, [1, 1, 1], new THREE.Matrix4().makeScale(s[0] / std[0], s[1] / std[1], s[2] / std[2]));
    return true;
  }

  /** Before drawing: the boxes used to leave out what is off screen. */
  settle() {
    this.now = performance.now();
    for (const s of this.skins) if (s.update()) {
      const { batch } = s.item; if (!batch) continue;
      batch.bounds = true; this.dirty.add(batch);
      if (!this.rigOf(s.part)) { if (this.going.has(s.part)) this.going.set(s.part, this.now); else { if (s.item.casts) this.onStir?.(E.copy(s.left).applyMatrix4(s.item.matrix), s.leftR, true); this.shift(s.part, true); } }
    }
    if (this.going.size && this.now - (this.rested ?? 0) > 500) { this.rested = this.now; for (const [part, at] of this.going) if (!this.drawn.has(part) || this.rigOf(part)) this.going.delete(part); else if (this.now - at > 2000) this.shift(part, false); }
    for (const b of this.dirty) if (b.bounds && b.mesh.frustumCulled && b.items.length) {
      b.bounds = false;
      if (b.bends) { const all = (b.mesh.boundingSphere ??= new THREE.Sphere()); all.makeEmpty(); for (const item of b.items) { BALL.radius = ballOf(item, BALL.center); all.union(BALL); } } else b.mesh.computeBoundingSphere();
    }
    this.dirty.clear();
  }
  /** Where all that moves and casts is now, for the shadows (light.js): a ball around each thing (spots: x, y, z, how big) and the mesh it is drawn with (of). */
  gather() {
    let n = 0;
    for (const b of this.movers) {
      if (!b.mesh.visible) continue;
      for (const item of b.items) {
        if ((n + 1) * 4 > this.spots.length) { const old = this.spots; this.spots = new Float32Array(old.length * 2); this.spots.set(old); }
        const s = this.spots, o = n * 4; s[o + 3] = ballOf(item, V); s[o] = V.x; s[o + 1] = V.y; s[o + 2] = V.z;
        this.of[n++] = b.mesh;
      }
    }
    this.count = n; this.of.length = n;
  }
  /** Hide what is beyond `far`, and small things once they are only a few pixels (`detail` studs per stud of radius). */
  cull(eye, far, detail) {
    for (const b of this.batches.values()) {
      const s = b.mesh.boundingSphere;
      if (b.mesh.frustumCulled && s) b.mesh.visible = V.copy(s.center).sub(eye).length() - s.radius < Math.min(far, 40 + b.reach * detail);
    }
  }
  get info() { return { batches: this.batches.size, parts: this.drawn.size, ...stats }; }
}
/** The part an instance belongs to, when a change to it changes how that part looks. */
export function partsTouched(i, out) {
  if (isPart(i)) { out.add(i); return; }
  if (i.parent && isPart(i.parent)) { out.add(i.parent); return; }
  // Clothes, body colours, body meshes and the Humanoid itself: the body parts of their character.
  if (["Shirt", "Pants", "ShirtGraphic", "BodyColors", "CharacterMesh", "Humanoid"].includes(i.className) && i.parent?.children) for (const c of i.parent.children) if (isPart(c)) out.add(c);
}
