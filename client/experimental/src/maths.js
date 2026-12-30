// Places in space as Roblox writes them: twelve numbers, the position and the rotation by rows.
export const ONE = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
export function mul(a, b) {
  const o = new Array(12);
  for (let i = 0; i < 3; i++) {
    const m = 3 + i * 3, x = a[m], y = a[m + 1], z = a[m + 2];
    o[i] = a[i] + x * b[0] + y * b[1] + z * b[2];
    for (let j = 0; j < 3; j++) o[m + j] = x * b[3 + j] + y * b[6 + j] + z * b[9 + j];
  }
  return o;
}
export function inverse(a) {
  const o = new Array(12);
  for (let i = 0; i < 3; i++) { o[3 + i * 3] = a[3 + i]; o[4 + i * 3] = a[6 + i]; o[5 + i * 3] = a[9 + i]; o[i] = -(a[3 + i] * a[0] + a[6 + i] * a[1] + a[9 + i] * a[2]); }
  return o;
}
export const point = (m, v) => [0, 1, 2].map((i) => m[i] + m[3 + i * 3] * v[0] + m[4 + i * 3] * v[1] + m[5 + i * 3] * v[2]);
export const turn = (m, v) => [0, 1, 2].map((i) => m[3 + i * 3] * v[0] + m[4 + i * 3] * v[1] + m[5 + i * 3] * v[2]);
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], times = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], length = (a) => Math.sqrt(dot(a, a)), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a) => { const l = length(a); return l > 1e-9 ? times(a, 1 / l) : [0, 0, 0]; };
export const at = (p) => [p[0], p[1], p[2], 1, 0, 0, 0, 1, 0, 0, 0, 1];
export const moved = (m, p) => [p[0], p[1], p[2], ...m.slice(3)];
const about = (n, a) => { const c = Math.cos(a), s = Math.sin(a), o = [...ONE], i = (n + 1) % 3, j = (n + 2) % 3; o[3 + i * 3 + i] = c; o[3 + i * 3 + j] = -s; o[3 + j * 3 + i] = s; o[3 + j * 3 + j] = c; return o; };
const DEG = Math.PI / 180;
/** Orientation in degrees (turned about Y, then X, then Z), and back. */
export const fromOrientation = ([x, y, z]) => mul(mul(about(1, y * DEG), about(0, x * DEG)), about(2, z * DEG));
export function orientation(m) {
  const flat = Math.abs(m[8]) > 0.99999;
  return [Math.asin(Math.max(-1, Math.min(1, -m[8]))), flat ? Math.atan2(-m[9], m[3]) : Math.atan2(m[5], m[11]), flat ? 0 : Math.atan2(m[6], m[7])].map((v) => v / DEG);
}
/** Euler angles in the order X, Y, Z (radians): CFrame.Angles. */
export const fromAngles = (x, y, z) => mul(mul(about(0, x), about(1, y)), about(2, z));
export function lookAt(from, to, up = [0, 1, 0]) {
  const b = unit(sub(from, to));
  let r = cross(up, b);
  r = length(r) < 1e-5 ? [1, 0, 0] : unit(r);
  const u = cross(b, r);
  return [...from, r[0], u[0], b[0], r[1], u[1], b[1], r[2], u[2], b[2]];
}
export function quat(m) {
  const [a, b, c, d, e, f, g, h, i] = m.slice(3), t = a + e + i;
  if (t > 0) { const s = Math.sqrt(1 + t) * 2; return [(h - f) / s, (c - g) / s, (d - b) / s, s / 4]; }
  if (a > e && a > i) { const s = Math.sqrt(1 + a - e - i) * 2; return [s / 4, (b + d) / s, (c + g) / s, (h - f) / s]; }
  if (e > i) { const s = Math.sqrt(1 + e - a - i) * 2; return [(b + d) / s, s / 4, (f + h) / s, (c - g) / s]; }
  const s = Math.sqrt(1 + i - a - e) * 2; return [(c + g) / s, (f + h) / s, s / 4, (d - b) / s];
}
/** Between two places: the position straight, the rotation the shortest way. */
export function lerp(a, b, t) {
  const p = quat(a);
  let q = quat(b), d = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3], k = 1 - t, l = t;
  if (d < 0) { d = -d; q = q.map((v) => -v); }
  if (d < 0.9995) { const w = Math.acos(d), s = Math.sin(w); k = Math.sin((1 - t) * w) / s; l = Math.sin(t * w) / s; }
  let r = p.map((v, i) => v * k + q[i] * l);
  const n = Math.hypot(...r) || 1, [x, y, z, w] = (r = r.map((v) => v / n));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}
