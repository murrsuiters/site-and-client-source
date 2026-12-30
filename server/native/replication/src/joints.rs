//! Surface joints (`gameserver/joints.mjs`): old places hold buildings
//! together with part surfaces (Studs on Inlet, Weld, Glue), which become
//! joints when the place loads. Same arithmetic as the JavaScript (V8's
//! `Math.hypot`), so the same joints come out in the same order.

use std::collections::HashMap;

use rbx_net::js;

/// The identity CFrame.
pub const IDENTITY: [f64; 12] = [0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.];

/// `multiply(a, b)`: a * b.
pub fn multiply(a: &[f64; 12], b: &[f64; 12]) -> [f64; 12] {
    let r = |m: &[f64; 12], row: usize, col: usize| m[3 + row * 3 + col];
    let mut out = [0.0; 12];
    for row in 0..3 {
        out[row] = a[row] + r(a, row, 0) * b[0] + r(a, row, 1) * b[1] + r(a, row, 2) * b[2];
    }
    for row in 0..3 {
        for col in 0..3 {
            out[3 + row * 3 + col] = r(a, row, 0) * r(b, 0, col) + r(a, row, 1) * r(b, 1, col) + r(a, row, 2) * r(b, 2, col);
        }
    }
    out
}

/// `inverse(m)` of a rigid CFrame.
pub fn inverse(m: &[f64; 12]) -> [f64; 12] {
    let t = [m[3], m[6], m[9], m[4], m[7], m[10], m[5], m[8], m[11]];
    let mut out = [0.0; 12];
    for row in 0..3 {
        out[row] = -(t[row * 3] * m[0] + t[row * 3 + 1] * m[1] + t[row * 3 + 2] * m[2]);
    }
    out[3..].copy_from_slice(&t);
    out
}

/// A part as the joint finder reads it.
pub struct PartView {
    /// CFrame, if it is one.
    pub cframe: Option<[f64; 12]>,
    /// size (or Size), if it is an array.
    pub size: Option<Vec<f64>>,
    /// The six surfaces (Right, Top, Back, Left, Bottom, Front), `Number(value ?? 0)`.
    pub surfaces: [f64; 6],
    pub anchored: bool,
}

/// A joint between parts a and b (indexes into the parts given).
pub struct Joint {
    pub a: usize,
    pub b: usize,
    pub class: &'static str,
    pub c0: [f64; 12],
}

fn joint_class(s1: f64, s2: f64) -> Option<&'static str> {
    if s1 == 2.0 || s2 == 2.0 {
        return if s1 == 0.0 || s2 == 0.0 || s1 == 10.0 || s2 == 10.0 { None } else { Some("Weld") };
    }
    if s1 == 1.0 || s2 == 1.0 {
        return Some("Weld");
    }
    let snap = |s: f64| s == 3.0 || s == 4.0 || s == 5.0;
    if !snap(s1) || !snap(s2) {
        return None;
    }
    if (s1 == 3.0 && s2 == 3.0) || (s1 == 4.0 && s2 == 4.0) {
        return None;
    }
    Some("Snap")
}

const FACES: [(usize, f64); 6] = [(0, 1.0), (1, 1.0), (2, 1.0), (0, -1.0), (1, -1.0), (2, -1.0)];

fn axis(cf: &[f64; 12], k: usize) -> [f64; 3] {
    [cf[3 + k], cf[6 + k], cf[9 + k]]
}

fn dot(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

struct Box3 {
    index: usize,
    part: usize,
    cf: [f64; 12],
    half: Vec<f64>,
    reach: f64,
    anchored: bool,
}

impl Box3 {
    fn half(&self, k: usize) -> f64 {
        self.half.get(k).copied().unwrap_or(f64::NAN)
    }
}

fn touching_faces(a: &Box3, b: &Box3, d: &[f64; 3], eps: f64) -> Option<(usize, usize)> {
    for (fa, &(ka, sa)) in FACES.iter().enumerate() {
        let n = axis(&a.cf, ka).map(|v| v * sa);
        let plane_a = a.half(ka);
        for (fb, &(kb, sb)) in FACES.iter().enumerate() {
            let m = axis(&b.cf, kb).map(|v| v * sb);
            if dot(&n, &m) > -0.999 {
                continue;
            }
            let gap = dot(d, &n) - plane_a - b.half(kb);
            if gap.abs() > eps {
                continue;
            }
            let mut overlaps = true;
            for k in 0..3 {
                if !overlaps {
                    break;
                }
                if k == ka {
                    continue;
                }
                let u = axis(&a.cf, k);
                let ra = a.half(k);
                let mut rb = 0.0;
                for (i, h) in b.half.iter().enumerate() {
                    rb += h * dot(&axis(&b.cf, i.min(2)), &u).abs();
                }
                if dot(d, &u).abs() >= ra + rb - 0.05 {
                    overlaps = false;
                }
            }
            if overlaps {
                return Some((fa, fb));
            }
        }
    }
    None
}

/// A grid key as JavaScript's `${x},${y},${z}` of floored numbers (NaN, ±0 as there).
fn key_part(v: f64) -> u64 {
    if v.is_nan() {
        u64::MAX
    } else if v == 0.0 {
        0
    } else {
        v.to_bits()
    }
}

/// `findSurfaceJoints(parts, view)`: joints in the order the JavaScript finds them.
pub fn find_surface_joints(parts: &[PartView]) -> Vec<Joint> {
    let eps = 0.06;
    let mut boxes: Vec<Box3> = Vec::new();
    for (i, p) in parts.iter().enumerate() {
        let (Some(cf), Some(size)) = (p.cframe, p.size.as_ref()) else { continue };
        boxes.push(Box3 { index: boxes.len(), part: i, cf, half: size.iter().map(|v| v / 2.0).collect(), reach: js::hypot(size) / 2.0, anchored: p.anchored });
    }
    const CELL: f64 = 8.0;
    const BIG: f64 = 12.0;
    let key = |x: f64, y: f64, z: f64| (key_part(x), key_part(y), key_part(z));
    let mut grid: HashMap<(u64, u64, u64), Vec<usize>> = HashMap::new();
    let mut big: Vec<usize> = Vec::new();
    for b in &boxes {
        // `b.reach > BIG` (NaN is not).
        if b.reach > BIG {
            big.push(b.index);
            continue;
        }
        let k = key((b.cf[0] / CELL).floor(), (b.cf[1] / CELL).floor(), (b.cf[2] / CELL).floor());
        grid.entry(k).or_default().push(b.index);
    }
    let span = ((2.0 * BIG + eps) / CELL).ceil() as i64;
    let mut joints = Vec::new();
    let consider = |a: &Box3, b: &Box3, joints: &mut Vec<Joint>| {
        if b.index <= a.index || (a.anchored && b.anchored) {
            return;
        }
        let d = [b.cf[0] - a.cf[0], b.cf[1] - a.cf[1], b.cf[2] - a.cf[2]];
        if js::hypot(&d) > a.reach + b.reach + eps {
            return;
        }
        let Some((fa, fb)) = touching_faces(a, b, &d, eps) else { return };
        if let Some(class) = joint_class(parts[a.part].surfaces[fa], parts[b.part].surfaces[fb]) {
            joints.push(Joint { a: a.part, b: b.part, class, c0: multiply(&inverse(&a.cf), &b.cf) });
        }
    };
    for a in &boxes {
        if a.reach > BIG {
            continue;
        }
        let (gx, gy, gz) = ((a.cf[0] / CELL).floor(), (a.cf[1] / CELL).floor(), (a.cf[2] / CELL).floor());
        for dx in -span..=span {
            for dy in -span..=span {
                for dz in -span..=span {
                    if let Some(list) = grid.get(&key(gx + dx as f64, gy + dy as f64, gz + dz as f64)) {
                        for &b in list {
                            consider(a, &boxes[b], &mut joints);
                        }
                    }
                }
            }
        }
    }
    for &g in &big {
        for b in &boxes {
            if b.reach > BIG && b.index < g {
                continue;
            }
            if b.index < g {
                consider(b, &boxes[g], &mut joints);
            } else {
                consider(&boxes[g], b, &mut joints);
            }
        }
    }
    joints
}
