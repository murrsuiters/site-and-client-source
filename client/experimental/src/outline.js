// Highlights: a flat colour over what one is given and a hard line around it, drawn last, over the finished picture (Roblox's: two pixels
// wide, no soft edge, not touched by the light, the fog or the place's colour effects; read off a picture of its client).
// First what is highlighted goes into a mask, each Highlight with its number; then every pixel of the screen looks at the numbers around it.
import * as THREE from "three";
import { descendants, isPart, under } from "./world.js";
import { phone } from "./quality.js";
import { BENT, BONES } from "./skin.js";

const MOST = 31; // at once, the nearest ones (as Roblox)
const most = () => (phone ? 150 : 600); // and pieces of them
const ON_TOP = 0; // Enum.HighlightDepthMode.AlwaysOnTop
const LINE = [1, 1, 1], FILL = [1, 0, 0];

// A piece's cut (cut.js) rides in the row of its matrix that is always 0 0 0 1. The colour of an instance is its Highlight's number whether it shows through things, and where its bones are.
const VERTEX = /* glsl */`varying vec2 vPic; varying vec3 vMark; varying highp float vCut;
#ifdef BENDS
${BENT}
#endif
void main() {
  mat4 m = instanceMatrix; vec4 cut = vec4(m[0].w, m[1].w, m[2].w, m[3].w); m[0].w = m[1].w = m[2].w = 0.0; m[3].w = 1.0;
  vec4 at = vec4(position, 1.0); vCut = dot(cut.xyz, position) - cut.w; vPic = uv; vMark = instanceColor;
  #ifdef BENDS
  at = bent(instanceColor.z) * at;
  #endif
  gl_Position = projectionMatrix * viewMatrix * m * vec4(at.xyz, 1.0);
}`;
const FRAGMENT = /* glsl */`varying vec2 vPic; varying vec3 vMark; varying highp float vCut; uniform highp sampler2D depth; uniform vec4 lens; uniform vec2 texel;
#ifdef HOLES
uniform sampler2D pic;
#endif
void main() {
  if (vCut > 0.0) discard;
  #ifdef HOLES
  if (texture2D(pic, vPic).a < 0.15) discard; // (less than what the picture itself leaves out: a pixel it does draw is never a hole in here)
  #endif
  // (the farthest of the pixel and its neighbours: at the edge of something just in front, the depth can be that thing's where the piece itself is seen)
  highp vec2 q = gl_FragCoord.xy * texel; highp float mine = lens.x / (lens.y - gl_FragCoord.z), deep = texture2D(depth, q).x;
  deep = max(max(deep, max(texture2D(depth, q + vec2(texel.x, 0.0)).x, texture2D(depth, q - vec2(texel.x, 0.0)).x)), max(texture2D(depth, q + vec2(0.0, texel.y)).x, texture2D(depth, q - vec2(0.0, texel.y)).x));
  highp float there = lens.x / (lens.y - deep);
  if (vMark.g < 0.5 && there < mine * 0.997 - 0.05) discard;
  gl_FragColor = vec4(vMark.r, 0.0, 0.0, 1.0);
}`;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];

export class Outlines {
  constructor(world, parts) {
    this.world = world; this.parts = parts;
    this.all = new Set(); // every Highlight
    this.of = new Map(); // Highlight -> the parts it covers, looked up now and then
    this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = false;
    this.piles = new Map(); // shape and picture -> the pieces drawn together
    this.mats = new Map();
    this.n = 0;
    this.u = { depth: { value: null }, lens: { value: new THREE.Vector4() }, texel: { value: new THREE.Vector2() }, marks: { value: null }, px: { value: new THREE.Vector2() },
      lines: { value: Array.from({ length: MOST }, () => new THREE.Vector4()) }, fills: { value: Array.from({ length: MOST }, () => new THREE.Vector4()) } };
    this.last = new THREE.ShaderMaterial({ uniforms: this.u, depthTest: false, depthWrite: false, transparent: true, vertexShader: "varying vec2 vAt; void main() { vAt = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: /* glsl */`varying vec2 vAt; uniform sampler2D marks; uniform vec2 px; uniform vec4 lines[${MOST}], fills[${MOST}];
        int mark(vec2 o) { return int(texture2D(marks, vAt + o * px).r * 255.0 + 0.5); }
        void main() { int here = mark(vec2(0.0)), near = here; ${AROUND.map(([x, y]) => `near = max(near, mark(vec2(${x}.0, ${y}.0)));`).join(" ")}
          if (near == 0) discard;
          gl_FragColor = near > here ? lines[near - 1] : fills[here - 1]; }` });
    const g = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.page = new THREE.Mesh(g, this.last); this.page.frustumCulled = false; this.pageScene = new THREE.Scene(); this.pageScene.add(this.page); this.flat = new THREE.Camera();
  }
  static is(i) { return i.className === "Highlight"; }

  /** What is highlighted now, the nearest first: [{ p, parts, far }]. */
  shown(eye) {
    const list = [], again = this.n++ % 20 === 0, { world, parts } = this;
    for (const h of this.all) {
      if (h.gone) { this.all.delete(h); this.of.delete(h); continue; }
      const p = h.p;
      if (p.Enabled === false || ((p.OutlineTransparency ?? 0) >= 1 && (p.FillTransparency ?? 0.5) >= 1)) continue;
      const what = p.Adornee ? world.byId.get(p.Adornee) : h.parent;
      let held = this.of.get(h);
      if (!held || held.what !== what || again) {
        held = { what, parts: [] }; this.of.set(h, held);
        if (what && what !== world.workspace && under(what, world.workspace)) { if (isPart(what)) held.parts.push(what); for (const d of descendants(what)) if (isPart(d)) held.parts.push(d); }
      }
      let far = Infinity;
      for (const part of held.parts) { const m = parts.drawn.get(part)?.[0]?.matrix.elements; if (m) { far = Math.hypot(m[12] - eye.x, m[13] - eye.y, m[14] - eye.z); break; } }
      if (far < Infinity) list.push({ p, parts: held.parts, far });
    }
    return list.sort((a, b) => a.far - b.far).slice(0, MOST);
  }
  pile(item) {
    const holes = item.look.cut || item.look.mix ? item.look.map?.t ?? null : null, key = `${item.shape.g.uuid}|${holes?.uuid ?? ""}|${item.skin ? "bent" : ""}`;
    let e = this.piles.get(key);
    if (!e) {
      const kind = `${holes?.uuid ?? ""}|${item.skin ? "bent" : ""}`;
      let m = this.mats.get(kind);
      if (!m) this.mats.set(kind, (m = new THREE.ShaderMaterial({ uniforms: { depth: this.u.depth, lens: this.u.lens, texel: this.u.texel, pic: { value: holes }, bones: BONES }, defines: { ...(holes ? { HOLES: "" } : {}), ...(item.skin ? { BENDS: "" } : {}) },
        vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide, blending: THREE.NoBlending })));
      this.piles.set(key, (e = { key, m, g: item.shape.g, size: 0, mesh: null, n: 0, kind }));
    }
    if (e.n === e.size) { // (the shape is the batches' own: it isn't thrown away here, only the matrices are)
      const old = e.mesh, mesh = new THREE.InstancedMesh(e.g, e.m, (e.size = Math.max(4, e.size * 2)));
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(e.size * 3), 3); mesh.frustumCulled = false; mesh.matrixAutoUpdate = false;
      if (old) { mesh.instanceMatrix.array.set(old.instanceMatrix.array); mesh.instanceColor.array.set(old.instanceColor.array); this.scene.remove(old); old.dispose(); }
      this.scene.add((e.mesh = mesh));
    }
    return e;
  }
  drop(e) { this.scene.remove(e.mesh); e.mesh.dispose(); this.piles.delete(e.key); if (![...this.piles.values()].some((o) => o.m === e.m)) { e.m.dispose(); this.mats.delete(e.kind); } }

  /** Over the picture on the screen. finish: light.js, Finish, which has just drawn it (its depth says what stands in front). */
  draw(renderer, finish, camera) {
    const list = this.all.size ? this.shown(camera.position) : [];
    if (!list.length && !this.piles.size) return;
    for (const e of this.piles.values()) e.n = 0;
    let things = 0;
    list.forEach(({ p, parts }, k) => {
      const c = p.OutlineColor ?? LINE, f = p.FillColor ?? FILL, top = (p.DepthMode ?? ON_TOP) === ON_TOP ? 1 : 0;
      this.u.lines.value[k].set(c[0], c[1], c[2], 1 - (p.OutlineTransparency ?? 0)); this.u.fills.value[k].set(f[0], f[1], f[2], 1 - (p.FillTransparency ?? 0.5));
      for (const part of parts) for (const item of this.parts.drawn.get(part) ?? []) {
        if (!item.batch || !item.batch.mesh.visible || item.look.blend || item.look.stain || things >= most()) continue;
        const e = this.pile(item), a = e.mesh.instanceMatrix.array, o = e.n * 16, cut = item.cut;
        item.matrix.toArray(a, o); a[o + 3] = cut ? cut[0] : 0; a[o + 7] = cut ? cut[1] : 0; a[o + 11] = cut ? cut[2] : 0; a[o + 15] = cut ? cut[3] : 1e6;
        e.mesh.instanceColor.setXYZ(e.n, (k + 1) / 255, top, item.skin?.base ?? 0); e.n++; things++;
      }
    });
    for (const e of [...this.piles.values()]) { if (!e.n) { this.drop(e); continue; } e.mesh.count = e.n; e.mesh.instanceMatrix.needsUpdate = e.mesh.instanceColor.needsUpdate = true; }
    if (!things) return;
    const { width: w, height: h } = finish.scene;
    if (this.mask?.width !== w || this.mask.height !== h) { this.mask?.dispose(); this.mask = new THREE.WebGLRenderTarget(w, h, { format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false }); }
    this.u.depth.value = finish.u.depth.value; this.u.lens.value.copy(finish.u.lens.value); this.u.texel.value.set(1 / w, 1 / h); this.u.marks.value = this.mask.texture;
    const wide = Math.max(1, Math.round(h / 1000)); this.u.px.value.set(wide / w, wide / h);
    renderer.setRenderTarget(this.mask); renderer.clear(); renderer.render(this.scene, camera);
    renderer.setRenderTarget(null); renderer.autoClear = false; renderer.render(this.pageScene, this.flat); renderer.autoClear = true;
  }
}
