// Roblox's lighting. The formulas are the ones in its own shaders
// (client/engine/webclient/shaders, "Future") and the numbers are the ones its engine
// gave them, read off while it drew the same place (client/experimental/README.md, "Light").
// Colours are squared for light and rooted for the screen (not sRGB), the
// picture holds sqrt(light / 4) until the last pass, as in Roblox.
import * as THREE from "three";
import { low, phone } from "./quality.js"; // (phone: touch or Low Graphics. What Low Graphics has none of goes by touch alone: it may be switched off later)
import { touch } from "./controls.js";
import { stats } from "./assets.js";

// Lamps: how many may light at once. What each is like is in a picture (a row each), and a map of the ground around the camera says which of them
// reach a square of it, so that every spot looks only at its own few.
export const LAMPS = touch ? 64 : 160;
const SQUARES = 96, SQUARE = 16; let FEW = 0, ROWS = 0; // squares a side, studs a side, lamps a square (the strongest there; GOATED's bar has 21 over one spot, a room full of tubes more than 24)
// Lamps that cast shadows: a place in the shared picture each, for six square views around it, three by two (a spot light: one view), each with a rim of pixels to blur into. Phones have fewer and smaller ones.
// Roblox gives them to the nearest twelve in view and lets the others shine through walls; the places left over here are for lamps that may come into view next.
export const SHADED = touch ? 6 : 12, DARK_FAR = touch ? 120 : 300; // (and how far from the camera, studs)
const DARK = touch ? 6 : 16, ACROSS = touch ? 2 : 4, VIEW = touch ? 192 : 320, RIM = touch ? 2 : 6, NEAR = 0.1, BOARD = [VIEW * 3 * ACROSS, VIEW * 2 * Math.ceil(DARK / ACROSS)];
const V = new THREE.Vector3(), W = new THREE.Vector3(), Q = new THREE.Matrix4();
const vectors = (n) => Array.from({ length: n }, () => new THREE.Vector3());
const white3 = new THREE.Data3DTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, 1);
white3.needsUpdate = true;

// ---- shadows: where each map lies in the shared picture (pixels) --------------------
// Roblox's near three are this size; its last is 2048 a side (here less, over more ground: it starts 200 studs away).
const CASCADES = [{ side: 384, x: 1792, y: 0, blur: 3.43 }, { side: 768, x: 1024, y: 0, blur: 3.2 }, { side: 1024, x: 0, y: 0, blur: 2.18 }, { side: touch ? 1024 : 1536, x: 0, y: 1024, blur: 0.75 }];
const REACH = [17.5, 40.7, 129, touch ? 480 : 900]; // studs along the view that each covers
const MAPS = 4, ATLAS = [2176, touch ? 2048 : 2560];
const ABOVE = 64, BELOW = 3, EVSM = 5.54, HIGHER = 700; // (things up to HIGHER above still cast)

/** Shared by every material. */
export const U = {
  sunLight: { value: new THREE.Vector3() }, backLight: { value: new THREE.Vector3() }, sunWay: { value: new THREE.Vector3(0, 1, 0) }, // (towards it)
  flatIn: { value: new THREE.Vector3() }, flatSky: { value: new THREE.Vector3() }, // Ambient and OutdoorAmbient
  cubeIn: { value: vectors(6) }, cubeSky: { value: vectors(6) }, // light of the surroundings by direction: +x -x +y -y +z -z
  gradTop: { value: new THREE.Vector3(1, 1, 1) }, gradLow: { value: new THREE.Vector3(1, 1, 1) },
  fogBy: { value: new THREE.Vector4(0, 0, 0, 0) }, fogLight: { value: new THREE.Vector3() },
  exposure: { value: 1 }, envSpec: { value: 1 }, viewEnd: { value: 2500 },
  envMap: { value: null },
  shadowOn: { value: 0 }, shadowPic: { value: null }, shadowBy: { value: Array.from({ length: MAPS }, () => new THREE.Matrix4()) }, shadowBall: { value: Array.from({ length: MAPS }, () => new THREE.Vector4()) },
  shadePic: { value: null }, shadeFrom: { value: new THREE.Matrix4() }, shadeOn: { value: new THREE.Vector3() }, // the shade in corners (Finish): how open it is there and how deep, as of the last frame; from where; its size, and 1 while a picture is drawn that gets it afterwards (2: there is one of the last frame)
  roomLight: { value: white3 }, roomAt: { value: new THREE.Vector4(0, 0, 0, 0) }, roomSize: { value: new THREE.Vector3(1, 1, 1) },
  lamps: { value: null }, lampMap: { value: null }, lampCorner: { value: new THREE.Vector2(1e6, 1e6) }, darkPic: { value: null }
};

const fours = () => Array.from({ length: LAMPS }, () => new THREE.Vector4());
/** What the lamps are like, the nearest first (look.js, Lamps, fills it in; laid sends it to the graphics card). */
export const L = {
  count: 0,
  at: fours(), light: fours(), // where, and its range; its colour, and how far behind it the point lies that its shadows spread from
  way: fours(), // where it points and the cosine of its cone's edge (0: everywhere)
  side: fours(), up: fours(), // a SurfaceLight's face: its half axes
  dark: fours(), // where its shadows are in the picture (x < 0: none), the half width of a spot light's view (0: six views), how far it sees
  laid(eye) {
    const rows = U.lamps.value.image.data, map = U.lampMap.value.image.data, was = LAID.rows, now = LAID.now;
    [this.at, this.light, this.way, this.side, this.up, this.dark].forEach((list, k) => { for (let i = 0; i < this.count; i++) list[i].toArray(rows, (i * 6 + k) * 4); });
    const n = this.count * 24; let same = LAID.n === n; for (let i = 0; same && i < n; i++) if (rows[i] !== was[i]) same = false;
    const x0 = Math.floor(eye.x / SQUARE) - SQUARES / 2, z0 = Math.floor(eye.z / SQUARE) - SQUARES / 2;
    if (same && LAID.x === x0 && LAID.z === z0) return;
    was.set(rows.subarray(0, n)); Object.assign(LAID, { n, x: x0, z: z0 }); U.lamps.value.needsUpdate = true;
    map.fill(255); now.fill(0); U.lampCorner.value.set(x0 * SQUARE, z0 * SQUARE);
    for (let i = 0; i < this.count; i++) {
      const { x, z, w } = this.at[i], far = w + Math.max(this.side[i].w, this.up[i].w), a = (v, o) => Math.floor(v / SQUARE) - o, clip = (v) => Math.max(-1, Math.min(SQUARES, v)), shed = this.light[i], strong = shed.x + shed.y + shed.z;
      for (let cz = Math.max(0, clip(a(z - far, z0))); cz <= Math.min(SQUARES - 1, a(z + far, z0)); cz++) for (let cx = Math.max(0, clip(a(x - far, x0))); cx <= Math.min(SQUARES - 1, a(x + far, x0)); cx++) {
        const ex = Math.max((cx + x0) * SQUARE - x, 0, x - (cx + x0 + 1) * SQUARE), ez = Math.max((cz + z0) * SQUARE - z, 0, z - (cz + z0 + 1) * SQUARE);
        if (ex * ex + ez * ez > far * far) continue;
        const c = cz * SQUARES + cx, power = strong * (1 - Math.hypot(ex, ez) / far); let k = now[c];
        if (k < FEW) now[c]++; else { k = 0; for (let j = 1; j < FEW; j++) if (LAID.power[c * FEW + j] < LAID.power[c * FEW + k]) k = j; if (LAID.power[c * FEW + k] >= power) continue; } // (full: in place of the weakest)
        LAID.power[c * FEW + k] = power; map[((cz * ROWS + (k >> 2)) * SQUARES + cx) * 4 + (k & 3)] = i;
      }
    }
    U.lampMap.value.needsUpdate = true;
  }
};
const LAID = { n: -1, x: 0, z: 0, rows: new Float32Array(LAMPS * 24), now: new Uint8Array(SQUARES * SQUARES), power: null };
U.lamps.value = new THREE.DataTexture(new Float32Array(LAMPS * 24), 6, LAMPS, THREE.RGBAFormat, THREE.FloatType);
U.lamps.value.needsUpdate = true;
/** How many lamps a square has room for, with Low Graphics or without. */
export function fitLamps() {
  FEW = low ? 12 : touch ? 24 : 64; ROWS = FEW / 4; LAID.power = new Float32Array(SQUARES * SQUARES * FEW); LAID.n = -1;
  U.lampMap.value?.dispose(); U.lampMap.value = new THREE.DataTexture(new Uint8Array(SQUARES * SQUARES * FEW).fill(255), SQUARES, SQUARES * ROWS); U.lampMap.value.needsUpdate = true;
}
fitLamps();

/** The light on one point of a surface, in Roblox's own steps. */
// How much of the light from all around gets into this corner, squared; it takes only from that light, never from the sun's, a lamp's or a shine, and nothing see-through has it.
// The picture isn't deep yet where it is being drawn, so solid things only say (in what is left of 1 by their fourth number, heldBack) which part of their light it is, and Finish takes
// from it afterwards: exactly there, however fast something moves. Only cut-outs (LATE), which need that number for their edges, look up what the last frame had where this spot was then.
const SHADE_AT = /* glsl */`
float shadeAt(highp sampler2D pic, vec2 size, highp vec2 at, highp float deep) {
  highp vec2 p = clamp(at, 0.0, 1.0) * size - 0.5, f = fract(p); ivec2 i = ivec2(floor(p)), most = ivec2(size) - 1; float sum = 0.2, all = 0.2;
  for (int k = 0; k < 4; k++) { ivec2 o = ivec2(k & 1, k >> 1); highp vec2 s = texelFetch(pic, clamp(i + o, ivec2(0), most), 0).rg; float w = (o.x == 0 ? 1.0 - f.x : f.x) * (o.y == 0 ? 1.0 - f.y : f.y) / (abs(s.y - deep) + 0.01 + 0.002 * deep); sum += s.x * w; all += w; }
  sum /= all; return sum * sum;
}`;
// Low Graphics: the light a surface scatters and nothing it throws back; one look at the sky's picture at most. There are no shadow maps, so the
// sun gets in only where the sky does (the grid of room.js), which keeps rooms dark.
const LOW_GLINT = /* glsl */`
vec3 glint(vec3 n, vec3 l, vec3 v, vec3 f0, float rough, out vec3 f) { f = vec3(0.0); return vec3(0.0); }
float sunIn(float open) { return smoothstep(0.12, 0.5, open); }`;
const LOW_LIGHT = () => /* glsl */`
void lampsOn(vec3 n, vec3 v, highp vec3 at, vec3 f0, float rough, float shine, float plain, inout vec3 soft, inout vec3 hard) {
  for (int k0 = 0; k0 < ${FEW}; k0++) {
    int i = lampHere(at, k0); if (i < 0) break;
    highp vec4 lamp = texelFetch(lamps, ivec2(0, i), 0); float range = lamp.w; highp vec3 way = lamp.xyz - at;
    if (dot(way, way) > range * range * 4.0) continue;
    vec4 aim = texelFetch(lamps, ivec2(2, i), 0); float face = 0.0;
    if (aim.w != 0.0) { vec4 su = texelFetch(lamps, ivec2(3, i), 0), sv = texelFetch(lamps, ivec2(4, i), 0); way += su.xyz * clamp(-dot(way, su.xyz), -su.w, su.w) + sv.xyz * clamp(-dot(way, sv.xyz), -sv.w, sv.w); face = sqrt(su.w * sv.w); }
    float d = length(way); if (d >= range) continue; vec3 l = way / max(d, 1e-4);
    float begin = range * 0.71, past = max(d, begin) - begin, t = past / (range - begin), k = (t * t * (2.0 * t - 3.0) + 1.0) * 110.0 / (110.0 + past * past);
    if (aim.w != 0.0) { float c = clamp((dot(aim.xyz, -l) - aim.w) / (1.0 - aim.w), 0.0, 1.0); k *= c * c; }
    k *= clamp(dot(l, n) + face / max(d, 1e-4), 0.0, 1.0); if (k <= 0.0) continue;
    vec3 c = texelFetch(lamps, ivec2(1, i), 0).rgb * k; soft += c * plain; lampsHere += c;
  }
}
vec3 lightOn(vec3 paint, vec3 n, vec3 v, highp vec3 at, float dist, float metal, float rough, vec3 glow) {
  vec3 albedo = paint * paint, hard = vec3(0.0); float open = openAt(at + n * 6.0), nl = dot(n, sunWay);
  vec3 soft = (fromCube(cubeIn, n) + fromCube(cubeSky, n) * open) * thin + flatIn + flatSky * open + glow; openHere = open;
  soft += (nl > 0.0 ? sunLight : -backLight) * nl * sunIn(open);
  lampsOn(n, v, at, vec3(0.04), 1.0, 0.0, 1.0, soft, hard);
#ifndef THROUGH
  if (gleam <= 0.0) return soft * albedo;
#endif
  vec3 r = reflect(-v, n); skyHere = textureLod(envMap, r, 0.0).rgb * mix(gradLow, gradTop, clamp(r.y * 1.588235, 0.0, 1.0));
  sheenHere = mix(vec3(0.04), skyHere, open) * 0.04 * envSpec;
  return soft * mix(albedo, skyHere, gleam) + sheenHere;
}`;
const LOW_AIR = /* glsl */`
vec3 throughAir(vec3 c, vec3 v, float dist) {
  float f = clamp(exp2(fogBy.z * dist + fogBy.x) - fogBy.w, 0.0, 1.0) * (1.0 - smoothstep(viewEnd * 0.85, viewEnd, dist));
  if (f > 0.996) return c;
  return mix(fogBy.w != 0.0 ? fogLight : textureLod(envMap, -v, max(fogBy.y, f) * 5.0).rgb, c, f);
}`;
/** For a shader made now (Low Graphics or not). */
export const LIGHT = () => /* glsl */`
uniform vec3 sunLight, backLight, sunWay, flatIn, flatSky, gradTop, gradLow, fogLight, roomSize;
uniform vec3 cubeIn[6], cubeSky[6];
uniform vec4 fogBy, roomAt; uniform vec3 shadeOn;
#ifdef LATE
uniform highp sampler2D shadePic; uniform highp mat4 shadeFrom;
#endif
uniform float exposure, envSpec, viewEnd, shadowOn;
uniform mediump samplerCube envMap;
uniform highp sampler2D shadowPic;
uniform mediump sampler3D roomLight;
uniform highp mat4 shadowBy[${MAPS}]; uniform highp vec4 shadowBall[${MAPS}];
uniform highp sampler2D lamps; uniform lowp sampler2D lampMap; uniform highp vec2 lampCorner;
// The k-th lamp that reaches this spot (-1: no more).
// (four at a time are kept in lamps4: only every fourth has to be fetched)
vec4 lamps4;
int lampHere(highp vec3 at, int k) {
  if ((k & 3) == 0) {
    ivec2 c = ivec2(floor((at.xz - lampCorner) / ${SQUARE}.0));
    if (c.x < 0 || c.y < 0 || c.x >= ${SQUARES} || c.y >= ${SQUARES}) return -1;
    lamps4 = texelFetch(lampMap, ivec2(c.x, c.y * ${ROWS} + (k >> 2)), 0);
  }
  int i = int(lamps4[k & 3] * 255.0 + 0.5); return i == 255 ? -1 : i;
}
#if ${low ? 0 : DARK}
uniform highp sampler2DShadow darkPic;
// How much of a lamp's light gets to a point. way: from the lamp to it, lie: what stands upright on the surface there. Roblox blurs its map by a bell curve 2.78 of its
// 364 pixels wide and takes a fifth off below. Here that is ${touch ? 4 : 16} looks, each at the depth the surface itself has there; half of them do where they agree.
float lampShadow(highp vec4 dark, vec3 aim, float back, highp vec3 way, highp vec3 lie) {
  highp float near = max(${NEAR}, back); way += aim * back;
  highp vec3 x = vec3(-1.0, 0.0, 0.0), y = vec3(0.0, 1.0, 0.0), z; vec2 view = vec2(0.0); const float side = ${VIEW}.0, inner = ${VIEW - RIM * 2}.0;
  vec3 a = abs(way);
  way += lie * ((dot(lie, way) > 0.0 ? -1.0 : 1.0) * (0.04 + 0.004 * max(a.x, max(a.y, a.z))));
  // (x, y, z: the right, up and ahead of the camera that drew this side)
  if (dark.z > 0.0) { x = normalize(cross(aim, abs(aim.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))); y = cross(x, aim); z = aim; }
  else if (a.x >= a.y && a.x >= a.z) { float s = way.x > 0.0 ? 1.0 : -1.0; x = vec3(0.0, 0.0, s); z = vec3(s, 0.0, 0.0); view.x = way.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y >= a.z) { float s = way.y > 0.0 ? 1.0 : -1.0; y = vec3(0.0, 0.0, -s); z = vec3(0.0, s, 0.0); view = way.y > 0.0 ? vec2(2.0, 0.0) : vec2(0.0, 1.0); }
  else { float s = way.z > 0.0 ? 1.0 : -1.0; x.x = -s; z = vec3(0.0, 0.0, s); view = vec2(way.z > 0.0 ? 1.0 : 2.0, 1.0); }
  highp vec3 q = vec3(dot(way, x), dot(way, y), dot(way, z)), m = vec3(dot(lie, x), dot(lie, y), dot(lie, z));
  if (dark.z > 0.0) { q.xy /= dark.z; m.xy *= dark.z; }
  if (q.z < near) return 1.0;
  q.xy /= q.z;
  highp vec2 at = q.xy * inner * 0.5 + side * 0.5;
  if (at.x < 0.0 || at.y < 0.0 || at.x > side || at.y > side) return 1.0;
  highp float most = dark.w / (dark.w - near), rise = most * near / max(q.z * 0.995 - 0.03, near), facing = dot(vec3(q.xy, 1.0), m);
  highp vec2 lean = m.xy * (2.0 / inner) / (abs(facing) < 1e-3 ? 1e-3 : facing);
  float lit = 0.0, all = 0.0;
  for (int i = 0; i < ${touch ? 4 : 16}; i++) {
    ${touch ? "vec2 o = vec2(i & 1, i >> 1) * 2.6 - 1.3; const float w = 1.0;" : `if (i == 8 && (lit <= 0.001 || lit >= all - 0.001)) break;
    int row = (i & 7) >> 1, col = ((i & 1) << 1) + ((row + (i >> 3)) & 1); vec2 o = vec2(col, row) * 2.4 - 3.6; float w = (col == 1 || col == 2 ? 0.311 : 0.189) * (row == 1 || row == 2 ? 0.311 : 0.189);`}
    all += w;
    lit += w * textureLod(darkPic, vec3((dark.xy + view * side + clamp(at + o, vec2(1.0), vec2(side - 1.0))) / vec2(${BOARD[0]}.0, ${BOARD[1]}.0), most - rise * (1.0 + clamp(dot(o, lean), 0.0, 0.25))), 0.0);
  }
  return clamp((lit / all - 0.2) * 1.25, 0.0, 1.0);
}
#endif
vec3 fromCube(vec3 c[6], vec3 n) {
  vec3 q = n * n;
  return (n.x < 0.0 ? c[1] : c[0]) * q.x + (n.y < 0.0 ? c[3] : c[2]) * q.y + (n.z < 0.0 ? c[5] : c[4]) * q.z;
}
${low ? "float sunShadow(vec3 at) { return 1.0; }" : `float sunShadow(vec3 at) {
  if (shadowOn < 0.5) return 1.0;
  int i = -1;
  for (int k = 0; k < ${MAPS}; k++) { vec3 d = at - shadowBall[k].xyz; if (dot(d, d) < shadowBall[k].w) { i = k; break; } }
  if (i < 0) return 1.0;
  highp vec3 q = (shadowBy[i] * vec4(at, 1.0)).xyz;
  highp vec4 m = textureLod(shadowPic, q.xy, 0.0);
  float w = 2.0 * clamp(q.z, 0.0, 1.0) - 1.0;
  highp vec2 e = vec2(exp(${EVSM} * w), -exp(-${EVSM} * w));
  highp vec2 least = ${EVSM} * 0.0075 * e; least *= least;
  highp vec2 spread = max(m.yw - m.xz * m.xz, least), d = e - m.xz;
  vec2 lit = clamp((spread / (spread + d * d) - 0.2) * 1.25, 0.0, 1.0);
  float s = min(d.x <= 0.0 ? 1.0 : lit.x, d.y <= 0.0 ? 1.0 : lit.y);
  vec3 far = at - cameraPosition;
  return mix(s, 1.0, smoothstep(0.85, 1.0, length(far) / ${(REACH[3] * 1.04).toFixed(1)}));
}
`}
// How open to the sky it is here (room.js).
float openAt(highp vec3 at) {
  if (roomAt.w <= 0.0) return 1.0;
  vec3 room = (at - roomAt.xyz) * roomSize, edge = abs(room * 2.0 - 1.0);
  return mix(textureLod(roomLight, room.xzy, 0.0).r, 1.0, smoothstep(0.95, 0.984, max(edge.x, max(edge.y, edge.z))));
}
vec3 mildHere = vec3(0.0); float clearHere = 1.0; // the light from all around in what a spot sends back; how much of that gets through the air
#ifdef LATE
${SHADE_AT}
#endif
float cornerAt(highp vec3 at) {
#ifdef LATE
  if (shadeOn.z < 1.5) return 1.0;
  highp vec4 q = shadeFrom * vec4(at, 1.0); return q.w <= 0.0 ? 1.0 : shadeAt(shadePic, shadeOn.xy, q.xy / q.w * 0.5 + 0.5, q.w);
#else
  return 1.0;
#endif
}
float heldBack(vec3 c) { return 1.0 - clamp(dot(mildHere, vec3(1.0)) * clearHere / max(dot(c, vec3(1.0)), 1e-5), 0.0, 1.0); }
${low ? LOW_GLINT : `// Schlick's Fresnel and Roblox's short GGX, for the sun and for lamps.
vec3 glint(vec3 n, vec3 l, vec3 v, vec3 f0, float rough, out vec3 f) {
  vec3 h = normalize(v + l); float nh = max(0.001, dot(n, h)), lh = dot(l, h);
  float k = 1.0 - lh, k5 = k * k * k * k * k; f = vec3(k5) + f0 * (1.0 - k5);
  float a = rough * rough, a2 = a * a, d = (nh * a2 - nh) * nh + 1.0;
  return f * ((a2 + a2 * a2) / ((d * d) * (lh * 3.0 + 0.5) * (nh * 0.75 + 0.25)));
}
`}
// gleam: a part's Reflectance (its colour goes over into the sky, sharp). thin: how much of glass is there to be lit. The rest is what glass is put together from.
float gleam = 0.0, thin = 1.0; vec3 lampsHere = vec3(0.0), skyHere = vec3(0.0), sheenHere = vec3(0.0), glintHere = vec3(0.0); float openHere = 1.0;
${low ? LOW_LIGHT() : `// What the lamps add at a spot: to what it scatters (soft) and to what it throws back (hard).
void lampsOn(vec3 n, vec3 v, highp vec3 at, vec3 f0, float rough, float shine, float plain, inout vec3 soft, inout vec3 hard) {
#ifdef VERTEX
  highp vec3 lie = n;
#else
  highp vec3 lie = cross(dFdx(at), dFdy(at)); lie /= max(length(lie), 1e-12);
#endif
  for (int k0 = 0; k0 < ${FEW}; k0++) {
    int i = lampHere(at, k0); if (i < 0) break;
    highp vec4 lamp = texelFetch(lamps, ivec2(0, i), 0); float range = lamp.w;
    highp vec3 way = lamp.xyz - at;
    if (dot(way, way) > range * range * 4.0) continue;
    vec4 aim = texelFetch(lamps, ivec2(2, i), 0); float face = 0.0;
    if (aim.w == 0.0) { if (dot(way, way) >= range * range) continue; } // (a point's light: it has no face, and ends there)
    else { vec4 su = texelFetch(lamps, ivec2(3, i), 0), sv = texelFetch(lamps, ivec2(4, i), 0); way += su.xyz * clamp(-dot(way, su.xyz), -su.w, su.w) + sv.xyz * clamp(-dot(way, sv.xyz), -sv.w, sv.w); face = sqrt(su.w * sv.w); }
    float d = length(way); vec3 l = way / max(d, 1e-4);
    float begin = range * 0.71, past = clamp(d, begin, range) - begin, t = past / (range - begin);
    float k = (t * t * (2.0 * t - 3.0) + 1.0) * 110.0 / (110.0 + past * past);
    if (aim.w != 0.0) { float c = clamp((dot(aim.xyz, -l) - aim.w) / (1.0 - aim.w), 0.0, 1.0); k *= c * c; }
    k *= clamp(dot(l, n) + face / max(d, 1e-4), 0.0, 1.0);
    if (k <= 0.0) continue;
    vec4 shed = texelFetch(lamps, ivec2(1, i), 0);
    #if ${low ? 0 : DARK}
    highp vec4 dark = texelFetch(lamps, ivec2(5, i), 0);
    if (dark.x >= 0.0) { k *= lampShadow(dark, aim.xyz, shed.w, at - lamp.xyz, lie); if (k <= 0.0) continue; }
    #endif
    vec3 fs; vec3 g = glint(n, l, v, f0, rough, fs);
    soft += (plain - fs * shine * plain) * shed.rgb * k; hard += g * shed.rgb * k; lampsHere += shed.rgb * k;
  }
}
vec3 lightOn(vec3 paint, vec3 n, vec3 v, highp vec3 at, float dist, float metal, float rough, vec3 glow) {
  vec3 albedo = paint * paint;
  float shine = envSpec * clamp(1.0 - dist * 0.00083333, 0.0, 1.0);
  rough = 0.089 + rough * 0.911; metal *= shine;
  vec3 f0 = mix(vec3(0.04), albedo, metal); float plain = 1.0 - metal;
  float open = openAt(at + n * 6.0), corner = cornerAt(at);
  float nv = max(1e-4, dot(n, v));
  vec4 b = vec4(-1.0, -0.0275, -0.572, 0.022) * rough + vec4(1.0, 0.0425, 1.04, -0.04);
  vec2 s = vec2(-1.04, 1.04) * (min(b.x * b.x, exp2(-9.28 * nv)) * b.x + b.y) + b.zw;
  vec3 f = (f0 * s.x + s.y) / (s.x + s.y);
  vec3 mild = (plain - f * shine * plain) * (fromCube(cubeIn, n) + fromCube(cubeSky, n) * open) * thin + flatIn + flatSky * open, soft = mild * corner + glow;
  vec3 r = reflect(-v, n); vec3 around = textureLod(envMap, r, gleam > 0.0 ? 0.0 : rough * 5.0).rgb * mix(gradLow, gradTop, clamp(r.y * 1.588235, 0.0, 1.0));
  vec3 hard = vec3(0.0);
  openHere = open; skyHere = around; sheenHere = mix(vec3(0.0424, 0.0386, 0.0362), around, open) * f * shine;
  float nl = dot(n, sunWay);
  if (nl > 0.0) {
    nl *= sunShadow(at + sunWay * 0.001);
    if (nl > 0.0) { vec3 fs; vec3 g = glint(n, sunWay, v, f0, rough, fs); soft += (plain - fs * shine * plain) * sunLight * nl; hard += g * sunLight * nl; }
  } else if (shadowOn < 0.5) soft -= plain * backLight * nl; // (Roblox leaves this light out where the sun throws shadows)
  lampsOn(n, v, at, f0, rough, shine, plain, soft, hard);
  glintHere = hard; mildHere = mild * mix(albedo, around, gleam);
  return soft * mix(albedo, around, gleam) + sheenHere + hard;
}
`}
// Air between here and there; and where the map stops being drawn it goes over into the sky.
${low ? LOW_AIR : `vec3 throughAir(vec3 c, vec3 v, float dist) {
  float f = clamp(exp2(fogBy.z * dist + fogBy.x) - fogBy.w, 0.0, 1.0);
  vec3 sky = fogBy.w != 0.0 ? fogLight : textureLod(envMap, -v, max(fogBy.y, f) * 5.0).rgb;
  c = mix(sky, c, f); float gone = smoothstep(viewEnd * 0.85, viewEnd, dist); clearHere = f * (1.0 - gone);
  return mix(c, fogBy.w != 0.0 ? fogLight : textureLod(envMap, -v, 0.0).rgb, gone);
}
`}
// The light at a point in the air, whichever way it is looked at: on smoke, sparks and the like.
vec3 lightInAir(highp vec3 at) {
  float open = openAt(at); vec3 c = flatIn + flatSky * open + sunLight * 0.5 * ${low ? "sunIn(open)" : "sunShadow(at)"};
  for (int i = 0; i < 6; i++) c += (cubeIn[i] + cubeSky[i] * open) / 6.0;
  for (int k0 = 0; k0 < ${FEW}; k0++) {
    int i = lampHere(at, k0); if (i < 0) break;
    highp vec4 lamp = texelFetch(lamps, ivec2(0, i), 0), aim = texelFetch(lamps, ivec2(2, i), 0); float range = lamp.w; highp vec3 way = lamp.xyz - at; float d = length(way), begin = range * 0.71, past = clamp(d, begin, range) - begin, t = past / (range - begin);
    float k = 0.5 * (t * t * (2.0 * t - 3.0) + 1.0) * 110.0 / (110.0 + past * past);
    if (aim.w != 0.0) { float e = clamp((dot(aim.xyz, -way / max(d, 1e-4)) - aim.w) / (1.0 - aim.w), 0.0, 1.0); k *= e * e; }
    c += texelFetch(lamps, ivec2(1, i), 0).rgb * k;
  }
  return c;
}
// Glass, in Roblox's own steps: what is seen through it is there already, tinted (look.js, tint); this lies over it (colours times how much of it there is, and that).
vec4 glassOn(vec3 paint, float alpha, vec3 n, vec3 v, highp vec3 at, float dist) {
  thin = clamp(alpha * 2.0 - 1.0, 0.0, 1.0); vec3 albedo = paint * paint; float edge = 1.0 - max(1e-4, dot(n, v)), whole = gleam; gleam = 0.0;
  vec3 body = lightOn(paint, n, v, at, dist, 0.0, 0.113, vec3(0.0)) - sheenHere - glintHere;
  vec3 back = mix(lampsHere, skyHere, openHere) * mix(vec3(1.0), albedo, 0.5);
  vec4 c = mix(vec4(mix(body * thin, back, whole) * thin, thin), vec4(back, 1.0), edge * edge * 0.8 * clamp(alpha * 2.0, 0.0, 1.0)); c.rgb += sheenHere * thin + glintHere;
  float f = clamp(exp2(fogBy.z * dist + fogBy.x) - fogBy.w, 0.0, 1.0) * (1.0 - smoothstep(viewEnd * 0.85, viewEnd, dist));
  return vec4(throughAir(c.rgb, v, dist), 1.0 - (1.0 - c.a) * f);
}
vec3 stored(vec3 c) { return sqrt(clamp(c * exposure * 0.25, 0.0, 1.0)); }`;

const QUAD = "varying vec2 vAt; void main() { vAt = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }";
const pass = (uniforms, fragmentShader, defines = {}) => new THREE.ShaderMaterial({ uniforms, defines, vertexShader: QUAD, fragmentShader: `varying vec2 vAt;\n${fragmentShader}`, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
const flat = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)));
flat.frustumCulled = false;
const flatScene = new THREE.Scene(), flatCamera = new THREE.Camera();
flatScene.add(flat); flatScene.matrixWorldAutoUpdate = false;
function run(renderer, material, target, layer = 0, level = 0) {
  flat.material = material;
  renderer.setRenderTarget(target, layer, level);
  renderer.render(flatScene, flatCamera);
}

// ---- shadows ------------------------------------------------------------------------
const CAST = new THREE.Scene(); CAST.matrixWorldAutoUpdate = false; // (what moves, when it is drawn into a shadow map: only that, not the whole map looked through)
/** Draws with everything's plain material (userData.shade). things: the meshes, or nothing: the whole scene. */
function cast(renderer, scene, camera, things = null) {
  const was = [], plain = (m) => { if (m.isMesh && m.userData.shade) { was.push(m, m.material); m.material = m.userData.shade; } };
  if (things) { things.forEach(plain); CAST.children = things; } else scene.traverse(plain);
  try { renderer.render(things ? CAST : scene, camera); } finally { for (let k = 0; k < was.length; k += 2) was[k].material = was[k + 1]; CAST.children = []; }
}
// Depth first: what is solid and plain (no holes, cuts or bones: their edges might not match) is drawn into the depth alone, a little further off,
// before the picture. Then the costly light (the lamps, their shadows, the sun's) is worked out once a pixel, for what is seen there, and not
// for each surface behind it that something nearer covers after all.
const EARLY = [], EARLY_PLAIN = new Set();
function depthFirst(renderer, scene, camera) {
  EARLY.length = 0; EARLY_PLAIN.clear();
  scene.traverseVisible((m) => { const s = m.userData.shade; if (m.isMesh && s?.userData.early && !m.material.transparent && m.material.depthWrite && m.material.colorWrite && m.layers.test(camera.layers)) { EARLY.push(m); EARLY_PLAIN.add(s); } });
  if (!EARLY.length) return;
  for (const s of EARLY_PLAIN) Object.assign(s, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
  // (three.js ends every picture by evening out its samples into the plain one: here that would be done twice a frame, once for nothing)
  const target = renderer.getRenderTarget(), samples = target?.samples ?? 0; if (samples) target.samples = 0;
  try { cast(renderer, null, camera, EARLY); } finally { if (samples) target.samples = samples; for (const s of EARLY_PLAIN) s.polygonOffset = false; EARLY.length = 0; }
}
const depthPicture = (w, h) => {
  const t = new THREE.WebGLRenderTarget(w, h, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType), generateMipmaps: false });
  t.depthTexture.minFilter = t.depthTexture.magFilter = THREE.NearestFilter; t.scissorTest = true; stats.textureBytes += w * h * 5; return t;
};
const REST = [2, 4, 8], AGE = [60, 120, 240, 40]; // frames: between two drawings of a map in which something that stands still keeps changing; and after which each is drawn again whatever happens
/**
 * The sun's shadows: four maps around what the camera sees, each blurred once and then read with a single sample. For the near three, what stands
 * still is drawn into a picture that is kept until the camera has moved on or something in it changes; what moves is drawn every frame, beside it,
 * and only where that is (or was) is the map blurred anew. So shadows are never behind, and cost less than drawing the whole place every time.
 */
export class Shadows {
  constructor(renderer, scene, parts) {
    this.renderer = renderer; this.scene = scene; this.parts = parts; this.on = false; this.n = 0; this.every = 1;
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); this.camera.matrixAutoUpdate = false;
    this.maps = []; this.softness = 1; this.fit();
  }
  /** Low Graphics has no shadow maps at all: made and let go of when that changes. */
  fit() {
    const had = this.maps.length > 0, area = CASCADES[3].side ** 2; if (had !== low) return;
    if (had) {
      for (const t of [this.depth, this.once, this.atlas, this.first, this.second, ...this.maps.map((m) => m.kept)]) t?.dispose();
      stats.textureBytes -= area * 13 + ATLAS[0] * ATLAS[1] * 8 + this.maps.reduce((n, m) => n + (m.kept ? m.side * m.side * 5 : 0), 0); this.maps = []; U.shadowPic.value = null; return;
    }
    const side = CASCADES[3].side, half = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
    this.depth = depthPicture(side, side); // what moves (and all of the last map)
    this.once = new THREE.WebGLRenderTarget(side, side, half); this.once.scissorTest = true;
    this.atlas = new THREE.WebGLRenderTarget(ATLAS[0], ATLAS[1], half); this.atlas.scissorTest = true;
    U.shadowPic.value = this.atlas.texture;
    stats.textureBytes += side * side * 8 + ATLAS[0] * ATLAS[1] * 8;
    this.maps = CASCADES.map((map, i) => ({ ...map, i, kept: i < 3 ? depthPicture(map.side, map.side) : null, ready: false, stale: true, when: 0, r: 0, eye: new THREE.Vector3(), way: new THREE.Vector3(), matrix: new THREE.Matrix4(), total: 1, had: null }));
    this.u = { pic: { value: null }, moved: { value: null }, both: { value: 0 }, from0: { value: new THREE.Vector2() }, most: { value: 0 }, sigma: { value: 1 }, range: { value: new THREE.Vector2(0, 1) } };
    const taps = (read, along) => /* glsl */`uniform highp sampler2D pic, moved; uniform vec2 from0, range; uniform float sigma, both, most;
      ${read}
      void main() { highp vec4 sum = vec4(0.0); highp float all = 0.0; ivec2 at = ivec2(gl_FragCoord.xy - from0), last = ivec2(int(most));
        for (int i = -8; i <= 8; i++) { float o = float(i); if (abs(o) > sigma * 2.6 + 0.5) continue; highp float w = exp(-o * o / (2.0 * sigma * sigma)); sum += w * from(clamp(at + ${along}, ivec2(0), last)); all += w; }
        gl_FragColor = sum / all; }`;
    this.first = pass(this.u, taps(`highp vec4 from(ivec2 p) { highp float z = texelFetch(pic, p, 0).x; if (both > 0.5) z = min(z, texelFetch(moved, p, 0).x);
        highp float d = 2.0 * clamp((z - range.x) * range.y, 0.0, 1.0) - 1.0, a = exp(${EVSM} * d), b = -exp(-${EVSM} * d); return vec4(a, a * a, b, b * b); }`, "ivec2(i, 0)"));
    this.second = pass(this.u, taps("highp vec4 from(ivec2 p) { return texelFetch(pic, p, 0); }", "ivec2(0, i)"));
    this.soft = 1;
  }
  /** Something that casts and stands still came, went or changed here. */
  stir(at, r, soon) { for (const m of this.maps) if (m.ready && m.kept && (soon || !m.stale)) { const [x, y] = spot(m.matrix.elements, at.x, at.y, at.z); if (Math.abs(x) < m.r + r && Math.abs(y) < m.r + r) { m.stale = true; if (soon) m.when = Math.min(m.when, this.n - 60); } } }
  /** The ground did. */
  all() { for (const m of this.maps) m.stale = true; }
  /** Brings the maps up to this frame. way: towards the sun or moon. */
  update(view, way) {
    U.shadowOn.value = this.on && !low ? 1 : 0;
    if (!this.on || low) return;
    const n = this.n++, { maps, every } = this, old = this.renderer.getRenderTarget(), t = Math.tan(view.fov * Math.PI / 360), spread = (1 + Math.min(4, t * t * (1 + view.aspect * view.aspect))) / 2;
    if (this.soft !== this.softness) { this.soft = this.softness; for (const m of maps) m.when = -1e9; }
    view.getWorldDirection(V);
    // How badly each has to be drawn anew: the camera sees past it, the sun went on, something in it changed, or it is just old.
    for (const m of maps) {
      const { i } = m, age = n - m.when, r = REACH[i] * spread, off = W.copy(view.position).addScaledVector(V, r).distanceTo(m.eye) / r;
      m.want = !m.ready ? Infinity : Math.max(off > 0.1 ? off * 10 : 0, Math.abs(r - m.r) > r * 0.02 ? 2 : 0, m.way.dot(way) < 0.99999 ? 1 + age / 20 : 0, i < 3 && m.stale && age >= REST[i] * every ? 1 + age / 30 : 0, age / (AGE[i] * every));
    }
    const due = maps.filter((m) => m.want >= 1 && m.want < Infinity).sort((a, b) => b.want - a.want), now = new Set(maps.filter((m) => m.want === Infinity));
    if (due.length && !now.size) { if (maps[0].want >= 1 && every === 1) now.add(maps[0]); now.add(due.find((m) => !now.has(m)) ?? due[0]); } // (the nearest and one more a frame, at most)
    for (const m of [...maps].reverse()) {
      const { i } = m, anew = now.has(m);
      if (anew) { this.aim(m, view.position, V, REACH[i] * spread, way); m.when = n; m.stale = false; m.ready = true; this.still(m); }
      if (i === 3 ? anew : anew || n % [1, every > 1 ? 2 : 1, every > 1 ? 6 : 3][i] === 0) this.moving(m, anew);
    }
    this.renderer.setRenderTarget(old);
  }
  /** Where a map looks from now on. */
  aim(m, eye, ahead, r, way) {
    const pixel = (2 * r) / m.side, total = 2 * r + ABOVE + BELOW + HIGHER;
    Q.lookAt(way, W.set(0, 0, 0), new THREE.Vector3(0, Math.abs(way.y) > 0.99 ? 0 : 1, Math.abs(way.y) > 0.99 ? 1 : 0));
    m.eye.copy(eye).addScaledVector(ahead, r);
    const at = m.eye.clone().applyMatrix4(Q.clone().invert());
    at.x = Math.round(at.x / pixel) * pixel; at.y = Math.round(at.y / pixel) * pixel; // whole pixels, so that edges don't crawl
    at.applyMatrix4(Q);
    Object.assign(m, { r, total, pixel }); m.way.copy(way); m.world = Q.clone().setPosition(at.clone().addScaledVector(way, r + ABOVE + HIGHER)); m.matrix.copy(m.world).invert();
    U.shadowBall.value[m.i].set(at.x, at.y, at.z, (r * 0.985) ** 2);
    // From the world to the picture, and how deep along the light (0..1).
    const c = this.view(m), sx = m.side / ATLAS[0] / 2, sy = m.side / ATLAS[1] / 2, k = total / (total - HIGHER);
    U.shadowBy.value[m.i].set(sx, 0, 0, m.x / ATLAS[0] + sx, 0, sy, 0, m.y / ATLAS[1] + sy, 0, 0, 0.5 * k, 0.5 * k - (HIGHER / total) * k, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
  }
  /** The camera, where this map is seen from. */
  view(m) {
    const { camera: c } = this; c.left = c.bottom = -m.r; c.right = c.top = m.r; c.near = 0; c.far = m.total;
    c.matrix.copy(m.world); c.matrixWorld.copy(m.world); c.matrixWorldInverse.copy(m.matrix); c.updateProjectionMatrix(); return c;
  }
  /** What stands still (layer 2), into the picture that is kept; in the last map, everything (layer 1). */
  still(m) {
    const c = this.view(m), to = m.kept ?? this.depth; c.layers.set(m.kept ? 2 : 1);
    to.viewport.set(0, 0, m.side, m.side); to.scissor.copy(to.viewport); this.renderer.setRenderTarget(to); cast(this.renderer, this.scene, c);
  }
  /** What moves, and the map itself wherever that or, anew, anything changed. */
  moving(m, anew) {
    const { renderer, depth, once, atlas, u } = this, { side, r, pixel, matrix: { elements: e } } = m, sigma = Math.max(Math.min(1, m.blur), m.blur * this.softness), out = Math.min(8, Math.floor(sigma * 2.6 + 0.5)) + 1;
    const { spots, of, count } = this.parts, things = []; let has = null;
    if (m.kept) for (let k = 0; k < count; k++) {
      const o = k * 4, big = spots[o + 3]; if (big < pixel * 0.5) continue; // (nothing of it would show)
      const [x, y, z] = spot(e, spots[o], spots[o + 1], spots[o + 2]);
      if (Math.abs(x) > r + big || Math.abs(y) > r + big || -z < -big || -z > m.total + big) continue;
      if (things[things.length - 1] !== of[k]) things.push(of[k]);
      has = join(has, [Math.floor((x - big + r) / pixel) - 1, Math.floor((y - big + r) / pixel) - 1, Math.ceil((x + big + r) / pixel) + 1, Math.ceil((y + big + r) / pixel) + 1]);
    }
    const area = anew ? [0, 0, side, side] : join(has, m.had); m.had = has;
    if (!area) return;
    const rect = (dx, dy) => [Math.max(0, area[0] - dx), Math.max(0, area[1] - dy), Math.min(side, area[2] + dx), Math.min(side, area[3] + dy)], within = (t, [x0, y0, x1, y1], x = 0, y = 0) => { t.viewport.set(x, y, side, side); t.scissor.set(x + x0, y + y0, x1 - x0, y1 - y0); return x1 > x0 && y1 > y0; };
    if (things.length && within(depth, rect(out * 2, out * 2))) { const c = this.view(m); c.layers.set(1); renderer.setRenderTarget(depth); cast(renderer, null, c, things); }
    u.sigma.value = sigma; u.most.value = side - 1; u.range.value.set(HIGHER / m.total, m.total / (m.total - HIGHER));
    u.pic.value = (m.kept ?? depth).depthTexture; u.moved.value = things.length ? depth.depthTexture : null; u.both.value = things.length ? 1 : 0; u.from0.value.set(0, 0);
    if (!within(once, rect(out, out * 2))) return;
    run(renderer, this.first, once);
    u.pic.value = once.texture; u.moved.value = null; u.from0.value.set(m.x, m.y); within(atlas, rect(out, out), m.x, m.y); run(renderer, this.second, atlas);
  }
}
/** A point as the camera with this inverse matrix sees it. */
const spot = (e, x, y, z) => [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
const join = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

/**
 * The shadows of the nearest lamps that cast any. As with the sun's: a lamp's views of what stands still are drawn once and kept, until it or
 * something near it changes; over a copy of those, what moves is drawn every frame (by turns, when that is more lamps than `most`).
 */
export class LampShadows {
  constructor(renderer, scene, parts) {
    this.renderer = renderer; this.scene = scene; this.parts = parts; this.wait = 100; this.board = null; // (ms between two drawings of one lamp's kept views)
    this.most = touch ? 2 : 6; // lamps a frame that what moves is drawn for (0: it casts none)
    this.camera = new THREE.PerspectiveCamera(90, 1, NEAR, 60); this.camera.matrixAutoUpdate = false; this.n = 0; this.slots = []; this.fit();
  }
  /** None with Low Graphics: made and let go of when that changes. */
  fit() {
    const { renderer } = this; if (Boolean(this.board) !== low) return;
    if (this.board) { this.kept.dispose(); this.board.dispose(); this.copy.dispose(); stats.textureBytes -= 2 * BOARD[0] * BOARD[1] * 5; this.kept = this.board = U.darkPic.value = null; this.slots = []; return; }
    this.slots = Array.from({ length: DARK }, (_, i) => ({ x: (i % ACROSS) * VIEW * 3, y: Math.floor(i / ACROSS) * VIEW * 2, lamp: null, key: "", when: 0, ready: false, stale: true, had: 0, copy: 0, turn: 0, views: [] }));
    this.kept = depthPicture(BOARD[0], BOARD[1]); this.board = depthPicture(BOARD[0], BOARD[1]);
    const d = this.board.depthTexture; d.compareFunction = THREE.LessEqualCompare; d.minFilter = d.magFilter = THREE.LinearFilter;
    this.u = { pic: { value: this.kept.depthTexture } };
    this.copy = pass(this.u, "uniform highp sampler2D pic; void main() { gl_FragDepth = texelFetch(pic, ivec2(gl_FragCoord.xy), 0).x; gl_FragColor = vec4(0.0); }");
    Object.assign(this.copy, { depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, colorWrite: false });
    this.board.scissor.set(0, 0, ...BOARD); renderer.setRenderTarget(this.board); renderer.clear(true, true, false); renderer.setRenderTarget(null); // (materials read it from the first frame on)
    U.darkPic.value = d;
  }
  /** Gives places to these lamps, the first ones first. A lamp that has one keeps it. */
  choose(lamps) {
    const wanted = new Set(lamps.slice(0, DARK));
    for (const s of this.slots) if (s.lamp && !wanted.delete(s.lamp)) { s.lamp = null; s.ready = false; }
    for (const s of this.slots) if (!s.lamp && wanted.size) { const [l] = wanted; wanted.delete(l); Object.assign(s, { lamp: l, key: "", when: 0, ready: false, stale: true, next: null, had: 0, copy: 0 }); }
  }
  /** Something that casts came, went or changed here. */
  stir(at, r, soon) { for (const s of this.slots) if (s.next && Math.hypot(at.x - s.next.at.x, at.y - s.next.at.y, at.z - s.next.at.z) < s.next.far + r) { s.stale = true; if (soon) s.when = Math.min(s.when, performance.now() - 1000); } }
  /** Where a lamp's shadows are, into its uniform. at, aim: where it is and points; cos: of its cone's edge (0: all around); back: how far behind it they spread from. */
  place(n, lamp, at, aim, cos, range, back = 0) {
    const out = L.dark[n], s = this.slots.find((s) => s.lamp === lamp);
    out.x = -1;
    if (!s) return;
    const key = [at.x, at.y, at.z, aim.x, aim.y, aim.z, cos, range, back].map((v) => Math.round(v * 50)).join();
    if (key !== s.key) { // (a cone wider than 130 degrees is seen all around)
      s.key = key; s.stale = true; const wide = cos > 0.42 ? Math.sqrt(1 - cos * cos) / cos * 1.02 : 0;
      s.next = { at: at.clone().addScaledVector(aim, -back), aim: aim.clone(), wide, near: Math.max(NEAR, back), far: range * 1.05 + back };
    }
    if (s.ready) out.set(s.x, s.y, s.wide, s.far);
  }
  /** The camera, for one of a lamp's views; `to`: of which picture. */
  view(s, [right, up, ahead, a, b], to) {
    const { camera: c } = this, k = s.near * s.tan;
    c.projectionMatrix.makePerspective(-k, k, k, -k, s.near, s.far); c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    c.matrix.makeBasis(V.copy(right).negate(), up, W.copy(ahead).negate()).setPosition(s.at); c.matrixWorld.copy(c.matrix); c.matrixWorldInverse.copy(c.matrix).invert();
    to.viewport.set(s.x + a * VIEW, s.y + b * VIEW, VIEW, VIEW); to.scissor.copy(to.viewport); this.renderer.setRenderTarget(to); return c;
  }
  update() {
    if (!DARK || low) return;
    const now = performance.now(), n = this.n++, { renderer, kept, board } = this, old = renderer.getRenderTarget(); let i = -1;
    // What stands still, for the lamp that has waited longest, if one has to be drawn.
    this.slots.forEach((s, k) => { if (s.lamp && s.next && s.stale && (!s.ready || now - s.when > this.wait) && (i < 0 || s.when < this.slots[i].when)) i = k; });
    if (i >= 0) {
      const s = this.slots[i], { at, aim, wide, near, far } = s.next;
      Object.assign(s, { at, wide, near, far, tan: (wide || 1) * VIEW / (VIEW - RIM * 2), when: now, ready: true, stale: false, views: SIX });
      if (wide) { const right = axis(...(Math.abs(aim.y) < 0.99 ? [0, 1, 0] : [1, 0, 0])).cross(aim).normalize(); s.views = [[right, axis(0, 0, 0).crossVectors(aim, right), aim, 0, 0]]; }
      for (const view of s.views) { const c = this.view(s, view, kept); c.layers.set(2); cast(renderer, this.scene, c); }
      s.copy = (1 << s.views.length) - 1;
    }
    // What moves: which of each lamp's views it is in; then those, and those it has just left, drawn again.
    const { spots, of, count } = this.parts, todo = [];
    for (const s of this.slots) {
      if (!s.lamp || !s.ready) continue;
      s.has = 0; s.in = s.views.map(() => []); const lean = Math.sqrt(1 + s.tan * s.tan);
      if (this.most) for (let k = 0; k < count; k++) {
        const o = k * 4, x = spots[o] - s.at.x, y = spots[o + 1] - s.at.y, z = spots[o + 2] - s.at.z, big = spots[o + 3], away = Math.sqrt(x * x + y * y + z * z);
        if (away > s.far + big || big < away * 0.004) continue; // (too far, or too small to throw one that can be seen)
        s.views.forEach(([a, b, c], v) => {
          const deep = x * c.x + y * c.y + z * c.z; if (deep < -big || Math.abs(x * a.x + y * a.y + z * a.z) - deep * s.tan > big * lean || Math.abs(x * b.x + y * b.y + z * b.z) - deep * s.tan > big * lean) return;
          s.has |= 1 << v; const l = s.in[v]; if (l[l.length - 1] !== of[k]) l.push(of[k]);
        });
      }
      if (s.copy || s.has || s.had) todo.push(s);
    }
    todo.sort((a, b) => (b.copy ? 1 : 0) - (a.copy ? 1 : 0) || a.turn - b.turn); let left = this.most || DARK;
    for (const s of todo) {
      if (left-- <= 0 && !s.copy) break;
      s.turn = n;
      s.views.forEach((view, v) => {
        if (!((s.copy | s.has | s.had) >> v & 1)) return;
        const c = this.view(s, view, board); run(renderer, this.copy, board);
        if (s.in[v].length) { c.layers.set(1); renderer.autoClear = false; try { cast(renderer, null, c, s.in[v]); } finally { renderer.autoClear = true; } }
      });
      s.had = s.has; s.copy = 0;
    }
    renderer.setRenderTarget(old);
  }
}
const axis = (x, y, z) => new THREE.Vector3(x, y, z);
const SIX = [[axis(0, 0, -1), axis(0, 1, 0), axis(1, 0, 0), 0, 0], [axis(0, 0, 1), axis(0, 1, 0), axis(-1, 0, 0), 1, 0], [axis(1, 0, 0), axis(0, 0, -1), axis(0, 1, 0), 2, 0], [axis(1, 0, 0), axis(0, 0, 1), axis(0, -1, 0), 0, 1], [axis(1, 0, 0), axis(0, 1, 0), axis(0, 0, 1), 1, 1], [axis(-1, 0, 0), axis(0, 1, 0), axis(0, 0, -1), 2, 1]];

// ---- the surroundings ----------------------------------------------------------------
const FACE = /* glsl */`uniform int face;
vec3 wayOf(vec2 p) { vec2 q = p * 2.0 - 1.0; return normalize(face == 0 ? vec3(1.0, -q.y, -q.x) : face == 1 ? vec3(-1.0, -q.y, q.x) : face == 2 ? vec3(q.x, 1.0, q.y) : face == 3 ? vec3(q.x, -1.0, -q.y) : face == 4 ? vec3(q.x, -q.y, 1.0) : vec3(-q.x, -q.y, -1.0)); }`;
const SIDE = 128, LEVELS = 6;
/** The sky as light: a small cube of it, blurrier for rougher surfaces (what Roblox reflects and fades far things into), and how bright it is by direction. */
export class Surroundings {
  constructor(renderer, skyGlsl, skyUniforms) {
    this.renderer = renderer;
    const half = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter };
    this.sharp = new THREE.WebGLCubeRenderTarget(SIDE, { ...half, generateMipmaps: true });
    this.cube = new THREE.WebGLCubeRenderTarget(SIDE, { ...half, generateMipmaps: false });
    this.cube.texture.mipmaps = Array.from({ length: LEVELS }, () => ({}));
    this.six = new THREE.WebGLRenderTarget(6, 1, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false });
    this.face = { value: 0 }; this.rough = { value: 0 };
    this.sky = pass({ ...skyUniforms, face: this.face }, `${skyGlsl}\n${FACE}\nvoid main() { gl_FragColor = vec4(min(skyLight(wayOf(vAt), false), 1000.0), 1.0); }`);
    const from = { value: this.sharp.texture };
    // GGX, 32 samples, each from the level its share of the sky calls for.
    const around = /* glsl */`uniform samplerCube from; ${FACE}
      vec2 spot(int i, int n) { uint b = uint(i); b = (b << 16u) | (b >> 16u); b = ((b & 0x55555555u) << 1u) | ((b & 0xAAAAAAAAu) >> 1u); b = ((b & 0x33333333u) << 2u) | ((b & 0xCCCCCCCCu) >> 2u); b = ((b & 0x0F0F0F0Fu) << 4u) | ((b & 0xF0F0F0F0u) >> 4u); b = ((b & 0x00FF00FFu) << 8u) | ((b & 0xFF00FF00u) >> 8u); return vec2(float(i) / float(n), float(b) * 2.3283064365386963e-10); }
      mat3 basis(vec3 n) { vec3 a = abs(n.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0), t = normalize(cross(a, n)); return mat3(t, cross(n, t), n); }`;
    this.blur = pass({ from, face: this.face, rough: this.rough }, /* glsl */`${around} uniform float rough;
      void main() { vec3 n = wayOf(vAt); if (rough < 0.01) { gl_FragColor = textureLod(from, n, 0.0); return; }
        mat3 m = basis(n); float a = rough * rough, a2 = a * a; vec4 sum = vec4(0.0);
        for (int i = 0; i < 32; i++) { vec2 e = spot(i, 32) + vec2(0.0, 0.5 / 32.0); float c = sqrt((1.0 - e.y) / (1.0 + (a2 - 1.0) * e.y)), s = sqrt(1.0 - c * c), p = 6.2831853 * e.x;
          vec3 h = m * vec3(s * cos(p), s * sin(p), c), l = 2.0 * dot(n, h) * h - n; float nl = dot(n, l); if (nl <= 0.0) continue;
          float d = (c * a2 - c) * c + 1.0, pdf = a2 / (3.14159265 * d * d) / 4.0; float lod = 0.5 * log2(${(6 * SIDE * SIDE).toFixed(1)} / (32.0 * pdf * 12.566371));
          sum += vec4(textureLod(from, l, max(0.0, lod)).rgb * nl, nl); }
        gl_FragColor = sum / sum.w; }`);
    this.all = pass({ from, face: { value: 0 } }, /* glsl */`${around}
      void main() { int i = int(vAt.x * 6.0); vec3 n = i == 0 ? vec3(1, 0, 0) : i == 1 ? vec3(-1, 0, 0) : i == 2 ? vec3(0, 1, 0) : i == 3 ? vec3(0, -1, 0) : i == 4 ? vec3(0, 0, 1) : vec3(0, 0, -1);
        mat3 m = basis(n); vec3 sum = vec3(0.0);
        for (int k = 0; k < 128; k++) { vec2 e = spot(k, 128); float p = 6.2831853 * e.x, s = sqrt(e.y); sum += textureLod(from, m * vec3(s * cos(p), s * sin(p), sqrt(1.0 - e.y)), 3.0).rgb; }
        gl_FragColor = vec4(sum / 128.0, 1.0); }`);
    U.envMap.value = this.cube.texture;
    this.out = new Uint16Array(24);
    stats.textureBytes += 2 * 6 * SIDE * SIDE * 8 * 4 / 3;
  }
  /** Draws it anew: after the light changed. Fills in the six directions' light. */
  update() {
    const { renderer } = this, old = renderer.getRenderTarget();
    for (let f = 0; f < 6; f++) { this.face.value = f; run(renderer, this.sky, this.sharp, f); }
    for (let level = 0; level < LEVELS; level++) for (let f = 0; f < 6; f++) { this.face.value = f; this.rough.value = level / 5; this.cube.viewport.set(0, 0, SIDE >> level, SIDE >> level); run(renderer, this.blur, this.cube, f, level); }
    run(renderer, this.all, this.six);
    renderer.readRenderTargetPixels(this.six, 0, 0, 6, 1, this.out);
    renderer.setRenderTarget(old);
    return vectors(6).map((v, i) => v.set(...[0, 1, 2].map((k) => THREE.DataUtils.fromHalfFloat(this.out[i * 4 + k]))));
  }
}

// ---- the last passes -------------------------------------------------------------------
const RAY_STEPS = 12; // (on a quarter of the pixels: fewer leave the sky grainy)
/** Shade in corners, bloom, sun rays, Roblox's tone curve and the place's colour correction. */
export class Finish {
  constructor(renderer) {
    this.renderer = renderer;
    this.shade = !low; this.shaded = false; // the shade in corners (Roblox: at high quality); whether there is any yet
    this.early = !phone; this.earlyMs = 0; this.earlyN = 0; // depth first (depthFirst); what it costs the page, ms a frame on average
    this.blur = 0; this.focus = null; // a BlurEffect's size; a DepthOfFieldEffect's numbers (look.js, grade)
    this.scene = null; this.levels = []; this.bloomSize = 24;
    this.u = { pic: { value: null }, glow: { value: null }, rays: { value: null }, texel: { value: new THREE.Vector2() }, bloom: { value: new THREE.Vector2(1, 2) }, grow: { value: 1 },
      by: { value: new THREE.Matrix3() }, add: { value: new THREE.Vector3() }, curve: { value: new THREE.Vector4(0.3, 0.4, 0.38, 0.12) }, raysOn: { value: 0 }, soft: { value: null }, wide: { value: null }, softOn: { value: 0 }, focus: { value: new THREE.Vector3() }, way: { value: new THREE.Vector2() },
      depth: { value: null }, shade: { value: null }, shadeSize: { value: new THREE.Vector3() }, lens: { value: new THREE.Vector4() }, screen: { value: new THREE.Vector2() }, sunAt: { value: new THREE.Vector4() }, ray: { value: new THREE.Vector4() }, rayColour: { value: new THREE.Vector3() } };
    const eight = (read) => /* glsl */`uniform sampler2D pic; uniform vec2 texel, bloom; vec3 from(vec2 o) { vec3 c = texture2D(pic, vAt + o * texel).rgb; return ${read}; }
      void main() { vec3 c = (from(vec2(0.0)) + from(vec2(0.75, 0.0)) + from(vec2(-0.75, 0.0)) + from(vec2(0.0, 0.75)) + from(vec2(0.0, -0.75)) + from(vec2(0.705122)) + from(vec2(-0.705122)) + from(vec2(0.705122, -0.705122)) + from(vec2(-0.705122, 0.705122))) / 9.0;
        #ifdef FIRST
        float m = max(max(c.r, c.g), c.b); c *= max(m - bloom.y, 0.0) / (m + 0.001) * bloom.x;
        #endif
        gl_FragColor = vec4(c, 1.0); }`;
    this.first = pass(this.u, eight("c * c * 4.0"), { FIRST: "" }); this.down = pass(this.u, eight("c"));
    this.up = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; uniform float grow; vec3 t(float x, float y) { return texture2D(pic, vAt + vec2(x, y) * 2.0 * texel).rgb; }
      void main() { gl_FragColor = vec4((t(-1., -1.) + t(1., -1.) + t(-1., 1.) + t(1., 1.) + 2.0 * (t(0., -1.) + t(0., 1.) + t(-1., 0.) + t(1., 0.)) + 4.0 * t(0., 0.)) * 0.0625 * grow, 1.0); }`);
    Object.assign(this.up, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true });
    // Roblox's HBAO: four directions a pixel, turned from one to the next, out to 21 pixels of the half size (however near it is) and 4 studs.
    const PLACE = /* glsl */`uniform highp sampler2D depth; uniform vec4 lens; highp float away(vec2 p) { return lens.x / (lens.y - texture2D(depth, p).x); }
      highp vec3 place(vec2 p) { highp float z = away(p); return vec3((p * 2.0 - 1.0) * lens.zw * z, -z); }`;
    this.corner = pass(this.u, /* glsl */`${PLACE} uniform vec2 texel;
      void main() { highp vec3 p = place(vAt); if (p.z < -900.0) { gl_FragColor = vec4(1.0, 1000.0, 0.0, 1.0); return; }
        highp vec3 l = place(vAt - vec2(texel.x, 0.0)), r = place(vAt + vec2(texel.x, 0.0)), d = place(vAt - vec2(0.0, texel.y)), u = place(vAt + vec2(0.0, texel.y));
        vec3 dx = abs(l.z - p.z) < abs(r.z - p.z) ? p - l : r - p, dy = abs(d.z - p.z) < abs(u.z - p.z) ? p - d : u - p; vec3 n = normalize(cross(dx, dy));
        vec2 g = floor(gl_FragCoord.xy);
        float jitter = 0.25 * mod(g.y - g.x, 4.0) + 0.5 * fract(52.9829178 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); jitter = fract(jitter);
        float a = jitter * 1.5707964, sum = 0.0; vec2 w = vec2(cos(a), sin(a));
        for (int i = 0; i < 4; i++) { w = vec2(-w.y, w.x); for (int k = 0; k < ${touch ? 3 : 6}; k++) { highp vec3 o = place(vAt + w * texel * max(${touch ? '7.0' : '3.5'} * (float(k) + jitter), 1.0)) - p; float q = dot(o, o), c = dot(n, o) * inversesqrt(max(q, 1e-6)); sum += clamp(1.0 - q * 0.0625, 0.0, 1.0) * (c > 0.18 ? min(c, 1.0) : 0.0); } }
        gl_FragColor = vec4(1.0 - clamp(sum * 0.04357 * 32.0 / ${touch ? '12.0' : '24.0'}, 0.0, 1.0), -p.z, 0.0, 1.0); }`);
    // Every spot of that looked in one of 16 ways by turns: those evened out, across and down, over neighbours that lie about as deep.
    this.smooth = pass(this.u, /* glsl */`uniform highp sampler2D pic; uniform vec2 way; void main() { highp vec2 c = texture2D(pic, vAt).rg; float sum = c.x, all = 1.0;
      for (int i = -2; i <= 2; i++) { if (i == 0) continue; highp vec2 s = texture2D(pic, vAt + way * float(i)).rg; float w = clamp(1.0 - abs(s.y - c.y) / (0.02 * c.y + 0.2), 0.0, 1.0) * (i == -2 || i == 2 ? 0.5 : 1.0); sum += s.x * w; all += w; }
      gl_FragColor = vec4(sum / all, c.y, 0.0, 1.0); }`);
    // Sun rays: from every pixel towards the sun (no further than the edge of the picture), how much of the way is sky (or 500 studs off); then that smeared along the same way, by half.
    const TOWARDS = (steps) => /* glsl */`uniform vec4 sunAt; vec2 towards() { vec2 s = vAt * 2.0 - 1.0, d = sunAt.xy - s, t = (sign(d) - s) / d; return -d * 0.5 * min(min(t.x < 0.0 ? 1.0 : t.x, t.y < 0.0 ? 1.0 : t.y), 1.0) / ${steps}.0; }`;
    this.ray = pass(this.u, /* glsl */`${PLACE} ${TOWARDS(RAY_STEPS)} uniform vec4 ray; uniform vec3 rayColour; uniform vec2 texel;
      float sky(vec2 p) { return ${touch ? "step(499.5, away(p))" : "step(499.5, max(max(away(p + texel), away(p - texel)), max(away(p + vec2(texel.x, -texel.y)), away(p + vec2(-texel.x, texel.y)))))"}; }
      void main() { vec2 way = towards(), p = vAt - way * (1.0 - fract(52.9829178 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))); float open = 0.0;
        for (int i = 0; i < ${RAY_STEPS}; i++) { open += sky(p); p -= way; }
        vec3 d = normalize(vec3((vAt * 2.0 - 1.0) * lens.zw, -1.0)); float g = ray.y, k = inversesqrt(clamp(1.0 + g * g - 2.0 * g * dot(d, vec3(sunAt.zw, ray.w)), 0.01, 1.0));
        gl_FragColor = vec4(rayColour * ray.z * open / ${RAY_STEPS}.0 * ray.x * (1.0 - g * g) * k * k * k, 1.0); }`);
    this.smear = pass(this.u, /* glsl */`uniform sampler2D pic; ${TOWARDS(RAY_STEPS * 2)} void main() { vec2 way = towards(), p = vAt; vec3 c = vec3(0.0); for (int i = 0; i < ${RAY_STEPS}; i++) { p -= way; c += texture2D(pic, p).rgb; } gl_FragColor = vec4(c / ${RAY_STEPS}.0, 1.0); }`);
    // A BlurEffect: a quarter of the size, then ten of its pixels out each way, across and then down (grow: how wide the bell is, in pixels).
    this.quarter = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; void main() { gl_FragColor = vec4(0.25 * (texture2D(pic, vAt + texel).rgb + texture2D(pic, vAt - texel).rgb + texture2D(pic, vAt + vec2(texel.x, -texel.y)).rgb + texture2D(pic, vAt + vec2(-texel.x, texel.y)).rgb), 1.0); }`);
    this.soften = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 way; uniform float grow; void main() { vec3 sum = vec3(0.0); float all = 0.0;
      for (int i = -10; i <= 10; i++) { float o = float(i), w = exp(-0.5 * o * o / (grow * grow)); if (w < 0.001) continue; sum += w * texture2D(pic, vAt + way * o).rgb; all += w; } gl_FragColor = vec4(sum / all, 1.0); }`);
    // Depth of field, as Roblox does it, for what is behind (focus.y 1) and then for what is in front (-1) of what is sharp. How blurred: nothing up to focus.x studs away, then ever
    // more. At half size: the picture and how blurred it is there; its edges widened; a pixel left alone by sharper neighbours; and a disc of 45 points up to 0.014 of the picture's height out.
    const HOW = /* glsl */`uniform highp sampler2D depth; uniform vec4 lens; uniform vec3 focus; float how(vec2 p) { vec2 s = (p * 2.0 - 1.0) * lens.zw; highp float d = min(500.0, lens.x / (lens.y - texture2D(depth, p).x) * sqrt(1.0 + dot(s, s))); return clamp(focus.y * (d - focus.x) / d, 0.0, 1.0); }`;
    const AROUND = ["-1.0, -1.0", "1.0, -1.0", "-1.0, 1.0", "1.0, 1.0"], each = (f) => AROUND.map((v, i) => f(`vec2(${v})`, i)).join(" ");
    this.masked = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; ${HOW} void main() { vec4 sum = vec4(0.0); vec3 c; ${each((v) => `{ vec2 p = vAt + texel * 0.5 * ${v}; c = texture2D(pic, p).rgb; sum = vec4(sum.rgb + c * c * 0.25, max(sum.a, how(p))); }`)} gl_FragColor = sum; }`);
    this.fatten = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; void main() { vec4 c = texture2D(pic, vAt); if (c.a * c.a <= 0.00279) { vec4 n[4]; ${each((v, i) => `n[${i}] = texture2D(pic, vAt + texel * 2.0 * ${v});`)}
      float most = max(max(n[0].a, n[1].a), max(n[2].a, n[3].a)), all = 0.0; vec3 sum = vec3(0.0); for (int i = 0; i < 4; i++) if (n[i].a >= most) { sum += n[i].rgb; all += 1.0; } c = vec4(sum / all, most); } gl_FragColor = c; }`);
    this.least = pass(this.u, /* glsl */`uniform vec2 texel; ${HOW} void main() { gl_FragColor = vec4(min(min(how(vAt - vec2(1.5 * texel.x, 0.0)), how(vAt - vec2(0.5 * texel.x, 0.0))), min(how(vAt + vec2(0.5 * texel.x, 0.0)), how(vAt + vec2(1.5 * texel.x, 0.0))))); }`);
    this.most = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; void main() { float a = 0.0; for (int y = -1; y <= 1; y++) for (int x = -3; x <= 3; x++) a = max(a, texture2D(pic, vAt + texel * vec2(x, y)).a); gl_FragColor = vec4(a); }`);
    this.even = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; void main() { float a = 0.0; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) a += texture2D(pic, vAt + texel * vec2(x, y)).a; gl_FragColor = vec4(a / 9.0); }`);
    this.alone = pass(this.u, /* glsl */`uniform sampler2D pic, wide; uniform vec2 texel; void main() { vec4 c = texture2D(pic, vAt); vec3 sum = c.rgb; float own = texture2D(wide, vAt).r * 1.05, all = 1.0; ${each((v) => `{ vec2 p = vAt + texel * ${v}; if (texture2D(wide, p).r <= own) { sum += texture2D(pic, p).rgb; all += 1.0; } }`)} gl_FragColor = vec4(sum / all, c.a); }`);
    const RINGS = touch ? [[6, 0.45, 0], [10, 0.95, 0]] : [[5, 0.278, 0.6283], [10, 0.54, 0], [13, 0.788, 0.2417], [17, 1, 0]];
    this.disc = pass(this.u, /* glsl */`uniform sampler2D pic, wide; uniform vec2 way; uniform vec3 focus; void main() { vec4 c = texture2D(pic, vAt), sum; float a = focus.y > 0.0 ? c.a : texture2D(wide, vAt).r, all; a *= a; all = a; sum = focus.y > 0.0 ? c * a : c;
      ${RINGS.map(([n, r, turn]) => `for (int i = 0; i < ${n}; i++) { float t = ${turn.toFixed(4)} + float(i) * ${(Math.PI * 2 / n).toFixed(6)}; vec2 o = vec2(cos(t), sin(t)) * ${r.toFixed(3)} * a, p = vAt + o * way; if (p != clamp(p, 0.0, 1.0)) continue;
        vec4 x = texture2D(pic, p); float w = x.a; if (focus.y > 0.0) { w = 0.5 * (w + texture2D(wide, p).r); if (w * w < dot(o, o) * focus.z * focus.z * 0.995) continue; } sum += x * w; all += w; }`).join("\n      ")}
      gl_FragColor = sum * clamp(1.0 / (all + 0.001), 0.0, 1.0); }`);
    this.tent = pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; void main() { vec4 c = vec4(0.0); ${each((v) => `c += 0.25 * texture2D(pic, vAt + texel * 0.5 * ${v});`)} gl_FragColor = c; }`);
    this.lens = pass(this.u, /* glsl */`uniform sampler2D pic, wide; uniform vec2 texel; ${HOW} void main() { vec4 b = vec4(0.0); for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) b += texture2D(wide, vAt + texel * vec2(x, y)) * float((2 - abs(x)) * (2 - abs(y))) / 16.0;
      float a = how(vAt); if (focus.y < 0.0) a = max(a, b.a); a = clamp(a * 1.5, 0.0, 1.0); vec3 c = texture2D(pic, vAt).rgb; gl_FragColor = vec4(sqrt(mix(c * c, b.rgb, a * a)), 1.0); }`);
    // What the shade in corners takes from the light there (SHADE_AT, above).
    const SHADED_PIC = /* glsl */`uniform sampler2D pic; uniform highp sampler2D depth, shade; uniform vec4 lens; uniform vec3 shadeSize; ${SHADE_AT}
      vec3 shaded() { vec4 c = texture2D(pic, vAt); return shadeSize.z < 0.5 || c.a > 0.999 ? c.rgb : c.rgb * sqrt(1.0 - (1.0 - c.a) * (1.0 - shadeAt(shade, shadeSize.xy, vAt, lens.x / (lens.y - texture2D(depth, vAt).x)))); }`;
    this.darken = pass(this.u, `${SHADED_PIC} void main() { gl_FragColor = vec4(shaded(), 1.0); }`);
    this.last = pass(this.u, /* glsl */`${SHADED_PIC} uniform sampler2D glow, rays, soft; uniform mat3 by; uniform vec3 add; uniform vec4 curve; uniform float raysOn, softOn;
      void main() { vec3 c = shaded();
        vec3 s = texture2D(soft, vAt).rgb, x = mix(c * c, s * s, softOn) * 4.0 + texture2D(glow, vAt).rgb;
        if (raysOn > 0.5) x += texture2D(rays, vAt).rgb;
        x = (x * (x * curve.x + curve.y)) / (x * (x * curve.x + curve.z) + curve.w);
        x = clamp(by * x + add, 0.0, 1.0);
        x += (fract(52.9829178 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
        gl_FragColor = vec4(x, 1.0); }`);
  }
  /** Low Graphics went on or off: what the steps draw into is made anew (size). */
  fit() {
    this.shade = !low; this.early = !phone; this.earlyMs = this.earlyN = 0; this.shaded = false; this.u.shadeSize.value.z = 0; U.shadePic.value = this.u.shade.value = null;
    this.drop(); this.scene = this.half = this.rayed = this.smeared = this.pair = this.halves = this.whole = null; this.levels = [];
  }
  drop() { for (const t of [this.scene, ...(this.half ?? []), this.rayed, this.smeared, ...(this.pair ?? []), ...(this.halves ?? []), ...(this.whole ?? []), ...this.levels]) t?.dispose(); if (this.bytes) stats.textureBytes -= this.bytes; this.bytes = 0; }
  size(w, h) {
    if (low) this.plainly ??= pass(this.u, /* glsl */`uniform sampler2D pic; uniform vec2 texel; uniform mat3 by; uniform vec3 add; uniform vec4 curve;
      float bright(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
      // Edges evened out along their own way (FXAA), in place of many samples a pixel.
      vec3 evened() { vec3 c = texture2D(pic, vAt).rgb; float m = bright(c), a = bright(texture2D(pic, vAt - texel).rgb), b = bright(texture2D(pic, vAt + vec2(texel.x, -texel.y)).rgb), d = bright(texture2D(pic, vAt + vec2(-texel.x, texel.y)).rgb), e = bright(texture2D(pic, vAt + texel).rgb);
        float least = min(m, min(min(a, b), min(d, e))), most = max(m, max(max(a, b), max(d, e))); if (most - least < max(0.016, most * 0.12)) return c;
        vec2 way = vec2(-((a + b) - (d + e)), (a + d) - (b + e)); way = clamp(way / (min(abs(way.x), abs(way.y)) + max((a + b + d + e) * 0.03125, 0.0078)), -8.0, 8.0) * texel;
        vec3 near = 0.5 * (texture2D(pic, vAt - way / 6.0).rgb + texture2D(pic, vAt + way / 6.0).rgb), wide = near * 0.5 + 0.25 * (texture2D(pic, vAt - way * 0.5).rgb + texture2D(pic, vAt + way * 0.5).rgb); float w = bright(wide); return w < least || w > most ? near : wide; }
      void main() { vec3 x = evened(); x *= x * 4.0; x = (x * (x * curve.x + curve.y)) / (x * (x * curve.x + curve.z) + curve.w);
        gl_FragColor = vec4(clamp(by * x + add, 0.0, 1.0) + (fract(52.9829178 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0, 1.0); }`);
    if (this.scene && this.scene.width === w && this.scene.height === h) return;
    this.drop();
    const plain = { depthBuffer: false, generateMipmaps: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter };
    // Low Graphics: ten bits a colour, half the memory to read and write, and one sample a pixel; nothing is made for the steps it leaves out.
    if (low) {
      this.scene = new THREE.WebGLRenderTarget(w, h, { ...plain, depthBuffer: true, type: "UNSIGNED_INT_2_10_10_10_REV", internalFormat: "RGB10_A2", depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType) });
      this.scene.depthTexture.minFilter = this.scene.depthTexture.magFilter = THREE.NearestFilter; this.levels = []; this.bytes = w * h * 8; stats.textureBytes += this.bytes; return;
    }
    this.scene = new THREE.WebGLRenderTarget(w, h, { ...plain, depthBuffer: true, type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType) });
    this.scene.depthTexture.minFilter = this.scene.depthTexture.magFilter = THREE.NearestFilter;
    this.levels = [2, 4, 8, 16, 32].map((k) => new THREE.WebGLRenderTarget(Math.max(1, w / k | 0), Math.max(1, h / k | 0), { ...plain, type: THREE.HalfFloatType }));
    this.pair = this.halves = this.whole = this.half = null;
    this.shaded = false;
    if (this.shade) this.half = [0, 1].map(() => new THREE.WebGLRenderTarget(w / 2 | 0, h / 2 | 0, { ...plain, type: THREE.HalfFloatType, format: THREE.RGFormat, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter }));
    [this.rayed, this.smeared] = [0, 1].map(() => new THREE.WebGLRenderTarget(w / 4 | 0, h / 4 | 0, { ...plain, type: THREE.HalfFloatType }));
    this.bytes = w * h * ((touch ? 12 : 12 * 5) + 5.4 + 3); stats.textureBytes += this.bytes;
  }
  /**
   * In the middle of drawing the scene: the picture so far and how deep it is, for what is seen through and what is mirrored in it (water.js).
   * They are read while the rest is drawn into the many-sampled buffers. False where that can't be.
   */
  soFar() {
    const { renderer, scene: t } = this, gl = renderer.getContext(), own = renderer.properties.get(t);
    if (renderer.getRenderTarget() !== t || !own.__webglMultisampledFramebuffer || !own.__webglFramebuffer) return false;
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, own.__webglMultisampledFramebuffer); renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, own.__webglFramebuffer);
    gl.blitFramebuffer(0, 0, t.width, t.height, 0, 0, t.width, t.height, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null); renderer.state.bindFramebuffer(gl.FRAMEBUFFER, own.__webglMultisampledFramebuffer);
    return true;
  }
  /** Without the shade in corners: a slow machine. */
  plain() { this.shade = false; this.half?.forEach((t) => t.dispose()); this.half = U.shadePic.value = this.u.shade.value = null; this.shaded = false; this.u.shadeSize.value.z = 0; }
  /** Draws the scene through it all. */
  draw(scene, camera, sun) {
    const { renderer, u, levels } = this;
    const t = Math.tan(camera.fov * Math.PI / 360), n = camera.near, f = camera.far;
    u.lens.value.set((f * n) / (f - n), f / (f - n), t * camera.aspect, t);
    u.depth.value = this.scene.depthTexture; u.pic.value = this.scene.texture; u.screen.value.set(this.scene.width, this.scene.height);
    renderer.setRenderTarget(this.scene); renderer.clear();
    renderer.autoClear = false; let placed = null; // (whether the scene places its things when it is drawn: done already)
    try {
      if (this.early) {
        // (where everything is this frame: what moved is drawn where it is now, or it would hide what is behind where it was)
        const began = performance.now(); scene.updateMatrixWorld(); placed = scene.matrixWorldAutoUpdate; scene.matrixWorldAutoUpdate = false; depthFirst(renderer, scene, camera);
        // Too costly for the page (a slow processor with many parts to send twice, while the graphics card has time to spare): without it.
        this.earlyMs += ((performance.now() - began) - this.earlyMs) * 0.05;
        if (++this.earlyN > 300 && this.earlyMs > 3) { this.early = false; console.info(`depth first: off (${this.earlyMs.toFixed(1)} ms a frame)`); }
      }
      U.shadeOn.value.z = !this.shade ? 0 : this.shaded ? 2 : 1;
      renderer.render(scene, camera);
    } finally { U.shadeOn.value.z = 0; renderer.autoClear = true; if (placed !== null) scene.matrixWorldAutoUpdate = placed; } // (nothing else that is drawn gets it)
    if (low) { u.texel.value.set(1 / this.scene.width, 1 / this.scene.height); run(renderer, this.plainly, null); return; }
    if (this.shade) {
      const [a, b] = this.half; u.texel.value.set(1 / a.width, 1 / a.height); run(renderer, this.corner, a);
      u.pic.value = a.texture; u.way.value.set(1 / a.width, 0); run(renderer, this.smooth, b); u.pic.value = b.texture; u.way.value.set(0, 1 / a.height); run(renderer, this.smooth, a);
      U.shadePic.value = a.texture; U.shadeFrom.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); U.shadeOn.value.set(a.width, a.height, 0); this.shaded = true;
      u.shade.value = a.texture; u.shadeSize.value.set(a.width, a.height, 1);
    }
    // Bloom: what is brighter than the threshold, ever smaller and blurrier, then each level added to the one above.
    const deep = Math.max(1.001, Math.min(levels.length, Math.log2(Math.max(1, this.bloomSize * this.scene.height / 1870)))), steps = Math.ceil(deep);
    for (let i = 0; i < steps; i++) { const to = levels[i]; u.pic.value = i ? levels[i - 1].texture : this.scene.texture; u.texel.value.set(1 / to.width, 1 / to.height); run(renderer, i ? this.down : this.first, to); }
    renderer.autoClear = false;
    for (let i = steps - 2; i >= 0; i--) { const to = levels[i]; u.pic.value = levels[i + 1].texture; u.texel.value.set(1 / to.width, 1 / to.height); u.grow.value = i === steps - 2 ? deep - (steps - 1) : 1; run(renderer, this.up, to); }
    renderer.autoClear = true;
    u.glow.value = levels[0].texture;
    // Sun rays, when the sun is in front of the camera.
    u.rays.value = black; u.raysOn.value = 0;
    if (sun && u.ray.value.x > 0) {
      V.copy(sun).transformDirection(camera.matrixWorldInverse);
      if (V.z < -0.05) { u.sunAt.value.set(V.x / -V.z / (t * camera.aspect), V.y / -V.z / t, V.x, V.y); u.ray.value.w = V.z; u.ray.value.z = Math.min(1, sun.y * 10 + 1); u.texel.value.set(1 / this.scene.width, 1 / this.scene.height); run(renderer, this.ray, this.rayed); u.pic.value = this.rayed.texture; run(renderer, this.smear, this.smeared); u.rays.value = this.smeared.texture; u.raysOn.value = 1; }
    }
    const { width: w, height: h } = this.scene, made = { depthBuffer: false, generateMipmaps: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, type: THREE.HalfFloatType };
    u.softOn.value = 0; u.soft.value = black;
    let seen = this.scene; // what the last step starts from
    const half = (o) => u.texel.value.set(1 / o.width, 1 / o.height), step = (material, from, to) => { u.pic.value = from.texture; run(renderer, material, to); };
    if (this.focus || this.blur > 0) { this.whole ??= [0, 1].map(() => new THREE.WebGLRenderTarget(w, h, made)); step(this.darken, seen, this.whole[0]); seen = this.whole[0]; }
    if (this.focus) {
      const { near, far, at, clear } = this.focus;
      const [a, b, c] = this.halves ??= [0, 1, 2].map(() => new THREE.WebGLRenderTarget(w >> 1, h >> 1, made));
      for (const [side, strong, from] of [[1, far, at + clear + 0.5], [-1, near, at - clear + 0.5]]) {
        if (!(strong > 0) || (side < 0 && from <= 0.5)) continue;
        u.focus.value.set(from, side, strong); u.way.value.set(0.014 * strong * h / w, 0.014 * strong); half(a);
        let front = a, back = b; step(this.masked, seen, a);
        if (side > 0) { step(this.fatten, a, b); step(this.least, a, c); u.wide.value = c.texture; step(this.alone, b, a); }
        else { step(this.most, a, b); step(this.even, b, c); u.wide.value = c.texture; step(this.alone, a, b); [front, back] = [b, a]; }
        step(this.disc, front, back); step(this.tent, back, front);
        u.wide.value = front.texture; u.texel.value.set((side > 0 ? 2 : 4) / w, (side > 0 ? 2 : 4) / h);
        const to = this.whole[seen === this.whole[0] ? 1 : 0]; step(this.lens, seen, to); seen = to;
      }
      u.wide.value = black;
    }
    if (this.blur > 0) {
      this.pair ??= [0, 1].map(() => new THREE.WebGLRenderTarget(w >> 2, h >> 2, made));
      u.texel.value.set(1 / w, 1 / h); step(this.quarter, seen, this.pair[1]);
      u.grow.value = Math.max(0.2, this.blur * h / 8462);
      u.way.value.set(1 / this.pair[0].width, 0); step(this.soften, this.pair[1], this.pair[0]);
      u.way.value.set(0, 1 / this.pair[0].height); step(this.soften, this.pair[0], this.pair[1]);
      u.soft.value = this.pair[1].texture; u.softOn.value = Math.min(1, this.blur / 12);
    }
    u.pic.value = seen.texture;
    run(renderer, this.last, null);
  }
}
const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); black.needsUpdate = true;

// ---- the time of day --------------------------------------------------------------------
// The sky's tint at its top and bottom through the day: straight lines between these hours (read off the engine hour by hour).
const HOURS = [
  [0, 0.2, 0.2, 0.2, 0.1, 0.1, 0.1], [3, 0.125, 0.125, 0.125, 0.2, 0.2, 0.2], [4, 0.1, 0.1, 0.1, 0.21, 0.21, 0.28], [5, 0.17, 0.17, 0.2, 0.3367, 0.27, 0.2933], [5.5, 0.3, 0.25, 0.11, 0.4, 0.3, 0.3], [6, 0.3, 0.25, 0.11, 0.3, 0.2, 0.3], [6.5, 1, 1, 1, 1, 1, 1],
  [17.5, 1, 1, 1, 1, 1, 1], [18, 0.5, 0.3, 0.15, 0.4, 0.3, 0.2], [18 + 1 / 3, 0.1, 0.1, 0.1, 0.3, 0.2, 0.3], [19, 0.1118, 0.1118, 0.1118, 0.3, 0.2, 0.3], [21, 0.1471, 0.1471, 0.1471, 0.2, 0.2, 0.2], [24, 0.2, 0.2, 0.2, 0.1, 0.1, 0.1]];
/** What the hour makes of the light: how bright the sun or moon is (per Brightness), and the sky's tint. */
export function daylight(hour) {
  hour = ((hour % 24) + 24) % 24;
  const i = HOURS.findIndex((h) => h[0] > hour), a = HOURS[i - 1], b = HOURS[i], t = (hour - a[0]) / (b[0] - a[0]), tint = a.slice(1).map((v, k) => v + (b[k + 1] - v) * t);
  const up = Math.max(0, Math.min(1, (hour - 6) * 3, (17.75 - hour) * 4)); // from the moon's light to the sun's and back
  return { sun: (0.33205 + 0.3795 * up) ** 2, top: tint.slice(0, 3), low: tint.slice(3) };
}
/** Where the sun and the moon are, at this hour and latitude; the light comes from the sun until it is well under the horizon. */
export function bodies(hour, latitude) {
  const a = hour / 12 * Math.PI, lean = latitude * Math.PI / 180 - 23.5 * Math.PI / 180, x = Math.sin(a) * Math.cos(lean), y = -Math.cos(a) * Math.cos(lean), z = Math.sin(lean);
  const sun = new THREE.Vector3(x, y, z), moon = new THREE.Vector3(-x, -y, z);
  return { sun, moon, from: y > -0.3 ? sun : moon };
}
