// Particles, beams, trails, smoke, fire and sparkles, by the numbers in
// Roblox's own shaders (client/experimental/README.md, "Light"): a picture's colour times the
// effect's is squared for light, and LightEmission slides from laying it over
// what is behind (0) to adding it (1).
import * as THREE from "three";
import { phone } from "./quality.js";
import { touch } from "./controls.js";
import { texture, urlOf } from "./assets.js";
import { under } from "./world.js";
import { placeIn } from "./skin.js";
import { U, LIGHT } from "./light.js";

const far = () => (phone ? 130 : 260), most = () => (phone ? 20 : 56), each = () => (phone ? 90 : 300); // how near an effect has to be (studs), how many run at once, how many bits each has
const KINDS = new Set(["ParticleEmitter", "Beam", "Trail", "Smoke", "Fire", "Sparkles"]);
const V = new THREE.Vector3(), W = new THREE.Vector3(), X = new THREE.Vector3(), M = new THREE.Matrix4(), BALL = new THREE.Sphere(), CONE = new THREE.Frustum();
const RAD = Math.PI / 180;
/** Roblox's particle pictures are .dds, which browsers can't read: made into .webp (client/tools/lite-effects.py). */
const pictureOf = (content, otherwise) => { const url = urlOf(content ?? otherwise); return url && texture(url.replace(/^\/webclient\/content\/textures\/particles\/(.+)\.dds$/i, (_, n) => `/lite/fx/${n.toLowerCase()}.webp`), -20); };

/** A sequence ([[time, value, spread], ...], or one number) at t; lean: which way in the spread (-1..1). */
function along(s, t, lean = 0) {
  if (typeof s === "number") return s;
  let i = 1; while (i < s.length - 1 && s[i][0] < t) i++;
  const a = s[i - 1], b = s[i] ?? a, k = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 1;
  return a[1] + (b[1] - a[1]) * k + ((a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * k) * lean;
}
const tint = [1, 1, 1];
function colourAlong(s, t) {
  let i = 1; while (i < s.length - 1 && s[i][0] < t) i++;
  const a = s[i - 1], b = s[i] ?? a, k = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 1;
  for (let c = 0; c < 3; c++) tint[c] = a[c + 1] + (b[c + 1] - a[c + 1]) * k;
  return tint;
}
const colours = (c) => (Array.isArray(c?.[0]) ? c : c ? [[0, ...c], [1, ...c]] : [[0, 1, 1, 1], [1, 1, 1, 1]]);
const between = ([a, b]) => a + (b - a) * Math.random();
const pair = (v, otherwise) => (Array.isArray(v) ? v : typeof v === "number" ? [v, v] : otherwise);

// ---- how they are drawn --------------------------------------------------------------
const END = /* glsl */`uniform sampler2D pic; uniform vec2 by; varying vec4 vTint; varying vec3 vLight; varying vec3 vUv0; varying vec2 vUv1; varying float vClear;
void main() {
  vec4 t = texture2D(pic, vUv0.xy);
  #ifdef BOOK
  vec4 n = texture2D(pic, vUv1); t = vec4(mix(t.rgb * t.a, n.rgb * n.a, vUv0.z), mix(t.a, n.a, vUv0.z)); t.rgb /= max(t.a, 1e-4);
  #endif
  vec3 c = t.rgb * vTint.rgb; float a = t.a * clamp(vTint.a * vClear, 0.0, 1.0);
  if (a < 0.002) discard;
  gl_FragColor = vec4(sqrt(clamp(c * c * vLight, 0.0, 1.0)) * a, a * by.x);
}`;
// by: 1 - LightEmission, LightInfluence. What light falls on it is found once a corner.
const START = () => /* glsl */`#define VERTEX
${LIGHT()}
uniform vec2 by; uniform float bright, zOff; varying vec3 vLight; varying float vClear;
vec4 set(vec3 at, vec3 middle) {
  vLight = mix(vec3(bright), by.y > 0.0 ? lightInAir(middle) : vec3(0.0), by.y) * exposure * 0.25;
  float dist = length(cameraPosition - at); vClear = clamp(exp2(fogBy.z * dist + fogBy.x) - fogBy.w, 0.0, 1.0);
  vec4 p = projectionMatrix * viewMatrix * vec4(at, 1.0);
  if (zOff != 0.0) { vec4 q = projectionMatrix * viewMatrix * vec4(at + normalize(cameraPosition - middle) * zOff, 1.0); if (q.w > 0.05) p.z = q.z * p.w / q.w; }
  return p;
}`;
const material = (vertexShader, more, defines = {}) => new THREE.ShaderMaterial({
  uniforms: { ...U, pic: { value: null }, by: { value: new THREE.Vector2(1, 0) }, bright: { value: 1 }, zOff: { value: 0 }, ...more }, defines, vertexShader, fragmentShader: END,
  transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor
});
// One bit: where; its two sizes, its turn, its page; colour; which way it flies. facing: Enum.ParticleOrientation.
const BIT = () => /* glsl */`${START()}
attribute vec3 aAt; attribute vec4 aSize, aTint; attribute vec3 aWay; uniform float pages; uniform int facing;
varying vec4 vTint; varying vec3 vUv0; varying vec2 vUv1;
vec2 page(float n) { n = mod(n, pages * pages); return (vec2(mod(n, pages), pages - 1.0 - floor(n / pages)) + position.xy + 0.5) / pages; }
void main() {
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  if (facing == 1) { vec3 to = cameraPosition - aAt; right = normalize(vec3(to.z, 0.0, -to.x) + vec3(1e-5, 0.0, 0.0)); up = vec3(0.0, 1.0, 0.0); }
  else if (facing == 2) { up = normalize(aWay + vec3(0.0, 1e-5, 0.0)); right = normalize(cross(up, cameraPosition - aAt) + vec3(1e-5, 0.0, 0.0)); }
  else if (facing == 3) { vec3 z = normalize(aWay + vec3(0.0, 1e-5, 0.0)); right = normalize(cross(abs(z.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), z)); up = cross(z, right); }
  float c = cos(aSize.z), s = sin(aSize.z); vec2 q = position.xy * 2.0;
  vec3 at = aAt + (right * c - up * s) * q.x * aSize.x + (right * s + up * c) * q.y * aSize.y;
  gl_Position = set(at, aAt); vTint = aTint; vUv0 = vec3(page(floor(aSize.w)), fract(aSize.w)); vUv1 = page(floor(aSize.w) + 1.0);
}`;
const RIBBON = () => /* glsl */`${START()}
attribute vec4 aTint; varying vec4 vTint; varying vec3 vUv0; varying vec2 vUv1;
void main() { gl_Position = set(position, position); vTint = aTint; vUv0 = vec3(uv, 0.0); vUv1 = uv; }`;
const QUAD = new THREE.PlaneGeometry(1, 1);

/** A point of light, smoke, dust ... thrown out by a ParticleEmitter (or one of the older effects, told as one). */
class Emitter {
  constructor(effects, i) {
    this.effects = effects; this.i = i; this.bits = []; this.owed = 0; this.fresh = true; this.lately = 0; this.room = each();
    const g = (this.geometry = new THREE.InstancedBufferGeometry()); g.index = QUAD.index; g.setAttribute("position", QUAD.attributes.position);
    this.data = new THREE.InstancedInterleavedBuffer(new Float32Array(this.room * 14), 14).setUsage(THREE.DynamicDrawUsage);
    for (const [name, n, at] of [["aAt", 3, 0], ["aSize", 4, 3], ["aTint", 4, 7], ["aWay", 3, 11]]) g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.data, n, at));
    g.instanceCount = 0;
    this.tell();
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; this.mesh.renderOrder = 2; this.mesh.visible = false;
    effects.root.add(this.mesh);
  }
  /** Reads what it is like. */
  tell() {
    const p = this.i.className === "ParticleEmitter" ? this.i.p : OLDER[this.i.className](this.i.p);
    const drawn = p.FlipbookLayout ?? 0, pages = [1, 2, 4, 8][drawn] ?? 1;
    this.is = { rate: p.Rate ?? 20, life: pair(p.Lifetime, [5, 10]), speed: pair(p.Speed, [5, 5]), size: p.Size ?? 1, see: p.Transparency ?? 0, colour: colours(p.Color), turn: pair(p.Rotation, [0, 0]), spin: pair(p.RotSpeed, [0, 0]), squash: p.Squash ?? 0,
      pull: p.Acceleration ?? [0, 0, 0], drag: p.Drag ?? 0, face: p.EmissionDirection ?? 1, spread: p.SpreadAngle ?? [0, 0], pace: p.TimeScale ?? 1, locked: p.LockedToPart === true, shape: p.Shape ?? 0, skin: p.ShapeStyle === 1, inward: p.ShapeInOut ?? 0,
      pages, book: p.FlipbookMode ?? 0, fps: pair(p.FlipbookFramerate, [1, 1]), any: p.FlipbookStartRandom === true };
    this.enabled = p.Enabled !== false; this.picture = pictureOf(p.TextureContent, "rbxasset://textures/particles/sparkles_main.dds");
    if (this.material && (pages > 1) !== ("BOOK" in this.material.defines)) { this.material.dispose(); this.material = null; }
    const m = (this.material ??= material(BIT(), { pages: { value: 1 }, facing: { value: 0 } }, pages > 1 ? { BOOK: "" } : {}));
    if (this.mesh) this.mesh.material = m;
    m.uniforms.by.value.set(1 - Math.min(1, Math.max(0, p.LightEmission ?? 0)), Math.min(1, Math.max(0, p.LightInfluence ?? 0)));
    m.uniforms.bright.value = p.Brightness ?? 1; m.uniforms.zOff.value = p.ZOffset ?? 0; m.uniforms.pages.value = pages; m.uniforms.facing.value = p.Orientation ?? 0;
    const longest = this.is.life[1] / Math.max(0.01, this.is.pace);
    this.thin = Math.min(1, this.room / Math.max(1, this.is.rate * longest)); // (more at once than there is room for: fewer are made)
    this.stale = false;
  }
  /** One more, somewhere in (or on) what throws them out. */
  throw(age = 0) {
    if (this.bits.length >= this.room) return;
    const { is } = this, [a, b] = [(is.face + 1) % 3, (is.face + 2) % 3], out = [0, 0, 0], at = [Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5], size = this.size;
    const axis = is.face % 3, sign = is.face > 2 ? -1 : 1;
    if (is.shape === 1) { const l = Math.hypot(...at) || 1, r = is.skin ? 0.5 : 0.5 * Math.cbrt(Math.random()); for (let k = 0; k < 3; k++) { out[k] = at[k] / l; at[k] = out[k] * r; } }
    else {
      if (is.shape >= 2) { const w = Math.random() * Math.PI * 2, r = 0.5 * (is.skin ? 1 : Math.sqrt(Math.random())); at[a] = Math.cos(w) * r; at[b] = Math.sin(w) * r; if (is.shape === 3) at[axis] = 0; } else if (is.skin) at[axis] = 0.5 * sign;
      const u = (Math.random() * 2 - 1) * is.spread[0] * RAD, v = (Math.random() * 2 - 1) * is.spread[1] * RAD;
      out[axis] = Math.cos(u) * Math.cos(v) * sign; out[a] = Math.sin(v) * Math.cos(u); out[b] = Math.sin(u);
    }
    const back = is.inward === 1 || (is.inward === 2 && Math.random() < 0.5) ? -1 : 1, fast = between(is.speed) * back;
    V.set(at[0] * size[0], at[1] * size[1], at[2] * size[2]); W.set(out[0], out[1], out[2]).multiplyScalar(fast);
    if (!is.locked) { V.applyMatrix4(this.at); X.setFromMatrixColumn(this.at, 0).multiplyScalar(W.x); const y = W.y, z = W.z; W.copy(X).addScaledVector(X.setFromMatrixColumn(this.at, 1), y).addScaledVector(X.setFromMatrixColumn(this.at, 2), z); }
    this.bits.push({ x: V.x, y: V.y, z: V.z, u: W.x, v: W.y, w: W.z, age, life: Math.max(0.01, between(is.life)), turn: between(is.turn) * RAD, spin: between(is.spin) * RAD, lean: Math.random() * 2 - 1, lean2: Math.random() * 2 - 1, fps: between(is.fps), page: is.any ? Math.floor(Math.random() * is.pages ** 2) : 0 });
  }
  move(dt) {
    const { is, bits } = this, [px, py, pz] = is.pull, slow = is.drag ? 2 ** (-is.drag * dt) : 1;
    let n = 0;
    for (const b of bits) { b.age += dt; if (b.age >= b.life) continue; b.u = (b.u + px * dt) * slow; b.v = (b.v + py * dt) * slow; b.w = (b.w + pz * dt) * slow; b.x += b.u * dt; b.y += b.v * dt; b.z += b.w * dt; b.turn += b.spin * dt; bits[n++] = b; }
    bits.length = n;
  }
  step(dt) {
    if (this.stale) this.tell();
    const { is, bits } = this, begin = this.fresh; this.fresh = false; dt *= is.pace;
    const make = (time) => { if (!this.enabled) return; this.owed += is.rate * this.thin * time; for (; this.owed >= 1; this.owed--) this.throw(); };
    // One that was going long before it came near: as if it had been seen all along.
    if (begin && this.enabled && this.old) { const long = Math.min(is.life[1], 12) / 24; for (let k = 0; k < 24; k++) { make(long); this.move(long); } }
    this.move(dt); make(dt);
    this.mesh.visible = false;
    if (!bits.length || !this.picture?.t) return;
    const out = this.data.array; let o = 0, reach = 0; const m = this.at.elements;
    V.set(m[12], m[13], m[14]);
    for (const b of bits) {
      const t = b.age / b.life, c = colourAlong(is.colour, t), wide = Math.max(0, along(is.size, t, b.lean)) / 2, s = along(is.squash, t, b.lean);
      let { x, y, z, u, v, w } = b;
      if (is.locked) { W.set(x, y, z).applyMatrix4(this.at); ({ x, y, z } = W); W.set(u, v, w).transformDirection(this.at); u = W.x; v = W.y; w = W.z; }
      out[o++] = x; out[o++] = y; out[o++] = z;
      out[o++] = s <= 0 ? wide * (1 - s) : wide / (1 + s); out[o++] = s <= 0 ? wide / (1 - s) : wide * (1 + s); out[o++] = -b.turn;
      const all = is.pages ** 2; let page = 0;
      if (all > 1) page = is.book === 1 ? Math.min(all - 1.001, t * all) : is.book === 3 ? Math.floor(b.page + b.age * b.fps) * 7 % all : is.book === 2 ? (() => { const r = (b.page + b.age * b.fps) % (2 * all - 2); return r > all - 1 ? 2 * all - 2 - r : r; })() : b.page + b.age * b.fps;
      out[o++] = page; out[o++] = c[0]; out[o++] = c[1]; out[o++] = c[2]; out[o++] = Math.min(1, Math.max(0, 1 - along(is.see, t, b.lean2)));
      out[o++] = u; out[o++] = v; out[o++] = w;
      reach = Math.max(reach, Math.abs(x - V.x) + wide, Math.abs(y - V.y) + wide, Math.abs(z - V.z) + wide);
    }
    if (!CONE.intersectsSphere(BALL.set(V, reach * 1.75))) return;
    this.data.clearUpdateRanges(); this.data.addUpdateRange(0, o); this.data.needsUpdate = true;
    this.geometry.instanceCount = bits.length; this.material.uniforms.pic.value = this.picture.t; this.mesh.visible = true;
    this.mesh.matrixWorld.elements[12] = V.x; this.mesh.matrixWorld.elements[13] = V.y; this.mesh.matrixWorld.elements[14] = V.z; // (only for which is drawn first)
  }
  get idle() { return !this.enabled && !this.bits.length; }
  end() { this.effects.root.remove(this.mesh); this.geometry.dispose(); this.material.dispose(); }
}
// The effects from before particle emitters, as Roblox's engine tells them to its own particles (what they look like by eye).
const OLDER = {
  Smoke: (p) => { const size = p.size_xml ?? p.Size ?? 1, up = p.riseVelocity_xml ?? p.RiseVelocity ?? 1, see = 1 - Math.min(1, p.opacity_xml ?? p.Opacity ?? 0.5); return { Enabled: p.Enabled, TextureContent: "rbxasset://textures/particles/smoke_main.dds", Color: p.Color, Rate: 8, Lifetime: [4, 6], Speed: [up, up * 1.2], SpreadAngle: [12, 12], Size: [[0, size * 1.2, 0], [1, size * 5, size]], Transparency: [[0, 1, 0], [0.1, see, 0], [1, 1, 0]], Rotation: [0, 360], RotSpeed: [-20, 20], LightInfluence: 1 }; },
  Fire: (p) => { const size = p.size_xml ?? p.Size ?? 5, heat = p.heat_xml ?? p.Heat ?? 9, a = p.Color ?? [0.925, 0.545, 0.275], b = p.SecondaryColor ?? [0.545, 0.314, 0.216]; return { Enabled: p.Enabled, TextureContent: "rbxasset://textures/particles/fire_main.dds", Color: [[0, ...a], [1, ...b]], Rate: 30, Lifetime: [0.6, 1.1], Speed: [heat * 0.4, heat * 0.6], SpreadAngle: [10, 10], Size: [[0, size * 0.5, 0], [0.3, size * 0.7, size * 0.1], [1, size * 0.15, 0]], Transparency: [[0, 1, 0], [0.15, 0.2, 0], [1, 1, 0]], Rotation: [0, 360], RotSpeed: [-60, 60], LightEmission: 0.9, Brightness: 2 }; },
  Sparkles: (p) => ({ Enabled: p.Enabled, Color: p.SparkleColor ?? p.Color ?? [0.565, 0.098, 1], Rate: 35, Lifetime: [0.8, 1.6], Speed: [3, 7], SpreadAngle: [180, 180], Acceleration: [0, -6, 0], Size: [[0, 0.5, 0.2], [1, 0, 0]], Transparency: [[0, 0, 0], [1, 1, 0]], RotSpeed: [-90, 90], Rotation: [0, 360], LightEmission: 1 })
};

const LONG = touch ? 40 : 100; // steps along a ribbon at most
/** A Beam or a Trail: a strip of pairs of points. */
class Ribbon {
  constructor(effects, i) {
    this.effects = effects; this.i = i; this.seen = []; this.clock = 0;
    const g = (this.geometry = new THREE.BufferGeometry()), index = [];
    for (const [name, n] of [["position", 3], ["uv", 2], ["aTint", 4]]) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array((LONG + 1) * 2 * n), n).setUsage(THREE.DynamicDrawUsage));
    for (let k = 0; k < LONG; k++) index.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 2, k * 2 + 1, k * 2 + 3);
    g.setIndex(index); g.setDrawRange(0, 0);
    this.material = material(RIBBON(), {});
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; this.mesh.renderOrder = 2; this.mesh.visible = false;
    this.tell(); effects.root.add(this.mesh);
  }
  tell() {
    const p = this.i.p, u = this.material.uniforms;
    this.enabled = p.Enabled !== false; this.picture = p.TextureContent ? pictureOf(p.TextureContent) : PLAIN; this.colour = colours(p.Color); this.see = p.Transparency ?? (this.i.className === "Beam" ? 0.5 : 0.5);
    u.by.value.set(1 - Math.min(1, Math.max(0, p.LightEmission ?? 0)), Math.min(1, Math.max(0, p.LightInfluence ?? 0))); u.bright.value = p.Brightness ?? 1; u.zOff.value = p.ZOffset ?? 0;
    this.stale = false;
  }
  step(dt, eye) {
    if (this.stale) this.tell();
    this.clock += dt; this.mesh.visible = false;
    const { p } = this.i, a = this.effects.world.byId.get(p.Attachment0), b = this.effects.world.byId.get(p.Attachment1);
    if (!a || !b || a.gone || b.gone) { this.seen.length = 0; return; }
    const from = this.effects.place(a, new THREE.Matrix4()), to = this.effects.place(b, new THREE.Matrix4());
    if (!from || !to) { this.seen.length = 0; return; }
    const n = this.i.className === "Beam" ? (this.enabled ? this.beam(p, from, to, eye) : 0) : this.trail(p, from, to, eye);
    if (n < 2 || !this.picture?.t) return;
    const g = this.geometry; g.setDrawRange(0, (n - 1) * 6); for (const name in g.attributes) { const at = g.attributes[name]; at.clearUpdateRanges(); at.addUpdateRange(0, n * 2 * at.itemSize); at.needsUpdate = true; }
    this.material.uniforms.pic.value = this.picture.t; this.mesh.visible = true;
    this.mesh.matrixWorld.elements[12] = from.elements[12]; this.mesh.matrixWorld.elements[13] = from.elements[13]; this.mesh.matrixWorld.elements[14] = from.elements[14];
  }
  put(k, middle, side, half, v, t) {
    const { position: q, uv, aTint: c } = this.geometry.attributes, shade = colourAlong(this.colour, t), clear = Math.min(1, Math.max(0, 1 - along(this.see, t)));
    q.setXYZ(k * 2, middle.x - side.x * half, middle.y - side.y * half, middle.z - side.z * half); q.setXYZ(k * 2 + 1, middle.x + side.x * half, middle.y + side.y * half, middle.z + side.z * half);
    uv.setXY(k * 2, 0, v); uv.setXY(k * 2 + 1, 1, v); c.setXYZW(k * 2, ...shade, clear); c.setXYZW(k * 2 + 1, ...shade, clear);
  }
  /** Between two attachments, leaving the one and meeting the other along their X axes when it is curved. */
  beam(p, from, to, eye) {
    const p0 = new THREE.Vector3().setFromMatrixPosition(from), p3 = new THREE.Vector3().setFromMatrixPosition(to), ax = X.setFromMatrixColumn(from, 0).clone(), bx = X.setFromMatrixColumn(to, 0).clone();
    const p1 = p0.clone().addScaledVector(ax, p.CurveSize0 ?? 0), p2 = p3.clone().addScaledVector(bx, -(p.CurveSize1 ?? 0)), n = Math.min(LONG, Math.max(1, p.Segments ?? 10));
    const points = [], up0 = new THREE.Vector3().setFromMatrixColumn(from, 1), up1 = new THREE.Vector3().setFromMatrixColumn(to, 1), curve = new THREE.CubicBezierCurve3(p0, p1, p2, p3), straight = !p.CurveSize0 && !p.CurveSize1;
    let long = 0; const lengths = [0];
    for (let k = 0; k <= n; k++) { points.push(straight ? p0.clone().lerp(p3, k / n) : curve.getPoint(k / n)); if (k) lengths.push((long += points[k].distanceTo(points[k - 1]))); }
    if (long < 1e-3) return 0;
    // Stretched: the picture TextureLength times along it; otherwise once every TextureLength studs. It flows from the first to the second.
    const wide = p.TextureLength || 1, times = (p.TextureMode ?? 0) === 0 ? 1 / wide : long / wide, flow = (this.clock * (p.TextureSpeed ?? 1) / ((p.TextureMode ?? 0) === 0 ? 1 : wide)) % 1;
    const side = new THREE.Vector3(), way = new THREE.Vector3(), w0 = (p.Width0 ?? 1) / 2, w1 = (p.Width1 ?? 1) / 2;
    for (let k = 0; k <= n; k++) {
      const t = k / n; way.subVectors(points[Math.min(n, k + 1)], points[Math.max(0, k - 1)]).normalize();
      if (p.FaceCamera) side.subVectors(eye, points[k]).cross(way); else { side.copy(up0).lerp(up1, t); side.addScaledVector(way, -side.dot(way)); }
      this.put(k, points[k], side.lengthSq() > 1e-9 ? side.normalize() : side.set(0, 1, 0), w0 + (w1 - w0) * t, lengths[k] / long * times - flow, t);
    }
    return n + 1;
  }
  /** Where two attachments have been. */
  trail(p, from, to, eye) {
    const a = new THREE.Vector3().setFromMatrixPosition(from), b = new THREE.Vector3().setFromMatrixPosition(to), { seen, clock } = this, life = p.Lifetime ?? 2, last = seen.at(-1);
    while (seen.length && clock - seen[0].when > life) seen.shift();
    if (this.enabled) {
      const gone = last ? Math.max(last.a.distanceTo(a), last.b.distanceTo(b)) : Infinity;
      if (gone > 60 && last) seen.length = 0; // (put somewhere else)
      if (!last || (gone >= Math.max(0.02, p.MinLength ?? 0.1) && clock - last.when > life / LONG)) seen.push({ a, b, when: clock, far: last ? last.far + a.clone().add(b).multiplyScalar(0.5).distanceTo(V.copy(last.a).add(last.b).multiplyScalar(0.5)) : 0 });
      if (seen.length > LONG) seen.shift();
    }
    if (!seen.length || (!this.enabled && seen.length < 2)) return 0;
    const all = this.enabled ? [...seen, { a, b, when: clock, far: (seen.at(-1)?.far ?? 0) }] : seen, n = Math.min(all.length, LONG + 1), middle = new THREE.Vector3(), side = new THREE.Vector3(), way = new THREE.Vector3(), wide = p.TextureLength || 1, long = Math.max(1e-3, all.at(-1).far - all[0].far);
    for (let k = 0; k < n; k++) {
      const e = all[all.length - 1 - k], t = Math.min(1, (clock - e.when) / life);
      middle.addVectors(e.a, e.b).multiplyScalar(0.5); side.subVectors(e.b, e.a); const half = side.length() / 2 * along(p.WidthScale ?? 1, t);
      if (p.FaceCamera) { const next = all[Math.max(0, all.length - 2 - k)], before = all[Math.min(all.length - 1, all.length - k)]; way.subVectors(next.a, before.a); side.subVectors(eye, middle).cross(way); }
      this.put(k, middle, side.lengthSq() > 1e-9 ? side.normalize() : side.set(0, 1, 0), half, (p.TextureMode ?? 0) === 0 ? (all.at(-1).far - e.far) / long / wide : e.far / wide, t);
    }
    return n;
  }
  get idle() { return !this.enabled && !this.seen.length; }
  end() { this.effects.root.remove(this.mesh); this.geometry.dispose(); this.material.dispose(); }
}
const PLAIN = { t: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1) }; PLAIN.t.needsUpdate = true;

export class Effects {
  constructor(world, scene, frame) { this.world = world; this.frame = frame; this.root = new THREE.Group(); this.root.matrixAutoUpdate = this.root.matrixWorldAutoUpdate = false; /* (or what each writes into its own matrixWorld, for which is drawn first, is undone) */ scene.add(this.root); this.all = new Set(); this.live = new Map(); this.n = 0; this.most = most(); this.on = true; }
  static is(i) { return KINDS.has(i.className); }
  add(i) { if (!this.all.has(i)) { this.all.add(i); i.fxNew = this.n; } }
  /** Low Graphics went on or off: how many there may be, and what they are drawn with. */
  refit(eye) { this.most = most(); for (const e of this.live.values()) e.end(); this.live.clear(); this.choose(eye); }
  /** Something about one changed. */
  changed(i) { const e = this.live.get(i); if (e) e.stale = true; else if (!this.all.has(i)) this.add(i); if (i.p.Enabled !== false) i.fxNew ??= this.n; }
  /** Where an attachment or a part is. */
  place(i, out) {
    let part = i; while (part && (part.className === "Attachment" || part.className === "Bone")) part = part.parent;
    if (!part?.p.CFrame || !part.p.size) return null;
    out.copy(this.frame(part)); if (part !== i) out.multiply(placeIn(i, M));
    return out;
  }
  /** Picks the nearest that do anything, now and then. */
  choose(eye) {
    const near = [];
    for (const i of this.all) {
      if (i.gone || !under(i, this.world.workspace)) { this.all.delete(i); continue; }
      const now = this.live.get(i);
      if (now ? now.idle && !now.stale : i.p.Enabled === false) continue;
      const at = this.place(i.className === "Beam" || i.className === "Trail" ? this.world.byId.get(i.p.Attachment0) : i.parent, new THREE.Matrix4());
      if (!at) continue;
      const d = V.setFromMatrixPosition(at).distanceTo(eye);
      if (d < far() * (now ? 1.1 : 1) + (i.className === "Beam" ? 60 : 0)) near.push({ i, d });
    }
    near.sort((a, b) => a.d - b.d); near.length = Math.min(near.length, this.most);
    const wanted = new Set(near.map((e) => e.i));
    for (const [i, e] of this.live) if (!wanted.has(i)) { e.end(); this.live.delete(i); }
    for (const i of wanted) if (!this.live.has(i)) this.start(i);
  }
  start(i) {
    const e = i.className === "Beam" || i.className === "Trail" ? new Ribbon(this, i) : new Emitter(this, i);
    e.old = this.n - (i.fxNew ?? 0) > 30 || (i.fxNew ?? 0) < 90; i.fxNew = undefined; // (one that has just come begins with nothing)
    this.live.set(i, e); return e;
  }
  /** ParticleEmitter:Emit(n). */
  emit(i, n) {
    if (!under(i, this.world.workspace)) return;
    this.all.add(i); const e = this.live.get(i) ?? this.start(i); e.fresh = false;
    if (this.stand(e)) for (let k = 0; k < Math.min(n, each()); k++) e.throw();
  }
  clear(i) { const e = this.live.get(i); if (e?.bits) e.bits.length = 0; else if (e) e.seen.length = 0; }
  /** Where an emitter is and how big its part. */
  stand(e) { const { parent } = e.i; e.at ??= new THREE.Matrix4(); if (!parent || !this.place(parent, e.at)) return false; e.size = parent.p.size ?? [0, 0, 0]; return true; }
  step(dt, camera) {
    this.root.visible = this.on; if (!this.on) return;
    if (this.n++ % 15 === 0) this.choose(camera.position);
    CONE.setFromProjectionMatrix(M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const [i, e] of this.live) { if (i.gone) { e.end(); this.live.delete(i); this.all.delete(i); continue; } if (e.bits) { if (e.stale) e.tell(); if (this.stand(e)) e.step(dt, camera.position); } else e.step(dt, camera.position); }
  }
}
