// Surface joints (legacy MakeJoints). Old places (Crossroads, 2006) hold
// their buildings together with part surfaces, not saved joints: touching
// faces whose surfaces join (Studs on Inlet or Universal, Weld, Glue) become
// one assembly when the place loads or a script calls Model:MakeJoints()
// (the regen scripts do, after cloning a building back). Without them every
// unanchored brick is simulated on its own and the buildings collapse.
//
// findSurfaceJoints(parts, view) returns [{ a, b, className, c0, c1 }] for
// the pairs of touching parts with joinable facing surfaces. `view` reads a
// part: cframe(part) -> 12 numbers, size(part) -> [x, y, z],
// surface(part, name) -> enum value, anchored(part) -> bool.
// Joint: a.CFrame * c0 == b.CFrame * c1 (c1 = identity).

// Surface enum: Smooth 0, Glue 1, Weld 2, Studs 3, Inlet 4, Universal 5,
// Hinge 6, Motor 7, SteppingMotor 8, SmoothNoOutlines 10.
const SURFACES = ["RightSurface", "TopSurface", "BackSurface", "LeftSurface", "BottomSurface", "FrontSurface"];
// Face i of a box: local axis (0 x, 1 y, 2 z) and sign; Front is -Z.
const FACES = [[0, 1], [1, 1], [2, 1], [0, -1], [1, -1], [2, -1]];

function jointClass(s1, s2) {
  if (s1 === 2 || s2 === 2) return s1 === 0 || s2 === 0 || s1 === 10 || s2 === 10 ? null : "Weld";
  if (s1 === 1 || s2 === 1) return "Weld"; // Glue: joined like a weld here
  const snaps = new Set([3, 4, 5]);
  if (!snaps.has(s1) || !snaps.has(s2)) return null;
  if ((s1 === 3 && s2 === 3) || (s1 === 4 && s2 === 4)) return null; // studs on studs, inlet on inlet
  return "Snap";
}

const IDENTITY = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
export function multiply(a, b) {
  const R = (m, r, c) => m[3 + r * 3 + c];
  const out = [0, 1, 2].map((r) => a[r] + R(a, r, 0) * b[0] + R(a, r, 1) * b[1] + R(a, r, 2) * b[2]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(R(a, r, 0) * R(b, 0, c) + R(a, r, 1) * R(b, 1, c) + R(a, r, 2) * R(b, 2, c));
  return out;
}
export function inverse(m) {
  const t = [m[3], m[6], m[9], m[4], m[7], m[10], m[5], m[8], m[11]];
  return [...[0, 1, 2].map((r) => -(t[r * 3] * m[0] + t[r * 3 + 1] * m[1] + t[r * 3 + 2] * m[2])), ...t];
}
// World direction of local axis k of a CFrame (column k of the rotation).
const axis = (cf, k) => [cf[3 + k], cf[6 + k], cf[9 + k]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function findSurfaceJoints(parts, view, { eps = 0.06 } = {}) {
  const boxes = [];
  for (const part of parts) {
    const cf = view.cframe(part), size = view.size(part);
    if (!Array.isArray(cf) || cf.length < 12 || !Array.isArray(size)) continue;
    boxes.push({ index: boxes.length, part, cf, half: size.map((v) => v / 2), reach: Math.hypot(...size) / 2, anchored: view.anchored(part) });
  }
  // Spatial grid on centres for normal parts; the few large ones (a
  // baseplate) are compared with every part directly.
  const CELL = 8;
  const BIG = 12; // reach above this: not in the grid
  const grid = new Map();
  const big = [];
  const key = (x, y, z) => `${x},${y},${z}`;
  for (const b of boxes) {
    if (b.reach > BIG) { big.push(b); continue; }
    const k = key(Math.floor(b.cf[0] / CELL), Math.floor(b.cf[1] / CELL), Math.floor(b.cf[2] / CELL));
    (grid.get(k) ?? grid.set(k, []).get(k)).push(b);
  }
  const span = Math.ceil((2 * BIG + eps) / CELL);
  const joints = [];
  const consider = (a, b) => {
    if (b.index <= a.index || (a.anchored && b.anchored)) return; // each pair once
    const d = [b.cf[0] - a.cf[0], b.cf[1] - a.cf[1], b.cf[2] - a.cf[2]];
    if (Math.hypot(...d) > a.reach + b.reach + eps) return;
    const found = touchingFaces(a, b, d, eps);
    if (!found) return;
    const className = jointClass(view.surface(a.part, SURFACES[found.faceA]), view.surface(b.part, SURFACES[found.faceB]));
    if (className) joints.push({ a: a.part, b: b.part, className, c0: multiply(inverse(a.cf), b.cf), c1: IDENTITY });
  };
  for (const a of boxes) {
    if (a.reach > BIG) continue;
    const gx = Math.floor(a.cf[0] / CELL), gy = Math.floor(a.cf[1] / CELL), gz = Math.floor(a.cf[2] / CELL);
    for (let dx = -span; dx <= span; dx++) for (let dy = -span; dy <= span; dy++) for (let dz = -span; dz <= span; dz++) {
      for (const b of grid.get(key(gx + dx, gy + dy, gz + dz)) ?? []) consider(a, b);
    }
  }
  // Large parts with everything (consider() keeps each pair once by index).
  // Two large parts: only from the first one's loop.
  for (const g of big) for (const b of boxes) {
    if (b.reach > BIG && b.index < g.index) continue;
    if (b.index < g.index) consider(b, g); else consider(g, b);
  }
  return joints;
}

// The faces of a and b that touch: parallel opposing normals, the two face
// planes together (within eps), and the face rectangles overlapping.
function touchingFaces(a, b, d, eps) {
  for (let fa = 0; fa < 6; fa++) {
    const [ka, sa] = FACES[fa];
    const n = axis(a.cf, ka).map((v) => v * sa);
    // Distance from a's face plane to b's nearest point along n.
    const planeA = a.half[ka];
    for (let fb = 0; fb < 6; fb++) {
      const [kb, sb] = FACES[fb];
      const m = axis(b.cf, kb).map((v) => v * sb);
      if (dot(n, m) > -0.999) continue; // must face each other
      const gap = dot(d, n) - planeA - b.half[kb];
      if (Math.abs(gap) > eps) continue;
      // Overlap of the face rectangles: project both boxes on the two
      // in-plane axes of a's face.
      let overlaps = true;
      for (let k = 0; k < 3 && overlaps; k++) {
        if (k === ka) continue;
        const u = axis(a.cf, k);
        const ra = a.half[k];
        const rb = b.half.reduce((sum, h, i) => sum + h * Math.abs(dot(axis(b.cf, i), u)), 0);
        if (Math.abs(dot(d, u)) >= ra + rb - 0.05) overlaps = false;
      }
      if (overlaps) return { faceA: fa, faceB: fb };
    }
  }
  return null;
}
