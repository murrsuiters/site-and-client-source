// Meshes bent by bones: a MeshPart whose mesh names bones, with Bone objects of
// those names under it; scripts move the Bones (Transform). The matrices of all
// bones lie in one picture that every such mesh reads, each its own piece of it
// (aBones), so parts with the same mesh and look are drawn together.
import * as THREE from "three";
import { descendants } from "./world.js";

const ONE = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const set = (m, c) => m.set(c[3], c[4], c[5], c[0], c[6], c[7], c[8], c[1], c[9], c[10], c[11], c[2], 0, 0, 0, 1);
const A = new THREE.Matrix4(), B = new THREE.Matrix4();

/** Where a Bone (or Attachment) is, as its part sees it. */
export function placeIn(bone, out = new THREE.Matrix4()) {
  out.identity();
  for (let e = bone; e && (e.className === "Bone" || e.className === "Attachment"); e = e.parent) { set(B, e.p.CFrame ?? ONE); if (e.p.Transform) B.multiply(set(A, e.p.Transform)); out.premultiply(B); }
  return out;
}
export const hasBones = (part) => { if (part.children) for (const c of part.children) if (c.className === "Bone") return true; return false; };

const ROW = 64; // bones a row, four pixels each
/** The picture: bones ask for room in it and give it back. */
const pool = { data: null, rows: 0, used: 0, free: new Map(), fresh: true };
export const BONES = { value: null }; // (one uniform for everything that bends)
function widen() {
  const old = pool.data; pool.rows = Math.max(8, pool.rows * 2); pool.data = new Float32Array(pool.rows * ROW * 16); if (old) pool.data.set(old);
  BONES.value?.dispose(); const t = (BONES.value = new THREE.DataTexture(pool.data, ROW * 4, pool.rows, THREE.RGBAFormat, THREE.FloatType));
  pool.fresh = true; t.onUpdate = () => { pool.fresh = false; }; t.needsUpdate = true;
}
function take(n) {
  const kept = pool.free.get(n); if (kept?.length) return kept.pop();
  const at = pool.used; pool.used += n; while (pool.used > pool.rows * ROW) widen();
  return at;
}
const give = (at, n) => { if (!pool.free.has(n)) pool.free.set(n, []); pool.free.get(n).push(at); };
/** Only what changed goes to the graphics card, row by row (but all of a new picture). */
function told(at, n) {
  const t = BONES.value; t.needsUpdate = true; if (t.updateRanges.length > 500) { t.clearUpdateRanges(); pool.fresh = true; } if (pool.fresh) return; // (nothing in sight reads it: all of it, once something does)
  for (let k = at; k < at + n;) { const end = Math.min(at + n, (Math.floor(k / ROW) + 1) * ROW); t.addUpdateRange(k * 16, (end - k) * 16); k = end; }
}

export const BENT = /* glsl */`uniform highp sampler2D bones; attribute vec4 pullBy, pull;
mat4 boneOf(float base, float i) { int n = int(base + i + 0.5), x = (n % ${ROW}) * 4, y = n / ${ROW}; return mat4(texelFetch(bones, ivec2(x, y), 0), texelFetch(bones, ivec2(x + 1, y), 0), texelFetch(bones, ivec2(x + 2, y), 0), texelFetch(bones, ivec2(x + 3, y), 0)); }
mat4 bent(float base) {
  float all = pull.x + pull.y + pull.z + pull.w;
  if (all < 0.01) return mat4(1.0);
  mat4 m = boneOf(base, pullBy.x) * pull.x;
  if (pull.y > 0.0) m += boneOf(base, pullBy.y) * pull.y;
  if (pull.z > 0.0) m += boneOf(base, pullBy.z) * pull.z;
  if (pull.w > 0.0) m += boneOf(base, pullBy.w) * pull.w;
  return m / all;
}`;
/** Makes a material bend its instances with their bones (aBones, scene.js). */
export function bending(m) {
  const before = m.onBeforeCompile, key = m.customProgramCacheKey;
  m.onBeforeCompile = (s, r) => {
    before.call(m, s, r);
    s.uniforms.bones = BONES;
    s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\n${BENT}\nattribute float aBones;`).replace("void main() {", "void main() {\nmat4 bend = bent(aBones);") // (once a point: a jiggle's mesh has 14,000)
      .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nobjectNormal = mat3(bend) * objectNormal;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed = (bend * vec4(transformed, 1.0)).xyz;");
  };
  m.customProgramCacheKey = () => `${key.call(m)}|bent`;
  return m;
}

/** Whether two CFrames differ so that anybody could see it (a script may set a bone several times a frame, and end where it was). */
const other = (a, b) => { if (a === b) return false; if (!a || !b) return true; for (let i = 0; i < 12; i++) if (Math.abs(a[i] - b[i]) > 1e-5) return true; return false; };
/** For each bone of a mesh (and last: for the points no bone pulls) the ball around the points it pulls: [x, y, z, half its box], or null. */
function reachOf(g) {
  const { position: p, pullBy: by, pull } = g.attributes, n = g.userData.bones.length, box = Array.from({ length: n + 1 }, () => null);
  for (let i = 0; i < p.count; i++) {
    let any = false;
    for (let k = 0; k < 5; k++) {
      if (k < 4 ? !pull.array[i * 4 + k] : any) continue;
      const b = k < 4 ? by.array[i * 4 + k] : n, o = (box[b] ??= new THREE.Box3()); any = true; o.expandByPoint(P.fromBufferAttribute(p, i));
    }
  }
  return box.map((o) => o && [...o.getCenter(P).toArray(), ...o.getSize(P).multiplyScalar(0.5).toArray()]);
}
const P = new THREE.Vector3(), LO = new THREE.Vector3(), HI = new THREE.Vector3();
export class Skin {
  /** g: the mesh (assets.js); fit: from its own space to the part's (scene.js, fitted). */
  constructor(part, g, fit) {
    this.part = part; this.fit = fit.clone(); this.back = fit.clone().invert();
    const list = g.userData.bones;
    this.base = take(list.length); // where its bones lie in the picture
    this.rest = list.map((b) => { const p = new THREE.Vector3(...b.at).applyMatrix4(fit), t = b.turn; return new THREE.Matrix4().set(t[0], t[1], t[2], p.x, t[3], t[4], t[5], p.y, t[6], t[7], t[8], p.z, 0, 0, 0, 1).invert(); });
    this.bones = list; this.found = null; this.was = [];
    // The ball around it as it is bent now: its middle (as the mesh sees it) and how big it is (in studs).
    this.at = new THREE.Vector3(); this.r = 0; this.left = new THREE.Vector3(); this.leftR = 0; // (left: before the last change)
    this.balls = (g.userData.reach ??= reachOf(g)).map((o) => {
      if (!o) return null;
      const e = fit.elements, r = Math.hypot(...[0, 1, 2].map((i) => Math.abs(e[i]) * o[3] + Math.abs(e[4 + i]) * o[4] + Math.abs(e[8 + i]) * o[5]));
      const still = new THREE.Vector3(o[0], o[1], o[2]).applyMatrix4(fit); return { still, now: still.clone(), r };
    });
    this.update();
  }
  find() {
    const by = new Map();
    for (const i of descendants(this.part)) if (i.className === "Bone" && !by.has(i.p.Name)) by.set(i.p.Name, i);
    this.count = by.size;
    this.found = this.bones.map((b) => by.get(b.name) ?? null);
    this.place = new Map([...by.values()].map((i) => [i, new THREE.Matrix4()]));
  }
  /** Follows the Bones; costs nothing while they stay as they are. True when they moved. */
  update() {
    if (!this.found || this.found.some((i) => i?.gone) || this.looks++ > 60) { this.find(); this.looks = 0; }
    let n = 0, moved = false;
    for (const i of this.place.keys()) { const c = i.p.CFrame, t = i.p.Transform; if (other(this.was[n], c) || other(this.was[n + 1], t)) { this.was[n] = c; this.was[n + 1] = t; moved = true; } n += 2; }
    if (!moved && this.done) return false;
    this.done = true; this.left.copy(this.at); this.leftR = this.r;
    // (descendants: a Bone comes after the one it hangs on)
    for (const [i, m] of this.place) {
      set(m, i.p.CFrame ?? ONE); if (i.p.Transform) m.multiply(set(A, i.p.Transform));
      const up = this.place.get(i.parent); if (up) m.premultiply(up);
    }
    for (let b = 0; b < this.bones.length; b++) {
      let k = b; while (k >= 0 && !this.found[k]) k = this.bones[k].parent; // (a bone without an object goes with the one above it)
      if (k < 0) B.identity(); else B.multiplyMatrices(this.back, this.place.get(this.found[k])).multiply(this.rest[k]).multiply(this.fit);
      B.toArray(pool.data, (this.base + b) * 16);
      const ball = this.balls[b]; if (!ball) continue;
      ball.now.copy(ball.still); if (k >= 0) ball.now.applyMatrix4(this.rest[k]).applyMatrix4(this.place.get(this.found[k]));
    }
    LO.setScalar(Infinity); HI.setScalar(-Infinity);
    for (const o of this.balls) if (o) { LO.min(P.copy(o.now).subScalar(o.r)); HI.max(P.copy(o.now).addScalar(o.r)); }
    this.at.addVectors(LO, HI).multiplyScalar(0.5); this.r = 0;
    for (const o of this.balls) if (o) this.r = Math.max(this.r, o.now.distanceTo(this.at) + o.r);
    this.at.applyMatrix4(this.back);
    told(this.base, this.bones.length);
    return true;
  }
  end() { if (this.base >= 0) give(this.base, this.bones.length); this.base = -1; }
}
