//! Terrain's script API on the server (`gameserver/terrain-api.mjs`): Workspace.Terrain and TerrainRegion on rbx-replication's voxel
//! grid. Changes mark the grid's network chunks dirty and tell the
//! DataModel (a terrain change), so live replication sends them; the grid
//! is written back to the Terrain's SmoothGrid (not as a change), where
//! replication reads it.

use crate::json::{self, Js, Obj};
use crate::runtime::{enum_out, ref_of, Runtime, R};
use crate::values::*;
use rbx_model::{sym, DataModel, NodeId, Text, Value};
use rbx_replication::terrain::{byte_to_occupancy, occupancy_to_byte, TerrainGrid, MATERIALS, MAX_EXTENT};

/// A terrain hit along a ray.
pub struct TerrainHit {
    pub t: f64,
    pub normal: [f64; 3],
    pub material: Js,
}

fn smooth_grid_bytes(m: &DataModel, n: NodeId) -> (Option<Vec<u8>>, Option<Value>) {
    match m.get(n, sym("SmoothGrid")) {
        Some(Value::Str(t)) => (Some(t.latin1_bytes().into_owned()), Some(Value::Str(t))),
        other => (None, other),
    }
}

impl Runtime {
    /// `gridOf(node)`: the node's voxel grid, decoded from its SmoothGrid once.
    pub(crate) fn grid_of(&mut self, m: &DataModel, n: NodeId) -> &mut TerrainGrid {
        let is_terrain = m.class_name(n) == "Terrain";
        let (bytes, source) = smooth_grid_bytes(m, n);
        let fresh = match self.grids.get(&n) {
            Some((_, s)) => !(is_terrain || *s == source),
            None => true,
        };
        if fresh {
            let grid = TerrainGrid::from_smooth_grid(bytes.as_deref()).unwrap_or_else(|e| {
                eprintln!("[terrain] {e}");
                TerrainGrid::new()
            });
            self.grids.insert(n, (grid, source));
        }
        &mut self.grids.get_mut(&n).unwrap().0
    }

    fn voxel_material(&self, v: &Js) -> R<u8> {
        let name = match v {
            Js::Num(n) => self.api.enum_item_name("Material", *n),
            Js::Str(s) => Some(s.to_string()),
            _ => None,
        };
        let index = name.as_ref().and_then(|n| MATERIALS.iter().position(|m| m == n));
        match index {
            Some(i) => Ok(i as u8),
            None => Err(format!("Material {} is not valid for terrain", name.unwrap_or_else(|| v.to_js_string()))),
        }
    }

    fn material_enum(&self, index: u8) -> Js {
        let name = MATERIALS[index as usize];
        let v = self.api.enum_item_value("Material", name).map(Js::Num).unwrap_or(Js::Undef);
        json::obj([("$enum", Js::from(format!("Material.{name}"))), ("v", v)])
    }

    /// The grid changed: its dirty chunks go to replication.
    fn terrain_done(&mut self, m: &mut DataModel, n: NodeId) {
        let grid = &mut self.grids.get_mut(&n).unwrap().0;
        let keys = grid.take_dirty();
        if keys.is_empty() {
            return;
        }
        let bytes = grid.to_smooth_grid();
        let text = Value::Str(Text::latin1(&bytes));
        m.put(n, sym("SmoothGrid"), text.clone());
        if let Some(e) = self.grids.get_mut(&n) {
            e.1 = Some(text);
        }
        m.terrain_changed(n, keys);
        self.pump(m);
    }
}

fn v3(v: &Js, what: &str) -> R<[f64; 3]> {
    match v {
        Js::Arr(a) if a.len() >= 3 && a[..3].iter().all(|x| matches!(x, Js::Num(_))) => Ok([a[0].to_number(), a[1].to_number(), a[2].to_number()]),
        _ => Err(format!("Unable to cast value to {what}")),
    }
}

fn cframe(v: &Js) -> R<Vec<f64>> {
    match v {
        Js::Arr(a) if a.len() >= 3 && a[..3].iter().all(|x| matches!(x, Js::Num(_))) => Ok(a.iter().map(Js::to_number).collect()),
        _ => Err("Unable to cast value to CFrame".into()),
    }
}

/// Region3 ($r3) and Region3int16 ($r3i) arrive as [[min], [max]].
fn region(v: &Js, what: &str) -> R<([f64; 3], [f64; 3])> {
    let r = if !v.get("$r3").is_nullish() { v.get("$r3") } else if !v.get("$r3i").is_nullish() { v.get("$r3i") } else { v };
    match r {
        Js::Arr(a) if a.len() == 2 && matches!(a[0], Js::Arr(_)) && matches!(a[1], Js::Arr(_)) => {
            let p = |x: &Js| [x.at(0).to_number(), x.at(1).to_number(), x.at(2).to_number()];
            Ok((p(&a[0]), p(&a[1])))
        }
        _ => Err(format!("Unable to cast value to {what}")),
    }
}

/// A Region3 in studs, on the 4-stud grid, as inclusive cell bounds.
fn cells_of(v: &Js, resolution: &Js) -> R<([i32; 3], [i32; 3], [i32; 3])> {
    if resolution.to_number() != 4.0 {
        return Err("Only resolution 4 is supported".into());
    }
    let (min, max) = region(v, "Region3")?;
    for x in min.iter().chain(max.iter()) {
        if (x / 4.0 - rbx_net::js::round(x / 4.0)).abs() > 1e-4 {
            return Err("Region has to be aligned to the grid (use Region3:ExpandToGrid)".into());
        }
    }
    let lo = min.map(|x| rbx_net::js::round(x / 4.0) as i32);
    let hi = max.map(|x| rbx_net::js::round(x / 4.0) as i32 - 1);
    let size = [0, 1, 2].map(|i| (hi[i] - lo[i] + 1).max(0));
    Ok((lo, hi, size))
}

fn to_local(cf: &[f64], x: f64, y: f64, z: f64) -> [f64; 3] {
    let g = |i: usize| cf.get(i).copied().unwrap_or(f64::NAN);
    let (dx, dy, dz) = (x - g(0), y - g(1), z - g(2));
    [g(3) * dx + g(6) * dy + g(9) * dz, g(4) * dx + g(7) * dy + g(10) * dz, g(5) * dx + g(8) * dy + g(11) * dz]
}

/// Signed distance, positive inside, of a box of half sizes h at the origin.
fn box_inside(p: [f64; 3], h: [f64; 3]) -> f64 {
    let q = [p[0].abs() - h[0], p[1].abs() - h[1], p[2].abs() - h[2]];
    let outside = rbx_net::js::hypot(&[rbx_net::js::max(q[0], 0.0), rbx_net::js::max(q[1], 0.0), rbx_net::js::max(q[2], 0.0)]);
    -(outside + rbx_net::js::min(rbx_net::js::max(rbx_net::js::max(q[0], q[1]), q[2]), 0.0))
}

/// World-space bounding cells of a box (CFrame, size).
fn box_cells(cf: &[f64], size: [f64; 3]) -> ([i32; 3], [i32; 3]) {
    let g = |i: usize| cf.get(i).copied().unwrap_or(f64::NAN);
    let h = size.map(|v| v.abs() / 2.0);
    let ext = [0, 1, 2].map(|i| g(3 + i * 3).abs() * h[0] + g(4 + i * 3).abs() * h[1] + g(5 + i * 3).abs() * h[2]);
    let lo = [0, 1, 2].map(|i| ((g(i) - ext[i]) / 4.0).floor() as i32 - 1);
    let hi = [0, 1, 2].map(|i| ((g(i) + ext[i]) / 4.0).floor() as i32 + 1);
    (lo, hi)
}

fn too_big(lo: [i32; 3], hi: [i32; 3]) -> bool {
    (hi[0] - lo[0] + 1) as f64 * (hi[1] - lo[1] + 1) as f64 * (hi[2] - lo[2] + 1) as f64 > 64e6
}

/// A Terrain or TerrainRegion method; None when it isn't one.
pub(crate) fn terrain_call(r: &mut Runtime, m: &mut DataModel, n: NodeId, name: &str, args: &[Js]) -> R<Option<Js>> {
    let class = m.class_name(n);
    let a = |i: usize| args.get(i).cloned().unwrap_or(Js::Undef);
    if class == "TerrainRegion" {
        if name == "ConvertToSmooth" || name == "ApplyTransform" {
            return Ok(Some(Js::Null));
        }
        return Ok(None);
    }
    if class != "Terrain" {
        return Ok(None);
    }
    r.grid_of(m, n);
    macro_rules! grid {
        () => {
            &mut r.grids.get_mut(&n).unwrap().0
        };
    }
    let out = match name {
        "Clear" => {
            grid!().clear();
            r.terrain_done(m, n);
            Js::Null
        }
        "CellCenterToWorld" => {
            let v: Vec<f64> = args.iter().map(Js::to_number).collect();
            let g = |i: usize| v.get(i).copied().unwrap_or(f64::NAN);
            json::obj([("$v3", Js::nums(&[4.0 * g(0) + 2.0, 4.0 * g(1) + 2.0, 4.0 * g(2) + 2.0]))])
        }
        "CellCornerToWorld" => {
            let v: Vec<f64> = args.iter().map(Js::to_number).collect();
            let g = |i: usize| v.get(i).copied().unwrap_or(f64::NAN);
            json::obj([("$v3", Js::nums(&[4.0 * g(0), 4.0 * g(1), 4.0 * g(2)]))])
        }
        "WorldToCell" | "WorldToCellPreferSolid" | "WorldToCellPreferEmpty" => {
            let p = v3(&a(0), "Vector3")?;
            json::obj([("$v3", Js::nums(&p.map(|v| (v / 4.0).floor())))])
        }
        "GetMaterialColor" => {
            let index = r.voxel_material(&a(0))? as usize;
            let colors = m.get(n, sym("MaterialColors"));
            let bytes = match &colors {
                Some(Value::Str(t)) => Some(t.latin1_bytes().into_owned()),
                Some(Value::Bytes(b)) => Some(b.bytes().into_owned()),
                _ => None,
            };
            let rgb = bytes.filter(|b| b.len() >= 3 * (index + 1)).map(|b| [b[3 * index], b[3 * index + 1], b[3 * index + 2]]).unwrap_or([0, 0, 0]);
            json::obj([("$c3", Js::nums(&rgb.map(|c| c as f64 / 255.0)))])
        }
        "SetMaterialColor" => {
            let index = r.voxel_material(&a(0))? as usize;
            let c = v3(&a(1), "Color3")?.map(|v| rbx_net::js::max(0.0, rbx_net::js::min(255.0, rbx_net::js::round(v * 255.0))) as u8);
            let mut buf = vec![0u8; 69];
            if let Some(Value::Str(t)) = m.get(n, sym("MaterialColors")) {
                let old = t.latin1_bytes();
                let k = old.len().min(69);
                buf[..k].copy_from_slice(&old[..k]);
            }
            buf[3 * index..3 * index + 3].copy_from_slice(&c);
            r.set(m, n, "MaterialColors", Value::Str(Text::latin1(&buf)));
            Js::Null
        }
        "ReadVoxels" => {
            let (lo, _, size) = cells_of(&a(0), &a(1))?;
            if size[0] as f64 * size[1] as f64 * size[2] as f64 > 4e6 {
                return Err("Region is too large".into());
            }
            let (mut mats, mut occs) = (Vec::new(), Vec::new());
            let grid = &r.grids.get(&n).unwrap().0;
            for x in 0..size[0] {
                for y in 0..size[1] {
                    for z in 0..size[2] {
                        let (mt, o) = grid.get(lo[0] + x, lo[1] + y, lo[2] + z);
                        mats.push(r.api.enum_item_value("Material", MATERIALS[mt as usize]).map(Js::Num).unwrap_or(Js::Undef));
                        occs.push(Js::Num(if mt != 0 { byte_to_occupancy(o as f64) } else { 0.0 }));
                    }
                }
            }
            let sz = Js::nums(&size.map(|v| v as f64));
            json::obj([
                ("$tuple", Js::arr(vec![json::obj([("$vox", json::obj([("size", sz.clone()), ("material", Js::Bool(true)), ("v", Js::arr(mats))]))]), json::obj([("$vox", json::obj([("size", sz), ("v", Js::arr(occs))]))])])),
                ("n", Js::Num(2.0)),
            ])
        }
        "WriteVoxels" => {
            let (lo, _, size) = cells_of(&a(0), &a(1))?;
            let (mats, occs) = (a(2), a(3));
            if !matches!(mats, Js::Arr(_)) || !matches!(occs, Js::Arr(_)) {
                return Err("WriteVoxels expects material and occupancy arrays".into());
            }
            for x in 0..size[0] as usize {
                for y in 0..size[1] as usize {
                    for z in 0..size[2] as usize {
                        let mv = mats.at(x).at(y).at(z).clone();
                        let ov = occs.at(x).at(y).at(z).clone();
                        if matches!(mv, Js::Undef) || matches!(ov, Js::Undef) {
                            r.terrain_done(m, n);
                            return Err("Bad array size: material and occupancy arrays must match the region".into());
                        }
                        let index = r.voxel_material(&mv)?;
                        let o = ov.to_number();
                        let amount = rbx_net::js::max(0.0, rbx_net::js::min(1.0, if o == 0.0 || o.is_nan() { 0.0 } else { o }));
                        grid!().set(lo[0] + x as i32, lo[1] + y as i32, lo[2] + z as i32, if amount >= 1.0 / 256.0 { index } else { 0 }, occupancy_to_byte(amount));
                    }
                }
            }
            r.terrain_done(m, n);
            Js::Null
        }
        "FillBlock" => {
            let cf = cframe(&a(0))?;
            let size = v3(&a(1), "Vector3")?;
            let mat = r.voxel_material(&a(2))?;
            let (lo, hi) = box_cells(&cf, size);
            if too_big(lo, hi) {
                return Err("Region is too large".into());
            }
            let h = size.map(|v| v.abs() / 2.0);
            grid!().fill(lo, hi, |x, y, z| box_inside(to_local(&cf, x, y, z), h), mat);
            r.terrain_done(m, n);
            Js::Null
        }
        "FillBall" => {
            let c = v3(&a(0), "Vector3")?;
            let rad = a(1).to_number().abs();
            let mat = r.voxel_material(&a(2))?;
            let lo = c.map(|v| ((v - rad) / 4.0).floor() as i32 - 1);
            let hi = c.map(|v| ((v + rad) / 4.0).floor() as i32 + 1);
            if too_big(lo, hi) {
                return Err("Region is too large".into());
            }
            grid!().fill(lo, hi, |x, y, z| rad - rbx_net::js::hypot(&[x - c[0], y - c[1], z - c[2]]), mat);
            r.terrain_done(m, n);
            Js::Null
        }
        "FillCylinder" => {
            let cf = cframe(&a(0))?;
            let height = a(1).to_number().abs();
            let rad = a(2).to_number().abs();
            let mat = r.voxel_material(&a(3))?;
            let (lo, hi) = box_cells(&cf, [2.0 * rad, height, 2.0 * rad]);
            if too_big(lo, hi) {
                return Err("Region is too large".into());
            }
            grid!().fill(lo, hi, |x, y, z| {
                let p = to_local(&cf, x, y, z);
                let radial = rad - rbx_net::js::hypot(&[p[0], p[2]]);
                let axial = height / 2.0 - p[1].abs();
                if radial < 0.0 && axial < 0.0 { -rbx_net::js::hypot(&[radial, axial]) } else { rbx_net::js::min(radial, axial) }
            }, mat);
            r.terrain_done(m, n);
            Js::Null
        }
        "FillWedge" => {
            let cf = cframe(&a(0))?;
            let size = v3(&a(1), "Vector3")?;
            let mat = r.voxel_material(&a(2))?;
            let (lo, hi) = box_cells(&cf, size);
            if too_big(lo, hi) {
                return Err("Region is too large".into());
            }
            let h = size.map(|v| v.abs() / 2.0);
            let nn = [0.0, 1.0 / rbx_net::js::max(h[1], 1e-6), -1.0 / rbx_net::js::max(h[2], 1e-6)];
            let len = rbx_net::js::hypot(&[nn[1], nn[2]]);
            grid!().fill(lo, hi, |x, y, z| {
                let p = to_local(&cf, x, y, z);
                let plane = -(nn[1] * p[1] + nn[2] * p[2]) / len;
                rbx_net::js::min(box_inside(p, h), plane)
            }, mat);
            r.terrain_done(m, n);
            Js::Null
        }
        "FillRegion" => {
            let (lo, hi, _) = cells_of(&a(0), &a(1))?;
            let mat = r.voxel_material(&a(2))?;
            if too_big(lo, hi) {
                return Err("Region is too large".into());
            }
            let g = grid!();
            for y in lo[1]..=hi[1] {
                for z in lo[2]..=hi[2] {
                    for x in lo[0]..=hi[0] {
                        g.set(x, y, z, mat, 255.0);
                    }
                }
            }
            r.terrain_done(m, n);
            Js::Null
        }
        "ReplaceMaterial" => {
            let (lo, hi, _) = cells_of(&a(0), &a(1))?;
            let from = r.voxel_material(&a(2))?;
            let to = r.voxel_material(&a(3))?;
            let mut hits = Vec::new();
            grid!().for_each_solid(|x, y, z, mt, o| if mt == from { hits.push((x, y, z, o)) }, Some((lo, hi)));
            let g = grid!();
            for (x, y, z, o) in hits {
                g.set(x, y, z, to, if to != 0 { o as f64 } else { 0.0 });
            }
            r.terrain_done(m, n);
            Js::Null
        }
        "CopyRegion" => {
            let (min, max) = region(&a(0), "Region3int16")?;
            let (mi, ma) = (min.map(|v| v as i32), max.map(|v| v as i32));
            let copy = grid!().copy(mi, ma);
            let out = r.new_instance(m, "TerrainRegion");
            m.put(out, sym("Name"), Value::str("TerrainRegion"));
            m.put(out, sym("ExtentsMin"), Value::Vector3(min));
            m.put(out, sym("ExtentsMax"), Value::Vector3(max));
            let text = Value::Str(Text::latin1(&copy.to_smooth_grid()));
            m.put(out, sym("SmoothGrid"), text.clone());
            r.grids.insert(out, (copy, Some(text)));
            ref_of(out)
        }
        "PasteRegion" => {
            let Some(source) = a(0).as_node().filter(|&s| m.class_name(s) == "TerrainRegion") else {
                return Err("Unable to cast value to TerrainRegion".into());
            };
            let corner = v3(&a(1), "Vector3int16")?;
            let ext = |k: &str| m.get(source, sym(k)).as_ref().and_then(array_numbers).map(|v| [0, 1, 2].map(|i| v.get(i).copied().unwrap_or(0.0) as i32)).unwrap_or([0, 0, 0]);
            let (min, max) = (ext("ExtentsMin"), ext("ExtentsMax"));
            let region = r.grid_of(m, source).clone();
            grid!().paste(&region, min, max, corner.map(|v| v as i32), a(2).truthy());
            r.terrain_done(m, n);
            Js::Null
        }
        "CountCells" => {
            let mut count = 0;
            grid!().for_each_solid(|_, _, _, _, _| count += 1, None);
            Js::Num(count as f64)
        }
        "ReadVoxelChannels" => {
            let (lo, _, size) = cells_of(&a(0), &a(1))?;
            let wanted: Vec<String> = match a(2) {
                Js::Arr(w) => w.iter().map(Js::to_js_string).collect(),
                _ => vec!["SolidMaterial".into(), "SolidOccupancy".into(), "LiquidOccupancy".into()],
            };
            let grid = &r.grids.get(&n).unwrap().0;
            let mut result = Obj::new();
            for channel in wanted {
                let mut v = Vec::new();
                for x in 0..size[0] {
                    for y in 0..size[1] {
                        for z in 0..size[2] {
                            let (mt, o) = grid.get(lo[0] + x, lo[1] + y, lo[2] + z);
                            let water = mt == 1;
                            match channel.as_str() {
                                "SolidMaterial" => v.push(r.api.enum_item_value("Material", MATERIALS[if water { 0 } else { mt as usize }]).map(Js::Num).unwrap_or(Js::Undef)),
                                "SolidOccupancy" => v.push(Js::Num(if water || mt == 0 { 0.0 } else { byte_to_occupancy(o as f64) })),
                                "LiquidOccupancy" => v.push(Js::Num(if water { byte_to_occupancy(o as f64) } else { 0.0 })),
                                _ => {}
                            }
                        }
                    }
                }
                let sz = Js::nums(&size.map(|v| v as f64));
                result.set(&channel, json::obj([("$vox", json::obj([("size", sz), ("material", Js::Bool(channel == "SolidMaterial")), ("v", Js::arr(v))]))]));
            }
            Js::object(result)
        }
        _ => return Ok(None),
    };
    Ok(Some(out))
}

/// Terrain and TerrainRegion properties that aren't stored (MaxExtents, SizeInCells, IsSmooth).
pub(crate) fn terrain_property(_r: &mut Runtime, m: &DataModel, n: NodeId, key: &str) -> Option<Js> {
    let class = m.class_name(n);
    if class == "Terrain" && key == "MaxExtents" {
        let e = MAX_EXTENT as f64;
        return Some(json::obj([("$r3i", Js::arr(vec![Js::nums(&[-e, -e, -e]), Js::nums(&[e, e, e])]))]));
    }
    if class == "Terrain" && key == "IsSmooth" {
        return Some(Js::Bool(true));
    }
    if class == "TerrainRegion" {
        if key == "IsSmooth" {
            return Some(Js::Bool(true));
        }
        if key == "SizeInCells" {
            let ext = |k: &str| m.get(n, sym(k)).as_ref().and_then(array_numbers).unwrap_or_else(|| vec![0.0, 0.0, 0.0]);
            let (min, max) = (ext("ExtentsMin"), ext("ExtentsMax"));
            let v: Vec<f64> = max.iter().enumerate().map(|(i, v)| v - min.get(i).copied().unwrap_or(f64::NAN)).collect();
            return Some(json::obj([("$v3", Js::nums(&v))]));
        }
    }
    None
}

/// Terrain along a ray (`raycastTerrain`): the first cell at least half full.
pub(crate) fn raycast_terrain(r: &mut Runtime, m: &DataModel, terrain: NodeId, origin: [f64; 3], direction: [f64; 3], ignore_water: bool) -> Option<TerrainHit> {
    r.grid_of(m, terrain);
    let grid = &r.grids.get(&terrain).unwrap().0;
    if grid.is_empty() {
        return None;
    }
    let mut cell = origin.map(|v| (v / 4.0).floor());
    let step = direction.map(|d| if d > 0.0 { 1.0 } else if d < 0.0 { -1.0 } else { 0.0 });
    let t_delta = direction.map(|d| if d != 0.0 { (4.0 / d).abs() } else { f64::INFINITY });
    let mut t_max = [0, 1, 2].map(|i| {
        let d = direction[i];
        if d == 0.0 {
            return f64::INFINITY;
        }
        let edge = (cell[i] + if d > 0.0 { 1.0 } else { 0.0 }) * 4.0;
        (edge - origin[i]) / d
    });
    let (mut t, mut axis) = (0.0f64, -1i32);
    let length = rbx_net::js::hypot(&direction);
    let max_steps = (length / 4.0).ceil() * 3.0 + 6.0;
    let mut i = 0.0;
    while i < max_steps && t <= 1.0 {
        let (mt, o) = grid.get(cell[0] as i32, cell[1] as i32, cell[2] as i32);
        if mt != 0 && o >= 128 && !(ignore_water && mt == 1) {
            let mut normal = [0.0; 3];
            if axis >= 0 {
                normal[axis as usize] = -step[axis as usize];
            } else {
                normal[1] = 1.0;
            }
            let material = r.material_enum(mt);
            return Some(TerrainHit { t, normal, material });
        }
        axis = if t_max[0] < t_max[1] { if t_max[0] < t_max[2] { 0 } else { 2 } } else if t_max[1] < t_max[2] { 1 } else { 2 };
        let a = axis as usize;
        t = t_max[a];
        t_max[a] += t_delta[a];
        cell[a] += step[a];
        i += 1.0;
    }
    None
}

#[allow(dead_code)]
fn unused(r: &Runtime) -> Js {
    enum_out(&r.api, "Material", 0.0)
}
