// Terrain's water, by Roblox's own shader (client/experimental/README.md, "Light"): two waves
// across each other, the engine's 25 pictures of small bumps one after the
// other, what lies under it seen through it, and the sky and all that stands
// around mirrored in it (looked for in the picture itself, step by step).
import * as THREE from "three";
import { low, phone } from "./quality.js";
import { stats } from "./assets.js";
import { U, LIGHT } from "./light.js";
import { WAYS_LAID } from "./look.js";

const PAGES = 25;
const flat = new THREE.DataArrayTexture(new Uint8Array(4 * PAGES).map((_, i) => (i % 4 < 3 ? 128 : 255)), 1, 1, PAGES); flat.needsUpdate = true;

export class Water {
  /** finish: the frame it is drawn into (light.js), once there is one. */
  constructor() {
    this.finish = null; this.seen = null;
    this.uniforms = { ...U, bumps: { value: flat }, page: { value: new THREE.Vector3() }, colour: { value: new THREE.Vector3(0.0022, 0.1085, 0.1302) }, wave: { value: new THREE.Vector3(0.1909, 0, 0.15) }, thick: { value: new THREE.Vector3(0.0005, 0.7, 0.835) }, mirror: { value: 1 },
      pic: { value: null }, depth: { value: null }, lens: { value: new THREE.Vector4() }, screen: { value: new THREE.Vector2(1, 1) } };
    this.speed = 10; this.clock = 0; this.asked = false; this.fit();
  }
  /** With Low Graphics or without: its materials, and how big its pictures are. */
  fit() {
    const had = this.side; this.side = phone ? 128 : 256; this.material?.dispose(); if (this.plain !== this.material) this.plain?.dispose();
    const vertexShader = /* glsl */`${WAYS_LAID}
      attribute vec4 aOf; attribute vec4 aWay; attribute vec4 aRoll; uniform vec3 wave; varying highp vec3 vAt; varying vec3 vUp; centroid varying vec4 vShare; varying highp vec4 vLaidA; varying highp vec4 vLaidB; varying float vEdge; varying highp float vAway; flat varying vec4 vTop;
      highp vec2 laidAt(highp vec3 p, float way, float roll) { return vec2(dot(p, ACROSS[int(way)]), dot(p, DOWN[int(way)])) * 0.05 + fract(vec2(roll, floor(roll * 2.665144205)) * 0.1); }
      void main() { highp vec4 p = modelMatrix * vec4(position, 1.0); int corner = gl_VertexID & 3; vShare = vec4(corner == 0, corner == 1, corner == 2, corner == 3); vEdge = dot(vShare, aOf) / 255.0;
        p.y += (sin((p.z - p.x) * wave.x - wave.y) + sin((p.z + p.x) * wave.x + wave.y)) * wave.z * vEdge * clamp(1.0 + (viewMatrix * p).z * 0.00083333, 0.0, 1.0);
        vAt = p.xyz; vUp = normal; vTop = step(vec4(7.5), aWay); vLaidA = vec4(laidAt(p.xyz, aWay.x, aRoll.x), laidAt(p.xyz, aWay.y, aRoll.y)); vLaidB = vec4(laidAt(p.xyz, aWay.z, aRoll.z), laidAt(p.xyz, aWay.w, aRoll.w));
        gl_Position = projectionMatrix * viewMatrix * p; vAway = gl_Position.w; }`;
    // (The third number is how rough the water is, more in the smaller pictures. Roblox takes "right" times that: its water leans one way all over, the less the further off.)
    const fragmentShader = /* glsl */`${LIGHT()}
      uniform mediump sampler2DArray bumps; uniform vec3 page, colour, thick; uniform float mirror; varying highp vec3 vAt; varying vec3 vUp; centroid varying vec4 vShare; varying highp vec4 vLaidA; varying highp vec4 vLaidB; varying float vEdge; varying highp float vAway; flat varying vec4 vTop;
      vec3 bumpAt(highp vec2 q) {
        #ifdef FULL
        return mix(texture(bumps, vec3(q, page.x)).xyz, texture(bumps, vec3(q, page.y)).xyz, page.z);
        #else
        return texture(bumps, vec3(q, page.x)).xyz;
        #endif
      }
      #ifdef FULL
      uniform sampler2D pic; uniform highp sampler2D depth; uniform vec4 lens; uniform vec2 screen; uniform highp mat4 projectionMatrix;
      highp float away(highp vec2 p) { return min(lens.x / (lens.y - texture2D(depth, clamp(p, 0.0, 1.0)).x), 500.0); } // (Roblox's own picture of how far things are ends at 500 studs: what is further, the sky too, still shows through a little)
      vec3 seenAt(highp vec2 p) { vec3 c = min(texture2D(pic, clamp(p, 0.0, 1.0)).rgb, 1.0); return c * c / (0.25 * exposure); }
      #endif
      void main() {
        highp vec3 to = cameraPosition - vAt; highp float dist = length(to); vec3 v = to / dist, up = normalize(vUp);
        vec3 bump = bumpAt(vLaidA.xy) * vShare.x + bumpAt(vLaidA.zw) * vShare.y + bumpAt(vLaidB.xy) * vShare.z; if (vShare.w > 0.0) bump += bumpAt(vLaidB.zw) * vShare.w;
        vec2 b = vec2(bump.x * bump.z, bump.y) * 2.0 - 1.0; float isTop = dot(vTop, vShare);
        vec3 x = mix(vec3(up.z, 0.0, -up.x), vec3(-up.y, up.x, 0.0), isTop), y = mix(vec3(0.0, 1.0, 0.0), vec3(0.0, -up.z, up.y), isTop);
        vec3 n = normalize(x * b.x + y * b.y + up * sqrt(clamp(1.0 - dot(b, b), 0.0, 1.0))), m = mix(up, n, 0.25), r = reflect(-v, m);
        float open = openAt(vAt + up * 6.0), lit = sunShadow(vAt), far = clamp((dist - 580.0) * 0.05, 0.0, 1.0);
        vec3 body = (fromCube(cubeIn, n) + fromCube(cubeSky, n) * open + flatIn + flatSky * open + sunLight * lit) * colour;
        vec3 sky = textureLod(envMap, r, 0.0).rgb * mix(gradLow, gradTop, clamp(r.y * 1.588235, 0.0, 1.0)) * open;
        float share = (clamp(0.78 - 2.5 * abs(dot(m, v)), 0.0, 1.0) + 0.3) * mirror, all = 1.0; vec3 c;
        #ifdef FULL
        // Seen through it: what is there in the picture, a little aside where that is behind the water too, going over into the water's own colour.
        highp vec2 p = gl_FragCoord.xy / screen, q = p + vec2(n.x, -n.z) * 0.05; highp float w = vAway, there = away(p), aside = away(q); float k = clamp(aside - w, 0.0, 1.0);
        float full = clamp(clamp((mix(there, aside, k) - w) * thick.x + thick.y, 0.0, 1.0) + clamp(w * 0.004 - 1.0, 0.0, 1.0), 0.0, 1.0);
        vec3 base = mix(mix(seenAt(p), seenAt(q), k), body, full);
        // Mirrored in it: along the way it throws a look back, as far each time as the picture is deep there.
        highp vec4 from = vec4(p * w, 0.0, w), way = projectionMatrix * (viewMatrix * vec4(r, 0.0)); way.xy = (way.xy + way.w) * 0.5; highp float gone = 1.0, reach = 0.2 * w;
        for (int i = 0; i < 7; i++) { highp vec4 a = from + way * gone; gone += clamp(away(a.xy / a.w) - a.w, -reach, reach); }
        highp vec4 a = from + way * gone; highp vec2 e = a.xy / a.w;
        float found = step(0.0, way.w) * step(abs(e.y - 0.5), 0.5) * step(abs(e.x - 0.5), 0.55) * step(abs(away(e) - a.w), 10.0) * clamp(3.9 - 0.008 * max(w, a.w), 0.0, 1.0);
        c = mix(base, body, far); sky = mix(mix(sky, seenAt(e), found), sky, far); share *= vEdge;
        float rough = 0.089 + 0.911 * bump.z; vec3 soft = vec3(0.0), hard = vec3(0.0), f; lampsOn(n, v, vAt, vec3(0.02), rough, 1.0, 1.0, soft, hard); hard *= 1.0 - far;
        float nl = dot(n, sunWay) * lit; if (nl > 0.0) hard += glint(n, sunWay, v, vec3(0.02), rough, f) * sunLight * clamp(nl, 0.0, 1.0);
        c = mix(c, sky + lampsHere * 0.1, share) + hard * clamp(1.0 - dist * 0.00083333, 0.0, 1.0);
        #else
        c = mix(body, sky, share); all = 1.0 - (1.0 - thick.z) * (1.0 - clamp(dist * 0.004, 0.0, 1.0));
        #endif
        gl_FragColor = vec4(stored(throughAir(c, v, dist)), all);
      }`;
    // Phones get the cheaper kind, as they do of Roblox: nothing of the picture itself in it.
    const make = (full) => new THREE.ShaderMaterial({ uniforms: this.uniforms, defines: full ? { FULL: "" } : {}, transparent: true, depthWrite: full, side: THREE.DoubleSide, vertexShader, fragmentShader });
    this.plain = make(false); this.material = phone ? this.plain : make(true);
    if (this.asked && had < this.side) { this.asked = false; this.wanted(); }
  }
  /** Before a block of it is drawn: the first in a picture has the picture so far kept. */
  before(renderer) {
    const { finish, uniforms: u } = this; this.gl = renderer.getContext(); if (!finish || this.seen === renderer.info.render.frame) return;
    this.seen = renderer.info.render.frame;
    if (finish.soFar()) { u.pic.value = finish.scene.texture; u.depth.value = finish.scene.depthTexture; u.lens.value.copy(finish.u.lens.value); u.screen.value.copy(finish.u.screen.value); }
  }
  settings(p) {
    const u = this.uniforms, clear = Math.min(1, Math.max(0, p.WaterTransparency ?? 0.3));
    if (p.WaterColor) u.colour.value.set(...p.WaterColor.map((c) => c * c));
    u.thick.value.set(clear && 0.0005, 1 - clear, 1 - 0.55 * clear);
    const high = Math.min(1, p.WaterWaveSize ?? 0.15); u.wave.value.z = high; u.wave.value.x = 0.07392 / Math.sqrt(Math.max(0.01, high)); // (lower waves are shorter)
     u.mirror.value = Math.min(1, Math.max(0, p.WaterReflectance ?? 1)); this.speed = p.WaterWaveSpeed ?? 10;
  }
  step(dt) {
    this.clock += dt * this.speed;
    const page = this.clock * 1.2 % PAGES, i = Math.floor(page); this.uniforms.page.value.set(i, (i + 1) % PAGES, page - i);
    const wave = this.uniforms.wave.value; wave.y = (wave.y + dt * this.speed * wave.x) % (Math.PI * 2);
  }
  /** The first water there is brings the pictures. */
  async wanted() {
    if (this.asked) return; this.asked = true; const SIDE = this.side;
    try {
      // Two sheets of five by five, each number a grey picture of its own (right, up, and in the small ones how rough): the full size, and all smaller ones as Roblox made them.
      const sheet = async (name) => {
        const response = await fetch(`/lite/fx/${name}.webp`); if (!response.ok) throw new Error(`${name}.webp: ${response.status}`);
        const image = await createImageBitmap(await response.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" }), canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
        const c = canvas.getContext("2d", { willReadFrequently: true }); c.drawImage(image, 0, 0); image.close(); return { c, canvas };
      };
      const sizes = Array.from({ length: Math.log2(SIDE) + 1 }, (_, i) => new Uint8Array((SIDE >> i) ** 2 * 4 * PAGES).fill(255));
      for (const big of SIDE === 256 ? [true, false] : [false]) {
        const { c, canvas } = await sheet(big ? "water-big" : "water-small"), wide = big ? 256 : 192, high = big ? 256 : 128;
        for (let side = big ? 256 : 128; side >= (big ? 256 : 1); side >>= 1) {
          const to = sizes[Math.log2(SIDE / side)], [x, y] = side < 128 ? [128, 128 - side * 2] : [0, 0];
          for (let i = 0; i < PAGES; i++) for (let k = 0; k < 3; k++) {
            const at = i * side * side * 4 + k; if (big && k === 2) { for (let j = 0; j < side * side; j++) to[at + j * 4] = 41; continue; }
            const from = c.getImageData((k * 5 + i % 5) * wide + x, Math.floor(i / 5) * high + y, side, side).data; for (let j = 0; j < side * side; j++) to[at + j * 4] = from[j * 4];
          }
        }
        canvas.width = canvas.height = 0;
      }
      const t = new THREE.DataArrayTexture(sizes[0], SIDE, SIDE, PAGES);
      t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
      t.onUpdate = () => { // (still bound: the smaller sizes three.js has just made give way to Roblox's own)
        const { gl } = this; for (let i = 1; i < sizes.length; i++) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, 0, SIDE >> i, SIDE >> i, PAGES, gl.RGBA, gl.UNSIGNED_BYTE, sizes[i]);
        t.image.data = null; t.onUpdate = null;
      };
      stats.textureBytes += sizes[0].length * 4 / 3;
      if (SIDE !== this.side) return; // (other ones are wanted by now)
      if (this.uniforms.bumps.value !== flat) this.uniforms.bumps.value.dispose();
      this.uniforms.bumps.value = t;
    } catch (error) { console.warn(String(error.message ?? error)); }
  }
}
