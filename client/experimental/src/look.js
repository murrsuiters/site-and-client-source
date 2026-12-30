// What things are made of: Roblox's own material textures, put with its light
// (light.js) into three.js's plain Lambert shader (dress); the place's lamps,
// its sky and its colour correction.
import * as THREE from "three";
import { cutting } from "./cut.js";
import { bending } from "./skin.js";
import { low, phone } from "./quality.js";
import { urlOf, stats, madeTexture, remake } from "./assets.js";
import { U, L, LIGHT, LAMPS, DARK_FAR, SHADED, Surroundings } from "./light.js";

let room = 16; // how many materials there is room for now (grow)
const GROUND_ROWS = 23 * 3, ROOM = 128;
const sizes = () => [phone ? 256 : 512, low ? 64 : phone ? 256 : 512];
let [SIZE, BUMP] = sizes(); // (of the pictures, and of their bumps)

const array = (size) => {
  const t = new THREE.DataArrayTexture(null, size, size, room);
  t.format = THREE.RGBAFormat;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = phone ? 2 : 8;
  t.source.dataReady = false; // room only: each layer is put in later
  t.needsUpdate = true;
  return t;
};
// Shared by every material's shader.
const shared = {
  ...U,
  surfaces: { value: array(SIZE) }, bumps: { value: array(BUMP) }, // colour; and normal (r, g), roughness (b), 1 - metal (a)
  noise: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) }, // (still: until the picture is here)
// A table of numbers. A row for each of terrain's materials (lay), then one for each layer: studs its picture covers (0: not here yet), how big it is
  // far away (1: the same; 2: the same, and all of it takes the part's colour), whether it has bumps (2: and no metal but how high its grain stands,
  // 3: nor that, but embers), how fast the noise that hides its repeats goes (0: it doesn't).
  laid: { value: new THREE.DataTexture(new Float32Array((GROUND_ROWS + ROOM) * 3 * 4), 3, GROUND_ROWS + ROOM, THREE.RGBAFormat, THREE.FloatType) }
};
shared.noise.value.needsUpdate = true;

const COMMON = () => /* glsl */`#include <common>
${LIGHT()}
#ifdef LIT
float metal = 0.0, rough = 0.4, ember = 0.0, away = 0.0; // ember: light of its own, times its colour; away: how far from the eye
#endif
#ifdef SURFACED
uniform mediump sampler2DArray surfaces; uniform mediump sampler2DArray bumps; uniform sampler2D noise;
uniform highp sampler2D laid;
#define LAYER(at) texelFetch(laid, ivec2(0, ${GROUND_ROWS} + at), 0)
varying highp vec3 vSpot;
vec2 bump = vec2(0.0); vec2 bumpQ = vec2(0.0);
// A layer's picture over a colour (q: studs, up is up; start: where the part's pictures start, in tiles); its normal, roughness and metal in b. As Roblox's shaders do it, so that the pictures don't show
// as tiles: most are slid by one of eight amounts, picked by a slow noise, and go over into the next where the noise does; some go over into a bigger
// copy of themselves up to 120 studs away.
vec3 surfaceOf(int layer, vec2 q, vec2 start, vec2 dx, vec2 dy, vec3 base, out vec4 b) {
  vec4 l = LAYER(layer); vec2 turn = vec2(1.0, -1.0) / l.x; q *= turn; q += start * texelFetch(laid, ivec2(1, ${GROUND_ROWS} + layer), 0).x; dx *= turn; dy *= turn; float to = 0.0; vec3 one = vec3(q, float(layer)), two = one;
  ${low ? "" : `if (l.w > 0.0) { float n = textureGrad(noise, q * l.w, dx * l.w, dy * l.w).r * 8.0; to = fract(n); n -= to; one.xy += sin(vec2(3.0, 7.0) * n); two.xy += sin(vec2(3.0, 7.0) * (n + 1.0)); }`}
${low ? /* glsl */`
  // (Low Graphics: one look at the picture, no bumps; embers still glow)
  b = vec4(0.0, 0.0, 0.8, 0.0); if (l.z > 2.5) ember = 2.0 * (1.0 - textureGrad(bumps, one, dx, dy).w);
  vec4 only = textureGrad(surfaces, one, dx, dy); return only.rgb * mix(vec3(1.0), base, l.y > 1.0 ? 1.0 : only.a);
}` : /* glsl */`
  vec4 t = textureGrad(surfaces, one, dx, dy); b = l.z > 0.0 ? textureGrad(bumps, one, dx, dy) : vec4(0.5, 0.5, 0.8, 1.0);
  if (to > 0.0) { t = mix(t, textureGrad(surfaces, two, dx, dy), to); if (l.z > 0.0) b = mix(b, textureGrad(bumps, two, dx, dy), to); }
  else if (l.y < 1.0) t = mix(t, textureGrad(surfaces, vec3(q * l.y, one.z), dx * l.y, dy * l.y), min(1.0, away / 120.0));
  b = vec4(b.xy * 2.0 - 1.0, b.z, 1.0 - b.w); if (l.z == 0.0) b.xy = vec2(0.0);
  if (l.z > 1.5) { if (l.z > 2.5) ember = 2.0 * b.w; b.w = 0.0; }
  return t.rgb * mix(vec3(1.0), base, l.y > 1.0 ? 1.0 : t.a);
}`}
#endif
#ifdef FINE
uniform sampler2D fine; vec2 bump = vec2(0.0);
#endif
#if defined(SURFACED) || defined(FINE)
vec3 bumped(vec3 n, vec3 at, vec2 q, vec2 b) {
  vec3 px = dFdx(at), py = dFdy(at); vec2 qx = dFdx(q), qy = dFdy(q);
  vec3 a = cross(py, n), c = cross(n, px);
  vec3 t = a * qx.x + c * qy.x, u = a * qx.y + c * qy.y;
  float s = max(dot(t, t), dot(u, u));
  if (s < 1e-20) return n;
  s = inversesqrt(s) * (gl_FrontFacing ? 1.0 : -1.0);
  return normalize((t * b.x + u * b.y) * s + n * sqrt(max(0.0, 1.0 - dot(b, b))));
}
#endif`;
const PART_COLOUR = /* glsl */`#include <color_fragment>
int layer = int(vKind + 0.5) - 1; gleam = clamp(-vKind, 0.0, 1.0); if (vKind > 0.1 && layer < 0) rough = 0.6; // (below 0: no picture, and its Reflectance)
if (layer >= 0 && LAYER(layer).x > 0.0) {
  away = length(vViewPosition); vec2 q = vTile.xy, qx = dFdx(q), qy = dFdy(q); vec4 b;
  if (vTile.z < 1.5) {
    // A mesh: each triangle's picture lies along the mesh's own axes, from where they start, on the side that it faces most.
    vec3 sx = dFdx(vSpot), sy = dFdy(vSpot), face = cross(sx, sy) * vStretch * vec3(1.0, 0.995, 1.003), a = abs(face); if (!gl_FrontFacing) face = -face;
    int side = a.y > a.x && a.y > a.z ? 1 : a.x > a.z ? 0 : 2; float turned = (side == 0 ? -face.x : side == 1 ? -face.y : face.z) < 0.0 ? -1.0 : 1.0;
    #define FLAT(v) (side == 1 ? vec2(v.x * turned, v.z) : side == 0 ? vec2(v.z * turned, v.y) : vec2(v.x * turned, v.y))
    q = FLAT(vSpot); qx = FLAT(sx); qy = FLAT(sy);
  }
  diffuseColor.rgb = surfaceOf(layer, q, vMove, qx, qy, diffuseColor.rgb, b); bump = b.xy; rough = b.z; metal = b.w; bumpQ = q;
}`;
// Where a shape's picture starts, and which of its sizes the picture counts along (Roblox's own table): a shape says for each corner how far along it
// is, 0 to 1 from the left and from the top, and which row of the table that is of (aTiled; its last number is 2 where a shape has any).
const TILED_AS = /* glsl */`
attribute vec4 aTiled; varying highp vec3 vTile; flat varying vec3 vStretch;
const vec3 ALONG[16] = vec3[16](vec3(0.0, 0.0, 1.0), vec3(1.0, 0.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), vec3(1.0, 0.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), vec3(0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0));
const vec3 UP[16] = vec3[16](vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0), vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, 1.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, 1.0));
vec3 tiled(vec3 size) {
  int row = int(aTiled.z + 0.5); vec2 run = vec2(dot(size, ALONG[row]), dot(size, UP[row]));
  if (row == 6 || row == 7) run.y = length(size.yz) * 0.70710678; else if (row == 8) run.y = length(size.xy) * 0.70710678; // (up a slope)
  return vec3(aTiled.xy * run * vec2(1.0, -1.0), aTiled.w);
}`;
// Terrain, as Roblox draws it: every corner of a triangle has a material (and whether it is its top, its side or its underside), one of 18 ways that its
// picture is laid and a number that slides and turns it; the three go over into one another, where they differ by how high their grain stands. A face
// here has four corners of its own, and all of them know all four (aOf: rows of the table "laid", aWay, aRoll).
export const WAYS_LAID = /* glsl */`
const vec3 ACROSS[18] = vec3[18](vec3(0.0, 0.0, -1.0), vec3(0.0, 0.0, 1.0), vec3(1.0, 0.0, 0.0), vec3(-1.0, 0.0, 0.0), vec3(0.7, 0.0, -0.7), vec3(-0.7, 0.0, -0.7), vec3(0.7, 0.0, 0.7), vec3(-0.7, 0.0, 0.7), vec3(-1.0, 0.0, 0.0), vec3(-0.7, 0.7, 0.0), vec3(-0.7, -0.7, 0.0), vec3(-1.0, 0.0, 0.0), vec3(-1.0, 0.0, 0.0), vec3(-1.0, 0.0, 0.0), vec3(-0.7, -0.7, 0.0), vec3(-0.7, 0.7, 0.0), vec3(-1.0, 0.0, 0.0), vec3(-1.0, 0.0, 0.0));
const vec3 DOWN[18] = vec3[18](vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, 0.0, -1.0), vec3(0.0, 0.0, -1.0), vec3(0.0, 0.0, -1.0), vec3(0.0, 0.7, -0.7), vec3(0.0, -0.7, -0.7), vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 0.7, 0.7), vec3(0.0, -0.7, 0.7));`;
const LAID_AT = /* glsl */`${WAYS_LAID}
attribute vec4 aOf; attribute vec4 aWay; attribute vec4 aRoll; uniform highp sampler2D laid;
varying highp vec4 vLaidA; varying highp vec4 vLaidB; centroid varying vec4 vShare; flat varying vec4 vOf; flat varying vec4 vTop;
vec2 laidAt(vec3 p, float of, float way, float roll) {
  vec4 t = texelFetch(laid, ivec2(0, int(of)), 0); vec2 q = vec2(dot(p, ACROSS[int(way)]), dot(p, DOWN[int(way)])) * t.x; float a = (roll / 128.0 - 1.0) * t.z;
  return q * sqrt(1.0 - a * a) + q.yx * vec2(a, -a) + fract(vec2(roll, floor(roll * 2.665144205)) * t.y);
}`;
const TERRAIN_COLOUR = () => /* glsl */`#include <color_fragment>
vec3 lean = vec3(0.0, 0.0, 1.0); float isTop = 0.0;
{
  highp vec4 ax = dFdx(vLaidA), ay = dFdy(vLaidA), bx = dFdx(vLaidB), by = dFdy(vLaidB);
  vec4 t[4], b[4]; vec4 share = vShare, high = vec4(0.0), alike = vec4(-19.0), soft = vec4(1.0);
  for (int i = 0; i < 4; i++) {
    t[i] = b[i] = vec4(0.0);
    if (vShare[i] <= 0.0) continue;
    int row = int(vOf[i] + 0.5); highp vec4 l = texelFetch(laid, ivec2(0, row), 0); vec4 m = texelFetch(laid, ivec2(1, row), 0); vec3 own = texelFetch(laid, ivec2(2, row), 0).rgb;
    for (int j = 0; j < 4; j++) if (j != i && vShare[j] > 0.0 && abs(vOf[i] - vOf[j]) < 0.5) alike[i] = 1.0;
    b[i] = vec4(0.5, 0.5, 0.8, 1.0); t[i] = vec4(own, 1.0);
    if (l.x > 0.0) {
      highp vec3 q = vec3(i < 2 ? (i == 0 ? vLaidA.xy : vLaidA.zw) : i == 2 ? vLaidB.xy : vLaidB.zw, l.w);
      vec2 dx = i < 2 ? (i == 0 ? ax.xy : ax.zw) : i == 2 ? bx.xy : bx.zw, dy = i < 2 ? (i == 0 ? ay.xy : ay.zw) : i == 2 ? by.xy : by.zw;
      t[i] = textureGrad(surfaces, q, dx, dy); t[i].rgb *= mix(vec3(1.0), own, t[i].a); if (m.w > ${low ? "2.5" : "0.0"}) b[i] = textureGrad(bumps, q, dx, dy);
    }
    if (m.w > 2.5) ember += 2.0 * vShare[i] * (1.0 - b[i].w);
    high[i] = clamp((m.w > 1.5 && m.w < 2.5 ? b[i].w : 1.0) * m.x + m.y, 0.0, 1.0); soft[i] = m.z;
  }
  float same = dot(alike, vShare);
  if (same < 1.0) {
    float k = dot(soft, vShare); vec4 h = share * high, other = vec4(max(h.y, max(h.z, h.w)), max(h.x, max(h.z, h.w)), max(h.x, max(h.y, h.w)), max(h.x, max(h.y, h.z)));
    vec4 c = clamp((h - other + 0.5 * k) / k, 0.0, 1.0) * step(1e-6, share); float all = dot(c, vec4(1.0));
    if (all > 0.0) share = mix(c / all, share, clamp(sqrt(max(dot(ax.xy, ax.xy), dot(ay.xy, ay.xy))) * 7.0 + clamp(same, 0.0, 1.0), 0.0, 1.0));
  }
  vec3 c = vec3(0.0); vec4 g = vec4(0.0); for (int i = 0; i < 4; i++) { c += t[i].rgb * share[i]; g += b[i] * share[i]; }
  diffuseColor.rgb = c; rough = g.z; isTop = dot(vTop, share);
  vec2 d = g.xy * 2.0 - 1.0; lean = normalize((vec3(d, sqrt(clamp(1.0 - dot(d, d), 0.0, 1.0))) - vec3(0.0, 0.0, 1.0)) * inversesqrt(dot(share, share)) + vec3(0.0, 0.0, 1.0));
}`;
const TERRAIN_BUMP = /* glsl */`#include <normal_fragment_maps>
{ vec3 n = normalize(vFace), x = mix(vec3(n.z, 0.0, -n.x), vec3(-n.y, n.x, 0.0), isTop), y = mix(vec3(0.0, 1.0, 0.0), vec3(0.0, -n.z, n.y), isTop); normal = normalize((viewMatrix * vec4(x * lean.x + y * lean.y + n * lean.z, 0.0)).xyz); }`;
// A SurfaceAppearance's own bumps, roughness and metal (fineOf), on the picture's own place.
const FINE_COLOUR = /* glsl */`#include <color_fragment>
{ vec4 b = texture2D(fine, vMapUv); bump = b.xy * 2.0 - 1.0; rough = b.z; metal = 1.0 - b.w; }`;
const BUMP_IT = (q) => low ? "#include <normal_fragment_maps>" : `#include <normal_fragment_maps>\nbump *= clamp(1.0 - length(vViewPosition) * 0.00083333, 0.0, 1.0);\nif (dot(bump, bump) > 1e-5) normal = bumped(normal, -vViewPosition, ${q}, bump);`;
// In place of three's own light: Roblox's, kept as sqrt(light / 4) for the last pass (light.js, Finish).
const LIT = /* glsl */`{
  vec3 toEye = (vec4(vViewPosition, 0.0) * viewMatrix).xyz; float dist = length(toEye); toEye /= dist;
  vec3 c = lightOn(diffuseColor.rgb, normalize((vec4(normal, 0.0) * viewMatrix).xyz), toEye, cameraPosition - toEye * dist, dist, metal, rough, vec3(ember));
  c = throughAir(c, toEye, dist); gl_FragColor = vec4(stored(c), diffuseColor.a);
#if !defined(THROUGH) && !defined(LATE)
  if (shadeOn.z > 0.5) gl_FragColor.a = heldBack(c); // (for the shade in corners)
#endif
}`;
const GLASSY = /* glsl */`{
  vec3 toEye = (vec4(vViewPosition, 0.0) * viewMatrix).xyz; float dist = length(toEye); toEye /= dist;
  vec4 c = glassOn(diffuseColor.rgb, diffuseColor.a, normalize((vec4(normal, 0.0) * viewMatrix).xyz), toEye, cameraPosition - toEye * dist, dist);
  gl_FragColor = vec4(stored(c.rgb), c.a);
}`;
// What glass does to the picture behind it, before anything of the glass itself is drawn: its colour, the less so the clearer it is. (At its best
// quality Roblox tints the light, before the square root that the picture is stored with.)
const TINT = /* glsl */`{ gl_FragColor = vec4(sqrt(mix(vec3(1.0), diffuseColor.rgb, clamp(diffuseColor.a * 2.0, 0.0, 1.0))), 1.0); }`;
// ForceField: a glow of its colour along its edges, seen from the side.
const FORCE = /* glsl */`{
  float k = 1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))) * 2.0, 0.0, 1.0);
  gl_FragColor = vec4(stored(diffuseColor.rgb * diffuseColor.rgb), diffuseColor.a * k * k);
}`;
// Neon: four times its colour (1.35 times as bright) to the fourth power, as light; the air in front of it dims it.
const GLOW = /* glsl */`{
  vec3 c = diffuseColor.rgb * 1.35; c *= c; float dist = length(vGlowAt); highp vec3 toEye = (vec4(vGlowAt / max(dist, 1e-4), 0.0) * viewMatrix).xyz;
  gl_FragColor = vec4(stored(throughAir(4.0 * c * c, toEye, dist)), diffuseColor.a);
}`;

const dressed = new Set();
/** Low Graphics went on or off: every material's shader is made anew, when it is next drawn. */
export function redress() { for (const m of dressed) { if (m.userData.holed) holed(m); m.needsUpdate = true; } }
/** A picture that cuts its shape out: its edges as see-through as it says, where a pixel has several samples. (LATE: light.js, SHADE_AT) */
export function holed(m) { m.userData.holed = true; m.alphaToCoverage = !low; if (low) delete m.defines.LATE; else m.defines.LATE = ""; }

/**
 * Adds the look to a material. surfaces: null, "parts" (aKind: layer + 1 per
 * part) or "terrain" (groundOf).
 * as: "glass", "tint" (what it does to the picture behind it) or "force" (ForceField) instead of a lit surface.
 */
export function dress(m, surfaces = null, { more = null, key = "", uniforms = null, fine = null, as = "" } = {}) {
  const lit = !m.isMeshBasicMaterial;
  m.defines = { ...m.defines, ...(lit ? { LIT: "" } : {}), ...(surfaces && lit ? { SURFACED: "" } : {}), ...(fine && lit ? { FINE: "" } : {}), ...(m.transparent ? { THROUGH: "" } : {}) };
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, uniforms);
    if (fine) s.uniforms.fine = { get value() { return fine.t ?? SMOOTH; } }; // (it may come later than the part)
    let v = s.vertexShader, f = s.fragmentShader;
    f = f.replace("#include <common>", COMMON()).replace("#include <opaque_fragment>", as ? { glass: GLASSY, tint: TINT, force: FORCE }[as] : lit ? LIT : GLOW);
    for (const gone of ["lights_lambert_fragment", "lights_fragment_begin", "lights_fragment_maps", "lights_fragment_end", "tonemapping_fragment", "colorspace_fragment", "fog_fragment"]) f = f.replace(`#include <${gone}>`, "");
    if (!lit) {
      v = v.replace("#include <common>", "#include <common>\nvarying highp vec3 vGlowAt;").replace("#include <project_vertex>", "#include <project_vertex>\nvGlowAt = -mvPosition.xyz;");
      f = f.replace("void main() {", "varying highp vec3 vGlowAt;\nvoid main() {");
    }
    if (surfaces && lit) {
      const parts = surfaces === "parts";
      v = v.replace("#include <common>", `#include <common>\nvarying highp vec3 vSpot;\n${parts ? `attribute vec3 aKind; varying float vKind; flat varying highp vec2 vMove;${TILED_AS}` : `varying vec3 vFace;${LAID_AT}`}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${parts
          ? "vKind = aKind.x; vMove = aKind.yz; vStretch = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); vSpot = position * vStretch; vTile = tiled(vStretch);"
          : `vFace = normal; vSpot = (modelMatrix * vec4(position, 1.0)).xyz; int corner = gl_VertexID & 3; vShare = vec4(corner == 0, corner == 1, corner == 2, corner == 3); vOf = aOf; vTop = step(vec4(7.5), aWay);
            vLaidA = vec4(laidAt(vSpot, aOf.x, aWay.x, aRoll.x), laidAt(vSpot, aOf.y, aWay.y, aRoll.y)); vLaidB = vec4(laidAt(vSpot, aOf.z, aWay.z, aRoll.z), laidAt(vSpot, aOf.w, aWay.w, aRoll.w));`}`);
      f = f.replace("#include <map_pars_fragment>", `#include <map_pars_fragment>\n${parts ? "varying float vKind; flat varying highp vec2 vMove; varying highp vec3 vTile; flat varying vec3 vStretch;" : "varying vec3 vFace; varying highp vec4 vLaidA; varying highp vec4 vLaidB; centroid varying vec4 vShare; flat varying vec4 vOf; flat varying vec4 vTop;"}`)
        .replace("#include <color_fragment>", parts ? PART_COLOUR : TERRAIN_COLOUR())
        .replace("#include <normal_fragment_maps>", parts ? BUMP_IT("bumpQ") : low ? "#include <normal_fragment_maps>" : TERRAIN_BUMP);
    }
    if (fine && lit) f = f.replace("#include <color_fragment>", FINE_COLOUR).replace("#include <normal_fragment_maps>", BUMP_IT("vMapUv"));
    s.vertexShader = v; s.fragmentShader = f;
    more?.(s);
  };
  dressed.add(m);
  m.customProgramCacheKey = () => `look${low ? "|low" : ""}|${surfaces}|${key}|${as}|${fine ? 1 : 0}`;
  return m;
}
const shades = new Map();
/** What a mesh is drawn with into the shadow maps. cut: a picture with holes in it; sliced: its parts can be cut through (cut.js); bent: it has bones (skin.js). */
export function shadeOf(cut = null, side = THREE.FrontSide, sliced = false, bent = false) {
  const key = `${cut?.uuid ?? ""}|${side}|${sliced ? 1 : 0}|${bent ? 1 : 0}`;
  let m = shades.get(key);
  if (!m) { m = new THREE.MeshBasicMaterial({ map: cut, alphaTest: cut ? 0.5 : 0, side, colorWrite: false }); if (bent) m = bending(m); shades.set(key, (m = sliced ? cutting(m, bent) : m)); m.userData.early = !cut && !sliced && !bent; } // (early: it also goes into the depth drawn first, light.js)
  return m;
}

// ---- materials ------------------------------------------------------------------
// Enum.Material -> Roblox's texture (client/web/lite/m, made by client/tools/lite-materials.py).
const NAMES = { 512: "Wood", 528: "WoodPlanks", 784: "Marble", 788: "Basalt", 800: "Slate", 804: "CrackedLava", 816: "Concrete", 820: "Limestone", 832: "Granite", 836: "Pavement", 848: "Brick",
  864: "Pebble", 880: "Cobblestone", 896: "Rock", 912: "Sandstone", 1040: "CorrodedMetal", 1056: "DiamondPlate", 1072: "Foil", 1088: "Metal", 1280: "Grass", 1284: "LeafyGrass", 1296: "Sand",
  1312: "Fabric", 1328: "Snow", 1344: "Mud", 1360: "Ground", 1376: "Asphalt", 1392: "Salt", 1536: "Ice", 1552: "Glacier", 2304: "Cardboard", 2305: "Carpet", 2306: "CeramicTiles", 2307: "ClayRoofTiles", 2308: "RoofShingles", 2309: "Leather", 2310: "Plaster", 2311: "Rubber" };
const SIDES = new Set(["Grass", "Slate", "Sand", "Sandstone", "Snow", "Ice", "Glacier", "Limestone", "Asphalt"]);
// Terrain's own numbers (server/gameserver/terrain.mjs MATERIALS).
const GROUND = [null, null, "Grass", "Slate", "Concrete", "Brick", "Sand", "WoodPlanks", "Rock", "Glacier", "Snow", "Sandstone", "Mud", "Basalt", "Ground", "CrackedLava", "Asphalt", "Cobblestone", "Ice",
  "LeafyGrass", "Salt", "Limestone", "Pavement"];
const TILE = 8; // studs, for parts (measured on a brick wall in the full client) and terrain (its table says 0.5 for a 4-stud cell)
const layers = new Map(); // key -> layer
const wanted = new Set(); let tints = []; // terrain's materials that are used; its colours
const own = new Map(); // material name or "base|variant" -> the place's own { color, normal, studs, tint }
let renderer = null;
export function start(r) {
  renderer = r; r.initTexture(shared.surfaces.value); r.initTexture(shared.bumps.value); stats.textureBytes += room * perLayer();
  pictureOf("/lite/m/noise.webp", 32).then((image) => { const t = new THREE.Texture(image); t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.needsUpdate = true; shared.noise.value = t; }, (e) => console.warn(String(e.message ?? e)));
}

const perLayer = () => (SIZE * SIZE + BUMP * BUMP) * 4 * 4 / 3, by = Array.from({ length: ROOM }, () => [0, 0, 0, 0]);
function setLayer(at, ...four) { by[at] = four; const t = shared.laid.value; t.image.data.set(four, (GROUND_ROWS + at) * 12); t.needsUpdate = true; if (wanted.size) lay(); }
/** Room for more materials: bigger arrays, with what the old ones held. */
function grow() {
  const had = room, gl = renderer?.getContext(), of = (t) => renderer.properties.get(t).__webglTexture;
  room = Math.min(ROOM, room + 8);
  for (const [u, size] of [[shared.surfaces, SIZE], [shared.bumps, BUMP]]) {
    const old = u.value, t = (u.value = array(size));
    if (!gl) continue;
    renderer.initTexture(t);
    const was = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f); renderer.state.activeTexture(gl.TEXTURE0); renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, of(t));
    for (let i = 0; i < had; i++) { gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, of(old), 0, i); gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 0, 0, size, size); }
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY); renderer.state.unbindTexture(); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, was); gl.deleteFramebuffer(f);
    old.dispose();
  }
  if (gl) stats.textureBytes += (room - had) * perLayer();
}
function layer(key, source) {
  let e = layers.get(key);
  if (e) return e.at;
  if (layers.size >= ROOM) return -1;
  if (layers.size >= room) grow();
  layers.set(key, (e = { at: layers.size, source }));
  fill(e);
  return e.at;
}
async function pictureOf(url, size) {
  if (url === WHITE) { const c = document.createElement("canvas"); c.width = c.height = size; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, size, size); return createImageBitmap(c); }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return createImageBitmap(await response.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none", resizeWidth: size, resizeHeight: size, resizeQuality: "medium" });
}
/** A material's normal, roughness and metal pictures (any of them may be missing) as one, the way the built-in ones are stored. */
async function putBumps(maps, into, size, at) { // (into: a uniform; the array in it can be another by the time the picture is here)
  const { out } = await bumpsOf(maps, size);
  return () => { const t = new THREE.DataTexture(out, size, size); t.needsUpdate = true; renderer.copyTextureToTexture(t, into.value, null, new THREE.Vector3(0, 0, at)); t.dispose(); };
}
async function bumpsOf({ normal, rough, metal }, size) {
  const out = new Uint8Array(size * size * 4), canvas = document.createElement("canvas"); canvas.width = canvas.height = size;
  for (let i = 0; i < out.length; i += 4) { out[i] = out[i + 1] = 128; out[i + 2] = 204; out[i + 3] = 255; }
  const c = canvas.getContext("2d", { willReadFrequently: true });
  const pictures = await Promise.all([normal, rough, metal].map((url) => (url ? pictureOf(url, size).catch((e) => { console.warn(String(e.message ?? e)); return null; }) : null)));
  pictures.forEach((image, n) => {
    if (!image) return;
    c.clearRect(0, 0, size, size); c.drawImage(image, 0, 0); image.close();
    const from = c.getImageData(0, 0, size, size).data;
    for (let i = 0; i < out.length; i += 4) { if (n === 0) { out[i] = from[i]; out[i + 1] = from[i + 1]; } else if (n === 1) out[i + 2] = from[i]; else out[i + 3] = 255 - from[i]; }
  });
  return { out, whole: [normal, rough, metal].every((url, i) => !url || pictures[i]) };
}
const SMOOTH = new THREE.DataTexture(new Uint8Array([128, 128, 204, 255]), 1, 1); SMOOTH.needsUpdate = true;
/** A SurfaceAppearance's bumps, roughness and metal as one picture's entry (asked for again when some of it doesn't come), or null when it has none. */
export function fineOf(maps, size = phone ? 256 : 512) {
  if (!maps.normal && !maps.rough && !maps.metal) return null;
  const key = `fine|${maps.normal}|${maps.rough}|${maps.metal}`;
  return madeTexture(key, async () => { const { out, whole } = await bumpsOf(maps, size); if (!whole) remake(key); return { width: size, height: size, data: out }; });
}
const WHITE = "white"; // (no picture: the part's own colour)
async function put(url, into, size, at) {
  const image = await pictureOf(url, size);
  return () => {
    const t = new THREE.Texture(image);
    t.flipY = false; t.generateMipmaps = false;
    renderer.copyTextureToTexture(t, into.value, null, new THREE.Vector3(0, 0, at));
    t.dispose(); image.close();
  };
}
async function fill(e) { const now = await load(e, SIZE, BUMP); if (now) now(); }
let refits = 0, refitting = false;
/** Low Graphics went on or off: the pictures in the size they have now. The old ones stay until all of the new ones are here. */
export async function refit() {
  const turn = ++refits, [size, bump] = sizes();
  if (size === SIZE && bump === BUMP) { if (refitting) { refitting = false; for (const e of layers.values()) fill(e); } return; } // (there and back: what was on its way for the other is asked for again)
  refitting = true;
  const got = await Promise.all([...layers.values()].map(async (e) => [e, await load(e, size, bump), e.turn]));
  if (turn !== refits) return;
  const before = room * perLayer(), old = [shared.surfaces.value, shared.bumps.value]; [SIZE, BUMP] = [size, bump]; refitting = false; stats.textureBytes += room * perLayer() - before;
  for (const [u, side] of [[shared.surfaces, SIZE], [shared.bumps, BUMP]]) { u.value = array(side); renderer.initTexture(u.value); u.value.generateMipmaps = false; } // (the smaller sizes once, at the end)
  old.forEach((t) => t.dispose());
  const mine = new Set(); for (const [e, now, was] of got) if (now && e.turn === was) { mine.add(e); now(); }
  const gl = renderer.getContext(); renderer.state.activeTexture(gl.TEXTURE0);
  for (const u of [shared.surfaces, shared.bumps]) { u.value.generateMipmaps = true; renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, renderer.properties.get(u.value).__webglTexture); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
  renderer.state.unbindTexture();
  for (const e of layers.values()) if (!mine.has(e)) fill(e);
}
/** A material's pictures in these sizes: what puts them into the arrays, or nothing when they are wanted otherwise by now. */
async function load(e, size, bump) {
  const { color, normal, rough, metal, studs, far = 1, shift = 0, grain = 1, moved = 0 } = e.source(), turn = (e.turn = (e.turn ?? 0) + 1), at = e.at;
  const [a, b] = await Promise.allSettled([color ? put(color, shared.surfaces, size, at) : null, rough || metal || (normal && !normal.startsWith("/lite/")) ? putBumps({ normal, rough, metal }, shared.bumps, bump, at) : normal ? put(normal, shared.bumps, bump, at) : null]);
  if (turn !== e.turn) return null;
  if (a.status === "rejected") console.warn(String(a.reason?.message ?? a.reason));
  return () => {
    if (size !== SIZE || bump !== BUMP) { fill(e); return; } // (Low Graphics went on or off meanwhile)
    if (!a.value) { setLayer(at, 0, 0, 0, 0); return; }
    a.value(); b.value?.();
    setLayer(at, studs, far, b.value ? grain : 0, shift, moved);
  };
}
// How Roblox hides a material's repeats (read off the engine; those that aren't here are laid as tiles): how fast its noise goes, or how big it is far away.
const SHIFT = { Wood: 0.03, Concrete: 0.03, Slate: 0.03, Limestone: 0.04, Basalt: 0.05, Sandstone: 0.03, Rock: 0.045, CorrodedMetal: 0.03, Mud: 0.03, Sand: 0.03, Grass: 0.02, LeafyGrass: 0.05, Snow: 0.03,
  Ground: 0.05, Asphalt: 0.03, Ice: 0.03, Glacier: 0.03 };
const FAR = { Granite: 0.25, Cobblestone: 0.6, CrackedLava: 0.6, Fabric: 0.6, Salt: 0.6 };
const GRAINY = new Set(GROUND.flatMap((n) => (n ? [n, `${n}Side`] : []))); // (client/tools/lite-materials.py keeps their grain's height)
const builtIn = (name, studs) => ({ color: `/lite/m/${name}.webp`, normal: `/lite/m/${name}-n.webp`, studs, far: FAR[name], shift: SHIFT[name], grain: name === "CrackedLava" ? 3 : GRAINY.has(name) ? 2 : 1, moved: 1 });
// Every part's picture starts somewhere else, so that a row of planks isn't one plank over and over: one of 64 numbers (Roblox's own) each way, times the
// part's three sizes together, in tiles; planks, bricks and the materials from Cardboard to Rubber go by whole tiles. Which numbers a part has is chance (Roblox takes
// them from where the part is in its memory). A place's own materials (MaterialVariants) start at the corner.
const STARTS = [0.8273, 0.5265, 0.9163, 0.2254, 0.9697, 0.0695, 0.4239, 0.795, 0.6293, 0.7071, 0.9971, 0.3713, 0.5371, 0.6922, 0.3092, 0.2076, 0.3473, 0.6803, 0.8549, 0.3215, 0.848, 0.8254, 0.6998, 0.3652, 0.3918, 0.9821, 0.9611, 0.8547, 0.8471, 0.428, 0.9017, 0.7058, 0.2305, 0.3675, 0.3244, 0.7976, 0.0485, 0.2453, 0.8051, 0.4849, 0.7407, 0.375, 0.7925, 0.2757, 0.9159, 0.3762, 0.6259, 0.6489, 0.2135, 0.455, 0.1722, 0.7346, 0.3394, 0.2809, 0.0532, 0.0019, 0.8267, 0.551, 0.8337, 0.9876, 0.1084, 0.5692, 0.9478, 0.2013];
const wholeTiles = (m) => m === 528 || m === 848 || (m >= 2304 && m < 2312);
export function moveOf(part) {
  const seed = (part.startsAt ??= Math.floor(Math.random() * 4096)), a = seed & 63, b = seed >> 6, s = part.p.size;
  if (wholeTiles(part.p.Material)) return [a, b];
  const all = s[0] + s[1] + s[2]; return [(STARTS[a] - 0.5) * all, (STARTS[b] - 0.5) * all];
}
/** What a part is made of, as the first number of its aKind: 0 is SmoothPlastic, a quarter the rougher Plastic. */
export function kindOf(material, variant) {
  const name = NAMES[material];
  if (variant && own.has(`${material}|${variant}`)) return layer(`${material}|${variant}`, () => own.get(`${material}|${variant}`) ?? {}) + 1;
  return name ? layer(name, () => own.get(name) ?? builtIn(name, TILE)) + 1 : material === 272 ? 0 : 0.25;
}
// Roblox's own numbers (PlatformContent/pc/terrain/materials2022.json) for a material's top, its sides and its underside, or as many as differ: what the
// slide is divided by, how far it turns, how high its grain must stand to show over another (from, to) and how soft the seam is.
const LAID = {
  Grass: [[3.717, 0.5, 0.032, 0.308, 0.603], [5, 0, 0.196, 0.419, 0.611], [2.222, 0, 0.467, 0.552, 0.93]],
  Slate: [[1.292, 0, 0.0, 0.484, 1.0], [2.222, 0, 0.398, 0.738, 0.75], [2.222, 0, 0.446, 0.792, 0.532]], Concrete: [[3.134, 0, 0.121, 0.403, 0.583]],
  Brick: [[1, 0, 0.133, 0.621, 0.263]], Sand: [[3.793, 0, -0.297, 0.798, 0.72], [10, 0, 0.377, 0.744, 0.528]], WoodPlanks: [[1, 0, 0.456, 0.579, 0.06]],
  Rock: [[1.73, 0, -0.096, 0.297, 0.518]], Glacier: [[6, 0, -0.079, 0.409, 0.802], [6, 0, 0.314, 0.595, 0.629], [6, 0, 0.319, 0.829, 0.662]],
  Snow: [[2.73, 0, -0.452, 0.6, 1], [3, 0, 0.382, 0.542, 0.954]], Sandstone: [[7.222, 0, 0.366, 0.6, 0.625], [2.222, 0, 0.212, 0.839, 0.768]],
  Mud: [[1.3, 0, 0.121, 0.787, 0.494]], Basalt: [[1, 0, 0.25, 0.516, 0.347]], Ground: [[2.79, 0, 0.105, 0.644, 0.706]],
  CrackedLava: [[2, 0, 0.552, 0.839, 0.3]], Asphalt: [[2.898, 0, 0.6, 1.059, 0.422], [2.898, 0, -0.004, 0.286, 0.444]],
  Cobblestone: [[1, 0, 0.532, 0.978, 0.233]], Ice: [[3.78, 0, 0.33, 0.552, 0.93], [8, 0, -0.016, 0.532, 0.542]],
  LeafyGrass: [[3.793, 0, 0.01, 0.18, 0.883], [3.71, 0, 0.302, 0.579, 0.611], [3.71, 0, 0.302, 0.579, 0.611]],
  Salt: [[2, 0, 0, 0.808, 0.394], [5, 0, 0.85, 0.915, 0.837]], Limestone: [[6, 0, 0.048, 0.419, 0.785], [6, 0, 0.345, 0.712, 0.523]],
  Pavement: [[1, 0, 0.532, 0.696, 0.504], [6, 0, 0.345, 0.712, 0.523]] };
/** Terrain's material by its number: three rows of the table (its top, side and underside), from number * 3. */
export function groundOf(number) { if (GROUND[number] && !wanted.has(number)) { wanted.add(number); lay(); } return number * 3; }
/** Terrain's colours, by material number ([r, g, b] to 255). */
export function groundTints(colours) { tints = colours; lay(); }
function lay() {
  const to = shared.laid.value;
  for (const m of wanted) {
    const name = GROUND[m], mine = own.has(name), top = layer(name, () => own.get(name) ?? builtIn(name, TILE)), side = SIDES.has(name) && !mine ? layer(`${name}Side`, () => builtIn(`${name}Side`, TILE)) : top;
    for (let k = 0; k < 3; k++) {
      const at = k === 1 ? side : top, l = by[at] ?? [0, 0, 0, 0], [slide, turn, from, up, soft] = LAID[name][k] ?? LAID[name][0], c = tints[m] ?? [128, 128, 128];
      to.image.data.set([l[0] ? 1 / l[0] : 0, 1 / slide, turn, at, 1 / (up - from), -from / (up - from), soft, l[2], c[0] / 255, c[1] / 255, c[2] / 255, 1], (m * 3 + k) * 12);
    }
  }
  to.needsUpdate = true;
}
/** They may lie in folders. */
function* variantsIn(i) { for (const c of i?.children ?? []) if (c.className === "MaterialVariant") yield c; else yield* variantsIn(c); }
/** The place's own materials (MaterialService's MaterialVariants). True: parts that name one should be looked at again. */
export function ownMaterials(service) {
  const before = JSON.stringify([...own]);
  own.clear();
  for (const v of variantsIn(service)) {
    const base = v.p.BaseMaterial, name = NAMES[base], it = { color: urlOf(v.p.ColorMapContent ?? v.p.ColorMap), normal: urlOf(v.p.NormalMapContent ?? v.p.NormalMap), far: 2, rough: urlOf(v.p.RoughnessMapContent ?? v.p.RoughnessMap), metal: urlOf(v.p.MetalnessMapContent ?? v.p.MetalnessMap), studs: v.p.StudsPerTile || 10, shift: v.p.MaterialPattern === 1 ? 0.03 : 0 };
    if (!it.color && !it.normal && !it.rough && !it.metal) continue;
    it.color ??= WHITE;
    own.set(`${base}|${v.p.Name}`, it);
    // "WoodPlanksName": which of them stands in for the built-in one everywhere.
    if (name && (service.p[`${name}Name`] ?? name) === v.p.Name) own.set(name, it);
  }
  if (JSON.stringify([...own]) === before) return false;
  for (const e of layers.values()) fill(e);
  return true;
}

// ---- lamps ------------------------------------------------------------------------
const NORMALS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]]; // Enum.NormalId
const V = new THREE.Vector3(), W = new THREE.Vector3(), X = new THREE.Vector3(), SEEN = new THREE.Frustum(), REACH = new THREE.Matrix4();
// How far behind a SurfaceLight's face the point lies that its shadows spread from, so that its cone's edges run past the face's (at least half the face's longer side).
const behind = (i, size) => { if (i.className !== "SurfaceLight") return 0; const f = (i.p.Face ?? 5) % 3; return Math.max(size[(f + 1) % 3], size[(f + 2) % 3]) / 2 / Math.min(1, Math.tan(Math.max(1, i.p.Angle ?? 90) * Math.PI / 360)); };
export class Lamps {
  constructor(frame) { this.frame = frame; this.all = new Set(); this.near = []; this.dark = null; this.shaded = true; } // dark: LampShadows
  static is(i) { return i.className === "PointLight" || i.className === "SpotLight" || i.className === "SurfaceLight"; }
  /** The nearest to the camera, looked for now and then (choose), and where they are now (every frame). */
  update(camera, choose) {
    if (choose) {
      this.near.length = 0;
      for (const i of this.all) {
        if (i.gone) { this.all.delete(i); continue; }
        const p = i.p, range = Math.min(120, p.Range ?? 8);
        if (p.Enabled === false || !(p.Brightness > 0) || !range) continue;
        const holder = i.parent?.className === "Attachment" ? i.parent.parent : i.parent;
        if (!holder?.p.CFrame || !holder.p.size) continue;
        const m = this.frame(holder), e = m.elements, d = Math.hypot(e[12] - camera.position.x, e[13] - camera.position.y, e[14] - camera.position.z), back = behind(i, holder.p.size);
        const ball = new THREE.Sphere(new THREE.Vector3(e[12], e[13], e[14]), range + back);
        if (back) ball.center.addScaledVector(W.set(...NORMALS[p.Face ?? 5]).transformDirection(m), holder.p.size[(p.Face ?? 5) % 3] / 2 - back);
        this.near.push({ i, holder, range, back, d: d - range, far: d, ball });
      }
      this.near.sort((a, b) => a.d - b.d);
      this.near.length = Math.min(this.near.length, phone ? 64 : LAMPS);
      const dark = this.shaded ? this.near.filter((l) => l.i.p.Shadows && l.far < DARK_FAR).sort((a, b) => a.far - b.far) : [];
      SEEN.setFromProjectionMatrix(REACH.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const seen = dark.filter((l) => SEEN.intersectsSphere(l.ball));
      this.dark?.choose([...seen.slice(0, SHADED), ...dark.filter((l) => !seen.includes(l))].map((l) => l.i)); // (as the engine: the others in view shine through walls)
    }
    // (a lamp can go, or its part, between two choices)
    const away = ({ i, holder }) => i.gone || holder.gone || !holder.p.CFrame || (i.parent !== holder && i.parent?.parent !== holder);
    if (this.near.some(away)) this.near = this.near.filter((l) => !away(l));
    this.near.forEach(({ i, holder, range, back }, n) => {
      const p = i.p, m = this.frame(holder), beam = i.className !== "PointLight", c = p.Color ?? [1, 1, 1], face = p.Face ?? 5;
      const at = i.parent === holder ? null : i.parent.p.CFrame;
      V.set(at?.[0] ?? 0, at?.[1] ?? 0, at?.[2] ?? 0);
      L.side[n].set(0, 0, 0, 0); L.up[n].set(0, 0, 0, 0);
      if (beam) {
        W.set(...NORMALS[face]);
        if (i.className === "SurfaceLight") {
          const size = holder.p.size, a = (face + 1) % 3, b = (face + 2) % 3;
          V.addScaledVector(W, size[face % 3] / 2);
          for (const [side, axis] of [[L.side, a], [L.up, b]]) { X.set(0, 0, 0).setComponent(axis, 1).transformDirection(m); side[n].set(X.x, X.y, X.z, size[axis] / 2); }
        }
        W.transformDirection(m);
      }
      V.applyMatrix4(m);
      L.at[n].set(V.x, V.y, V.z, range);
      L.way[n].set(W.x, W.y, W.z, beam ? Math.max(1e-4, Math.cos(Math.min(179, p.Angle ?? 90) * Math.PI / 360)) : 0);
      L.light[n].set(...c.map((v) => v * v * p.Brightness), back);
      this.dark?.place(n, i, V, W, L.way[n].w, range, back);
    });
    L.count = this.near.length; L.laid(camera.position);
  }
}

// ---- colour correction ---------------------------------------------------------------
/** The place's ColorCorrectionEffects as one change to every colour, for the last pass. */
export function grade(lighting, finish, own = false, camera = null) {
  const by = new THREE.Matrix3(), add = new THREE.Vector3();
  for (const e of lighting?.children ?? []) {
    if (e.className !== "ColorCorrectionEffect" || e.p.Enabled === false) continue;
    const { Brightness: b = 0, Contrast: c = 0, Saturation: s = 0, TintColor: t = [1, 1, 1] } = e.p;
    // Saturation, contrast around the middle grey, brightness, then the tint (read off the engine's own matrix).
    const k = 1 + c, z = 1 + s, r = [0.34, 0.55, 0.11].map((v) => v * (1 - z));
    const m = new THREE.Matrix3().set(t[0], 0, 0, 0, t[1], 0, 0, 0, t[2]).multiply(new THREE.Matrix3().set(r[0] + z, r[1], r[2], r[0], r[1] + z, r[2], r[0], r[1], r[2] + z)).multiplyScalar(k);
    by.premultiply(m);
    add.applyMatrix3(m).add(V.set(...t).multiplyScalar(0.5 - 0.5 * k + b));
  }
  // Bloom: the place's BloomEffects together, or Roblox's own (its shaders run it with 1, 24 and 2) when it has none, and on phones (own: false).
  const on = (name) => [...(lighting?.children ?? []), ...(camera?.children ?? [])].filter((e) => e.className === name && e.p.Enabled !== false).map((e) => e.p);
  const rays = on("SunRaysEffect"); // (several: their strengths together, up to 1, and the widest)
  finish.blur = Math.max(0, ...on("BlurEffect").map((p) => p.Size ?? 24));
  const lens = on("DepthOfFieldEffect").at(-1), near = lens?.NearIntensity ?? 0.75, far = lens?.FarIntensity ?? 0.1;
  finish.focus = lens && (near > 0 || far > 0) ? { near, far, at: lens.FocusDistance ?? 0.05, clear: lens.InFocusRadius ?? 10 } : null;
  const glows = own ? [...(lighting?.children ?? [])].filter((e) => e.className === "BloomEffect" && e.p.Enabled !== false).map((e) => e.p) : [];
  finish.u.bloom.value.set(glows.length ? glows.reduce((n, p) => n + (p.Intensity ?? 1), 0) : 1, Math.min(...glows.map((p) => p.Threshold ?? 2), glows.length ? 4 : 2)); finish.bloomSize = glows.length ? Math.max(...glows.map((p) => p.Size ?? 24)) : 24;
  finish.u.rayColour.value.set(0.5625, 0.64, 1).multiplyScalar(0.5939);
  finish.u.ray.value.set(Math.min(1, rays.reduce((n, p) => n + (p.Intensity ?? 0.25), 0)), 0.99 - 0.39 * Math.min(1, Math.max(0, ...rays.map((p) => p.Spread ?? 1))), 0, 0);
  finish.u.by.value.copy(by); finish.u.add.value.copy(add);
}

// ---- sky ------------------------------------------------------------------------------
// Roblox's sky: its box squared, under the Atmosphere's haze. tinted: as seen (darker at night); otherwise as the light it gives off.
const SKY = /* glsl */`uniform samplerCube box; uniform float boxed; uniform vec3 tintTop, tintLow, plainTop, plainLow, sunLight, sunWay, hazeColour, hazeCube[6]; uniform vec2 hazeBy; uniform vec4 glare;
vec3 skyLight(vec3 d, bool tinted) {
  vec3 a = abs(d); float y = d.y / max(a.x, max(a.y, a.z));
  vec3 c = boxed > 0.5 ? textureCube(box, vec3(-d.x, d.yz)).rgb : mix(plainLow, plainTop, smoothstep(-0.05, 0.55, d.y));
  if (tinted) c *= mix(tintLow, tintTop, clamp(y, 0.0, 1.0));
  c *= c;
  if (hazeBy.x < 0.0 || glare.w > 0.0) {
    float t = exp2(hazeBy.x / (0.001 + pow(max(d.y, 1e-5), hazeBy.y + 1e-9))); vec3 q = d * d;
    vec3 h = (d.x < 0.0 ? hazeCube[1] : hazeCube[0]) * q.x + (d.y < 0.0 ? hazeCube[3] : hazeCube[2]) * q.y + (d.z < 0.0 ? hazeCube[5] : hazeCube[4]) * q.z;
    h = h * hazeColour + sunLight * clamp(pow(vec3(0.5 + 0.5 * dot(d, sunWay)), glare.xyz + 1e-9) * (1.0 - t), 0.0, 1.0) * glare.w;
    c = mix(h, c, clamp(t, 0.0, 1.0));
  }
  return c;
}`;
export class Sky {
  constructor(scene, renderer) {
    const none = new THREE.CubeTexture();
    this.uniforms = { box: { value: none }, boxed: { value: 0 }, tintTop: { value: new THREE.Vector3(1, 1, 1) }, tintLow: { value: new THREE.Vector3(1, 1, 1) }, plainTop: { value: new THREE.Vector3(0.24, 0.47, 0.83) }, plainLow: { value: new THREE.Vector3(0.7, 0.8, 0.92) },
      sunLight: U.sunLight, sunWay: U.sunWay, hazeColour: { value: new THREE.Vector3(1, 1, 1) }, hazeCube: { value: Array.from({ length: 6 }, () => new THREE.Vector3()) }, hazeBy: { value: new THREE.Vector2(0, 0) }, glare: { value: new THREE.Vector4(5.4027, 4.8873, 3.9216, 0) } };
    this.around = new Surroundings(renderer, SKY, this.uniforms);
    const seen = { ...this.uniforms, exposure: U.exposure, sun: { value: new THREE.Vector3(0, 1, 0) }, moon: { value: new THREE.Vector3(0, -1, 0) }, sunSize: { value: 0.18 }, moonSize: { value: 0.1 }, sunSeen: { value: 1 }, moonSeen: { value: 0 }, sunPic: { value: null }, moonPic: { value: null }, pics: { value: new THREE.Vector2() } };
    this.seen = seen;
    // Drawn first, at the far end of the depth, and only where nothing that was drawn into the depth first (light.js, depthFirst) is nearer: it would cover the sky there.
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({ side: THREE.BackSide, depthTest: true, depthWrite: false, fog: false, blending: THREE.NoBlending, uniforms: seen,
      vertexShader: "varying vec3 vWay; void main() { vWay = position; vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }",
      fragmentShader: /* glsl */`varying vec3 vWay; ${SKY} uniform float exposure, sunSize, moonSize, sunSeen, moonSeen; uniform vec3 sun, moon; uniform sampler2D sunPic, moonPic; uniform vec2 pics;
        // A body in the sky: its picture, or a soft disc. Drawn over the sky by its alpha.
        vec4 body(vec3 d, vec3 at, float size, sampler2D pic, float has, vec3 plain) {
          if (dot(d, at) < 0.5) return vec4(0.0);
          vec3 r = normalize(cross(vec3(0.0, 0.0, 1.0), at)), u = cross(at, r); vec2 q = vec2(dot(d, r), dot(d, u)) / (size * dot(d, at));
          if (max(abs(q.x), abs(q.y)) > 1.0) return vec4(0.0);
          if (has > 0.5) return texture2D(pic, q * 0.5 + 0.5);
          return vec4(plain, smoothstep(0.55, 0.45, length(q)));
        }
        void main() {
          vec3 d = normalize(vWay); vec3 c = sqrt(clamp(skyLight(d, true) * exposure * 0.25, 0.0, 1.0));
          vec4 a = body(d, sun, sunSize, sunPic, pics.x, vec3(1.0, 0.97, 0.85)), b = body(d, moon, moonSize, moonPic, pics.y, vec3(0.85, 0.88, 0.95));
          c += 0.5 * a.rgb * a.a * sunSeen + 0.5 * b.rgb * b.a * moonSeen; // (they are added to the sky, each at its own brightness)
          gl_FragColor = vec4(c, 1.0);
        }` }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -10; this.mesh.matrixAutoUpdate = false;
    this.stars = new Stars(seen); scene.add(this.mesh, this.stars.mesh);
  }
}

// Roblox's stars: squares two pixels wide in four colours, strewn over the whole sky; one in five, all of them above the horizon, twinkles.
const STAR_COLOURS = [[0.7, 0.8, 1], [0.75, 0.5, 1], [1, 0.8, 0.7], [1, 1, 1]], STEADY = [0.05, 0.129, 0.167, 0.213, 0.263, 0.317, 0.399, 0.477, 0.585, 0.718, 0.96], TWINKLING = [0.209, 0.238, 0.252, 0.276, 0.301, 0.333, 0.365, 0.41, 0.478, 0.567, 0.951];
class Stars {
  constructor(seen) {
    this.count = -1; this.clock = { value: 0 };
    this.mesh = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ depthTest: true, depthWrite: false, fog: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, uniforms: { exposure: seen.exposure, clock: this.clock },
      vertexShader: `attribute vec4 aShine; uniform float clock; flat varying vec4 vShine; // (its colour and brightness; over 1: it twinkles, by itself)
        void main() { vShine = aShine; if (aShine.a > 1.0) { float own = fract(aShine.a * 97.31); vShine.a = (aShine.a - 1.0) * (1.0 + 0.45 * sin(clock * (2.0 + 5.0 * own) + own * 40.0)); }
          vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; gl_PointSize = 2.0; }`,
      fragmentShader: "uniform float exposure; flat varying vec4 vShine; void main() { gl_FragColor = vec4(sqrt(clamp(vShine.rgb * vShine.rgb * exposure * 0.5, 0.0, 1.0)) * vShine.a, 0.0); }" }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -9.5; this.mesh.matrixAutoUpdate = false; this.mesh.visible = false;
  }
  /** `count` of them (0: none, by day). */
  show(count) {
    this.mesh.visible = count > 0; if (!count || count === this.count) return; this.count = count;
    const at = new Float32Array(count * 3), shine = new Float32Array(count * 4), pick = (list) => { const i = Math.random() * (list.length - 1), k = Math.floor(i); return list[k] + (list[k + 1] - list[k]) * (i - k); };
    for (let i = 0; i < count; i++) {
      const lively = i % 5 === 4, y = lively ? Math.random() : Math.random() * 2 - 1, round = Math.random() * Math.PI * 2, r = Math.sqrt(1 - y * y), n = Math.random();
      at.set([Math.cos(round) * r, y, Math.sin(round) * r], i * 3); shine.set([...STAR_COLOURS[n < 0.25 ? 0 : n < 0.45 ? 1 : n < 0.6 ? 2 : 3], lively ? 1 + pick(TWINKLING) : pick(STEADY)], i * 4);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(at, 3)); g.setAttribute("aShine", new THREE.BufferAttribute(shine, 4)); this.mesh.geometry.dispose(); this.mesh.geometry = g;
  }
}
