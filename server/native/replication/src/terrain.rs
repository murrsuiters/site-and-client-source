//! Smooth terrain: the voxel format of place files (SmoothGrid), the
//! server's voxel grid and the cluster packets (0x8D) that carry terrain to
//! clients (`gameserver/terrain.mjs`; the formats are described there).
//!
//! Cells are 4 studs on a side; a cell has a material (an index into
//! [`MATERIALS`], 0 = air) and an occupancy (0..255). The grid keeps 32-cell
//! chunks; clients get 16-cell network chunks.

use std::collections::{HashMap, HashSet};

/// Voxel material indexes and their Enum.Material names.
pub const MATERIALS: [&str; 23] = [
    "Air", "Water", "Grass", "Slate", "Concrete", "Brick", "Sand", "WoodPlanks", "Rock", "Glacier", "Snow", "Sandstone", "Mud", "Basalt", "Ground",
    "CrackedLava", "Asphalt", "Cobblestone", "Ice", "LeafyGrass", "Salt", "Limestone", "Pavement",
];

const LOG2: u8 = 5;
const SIDE: i32 = 32;
const CELLS: usize = 32 * 32 * 32;
const NET_LOG2: u8 = 4;
const NET_SIDE: i32 = 16;
/// Network chunks per cluster packet.
const NET_CHUNKS_PER_PACKET: usize = 64;
/// `MAX_EXTENT`: Terrain.MaxExtents in cells.
pub const MAX_EXTENT: i32 = 32000;

/// Occupancy as scripts see it from a stored byte: (b + 1) / 256.
pub fn byte_to_occupancy(b: f64) -> f64 {
    (b + 1.0) / 256.0
}

/// `occupancyToByte(f)`.
pub fn occupancy_to_byte(f: f64) -> f64 {
    rbx_net::js::max(0.0, rbx_net::js::min(255.0, rbx_net::js::round(f * 256.0) - 1.0))
}

/// A 32-cell chunk.
#[derive(Clone)]
struct Chunk {
    x: i32,
    y: i32,
    z: i32,
    mat: Box<[u8]>,
    occ: Box<[u8]>,
    /// Cell index -> the run's escape byte (kept as it is).
    extra: Option<HashMap<usize, u8>>,
    solid: u32,
    /// Made here (not read from the file): left out of SmoothGrid when empty.
    from_file: bool,
}

impl Chunk {
    fn new(x: i32, y: i32, z: i32) -> Chunk {
        Chunk { x, y, z, mat: vec![0u8; CELLS].into_boxed_slice(), occ: vec![255u8; CELLS].into_boxed_slice(), extra: None, solid: 0, from_file: true }
    }
}

fn floor_div(a: i32, b: i32) -> i32 {
    a.div_euclid(b)
}

fn modp(a: i32, b: i32) -> i32 {
    a.rem_euclid(b)
}

/// Cell indexes (in a 32-chunk) of each 16-cell network chunk, in network order.
fn sub_order() -> &'static [Vec<u32>; 8] {
    use std::sync::OnceLock;
    static ORDER: OnceLock<[Vec<u32>; 8]> = OnceLock::new();
    ORDER.get_or_init(|| {
        std::array::from_fn(|s| {
            let (ox, oy, oz) = ((s as i32 & 1) * NET_SIDE, ((s as i32 >> 1) & 1) * NET_SIDE, ((s as i32 >> 2) & 1) * NET_SIDE);
            let mut list = Vec::with_capacity(4096);
            for y in 0..NET_SIDE {
                for z in 0..NET_SIDE {
                    for x in 0..NET_SIDE {
                        list.push(((ox + x) + SIDE * ((oz + z) + SIDE * (oy + y))) as u32);
                    }
                }
            }
            list
        })
    })
}

/// A network chunk's header byte and index delta (int8, int16 or int32 as it fits).
fn write_delta(out: &mut Vec<u8>, d: [i32; 3]) {
    let width = if d.iter().all(|&v| (-128..=127).contains(&v)) {
        0
    } else if d.iter().all(|&v| (-32768..=32767).contains(&v)) {
        1
    } else {
        2
    };
    out.push(NET_LOG2 | (width << 4));
    for v in d {
        match width {
            0 => out.push(v as u8),
            1 => out.extend_from_slice(&(v as i16).to_le_bytes()),
            _ => out.extend_from_slice(&v.to_le_bytes()),
        }
    }
}

/// 0x8D, the Terrain's reference, compressed and raw sizes, zstd(chunks).
fn cluster_packet(reference: &[u8], raw: &[u8]) -> Vec<u8> {
    let compressed = crate::zstd::compress(raw);
    let mut packet = Vec::with_capacity(compressed.len() + 9 + reference.len());
    packet.push(0x8d);
    packet.extend_from_slice(reference);
    packet.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
    packet.extend_from_slice(&(raw.len() as u32).to_le_bytes());
    packet.extend_from_slice(&compressed);
    packet
}

/// Run-length codes the cells at these indexes, in this order (`writeRuns`).
fn write_runs(out: &mut Vec<u8>, c: &Chunk, indexes: impl Iterator<Item = usize> + Clone, n: usize) {
    let idx: Vec<usize> = indexes.collect();
    let mut i = 0;
    while i < n {
        let cell = idx[i];
        let (m, o) = (c.mat[cell], c.occ[cell]);
        if let Some(e) = c.extra.as_ref().and_then(|x| x.get(&cell)) {
            out.push(m | 0x80 | if o != 255 { 0x40 } else { 0 });
            if o != 255 {
                out.push(o);
            }
            out.push(0);
            out.push(*e);
            i += 1;
            continue;
        }
        let mut run = 1;
        while i + run < n && run < 256 {
            let d = idx[i + run];
            if c.mat[d] != m || c.occ[d] != o || c.extra.as_ref().is_some_and(|x| x.contains_key(&d)) {
                break;
            }
            run += 1;
        }
        out.push(m | if o != 255 { 0x40 } else { 0 } | if run > 1 { 0x80 } else { 0 });
        if o != 255 {
            out.push(o);
        }
        if run > 1 {
            out.push((run - 1) as u8);
        }
        i += run;
    }
}

/// The voxel grid (`TerrainGrid`).
#[derive(Clone, Default)]
pub struct TerrainGrid {
    chunks: HashMap<(i32, i32, i32), Chunk>,
    /// Chunks in the order they were added (the file's, then new ones).
    order: Vec<(i32, i32, i32)>,
    version: u8,
    log2: u8,
    /// Network chunks changed since the last take, in the order they changed (a JavaScript Set).
    dirty: Vec<[i32; 3]>,
    dirty_set: HashSet<[i32; 3]>,
}

impl TerrainGrid {
    pub fn new() -> TerrainGrid {
        TerrainGrid { version: 1, log2: LOG2, ..Default::default() }
    }

    /// Reads SmoothGrid bytes (`TerrainGrid.fromSmoothGrid`).
    pub fn from_smooth_grid(data: Option<&[u8]>) -> Result<TerrainGrid, String> {
        let mut grid = TerrainGrid::new();
        let Some(buf) = data else { return Ok(grid) };
        if buf.len() < 2 {
            return Ok(grid);
        }
        grid.version = buf[0];
        grid.log2 = buf[1];
        if grid.log2 != LOG2 {
            return Err(format!("SmoothGrid: chunk size 2^{} not supported", grid.log2));
        }
        let (mut p, mut cx, mut cy, mut cz) = (2usize, 0i32, 0i32, 0i32);
        while p < buf.len() {
            if p + 12 > buf.len() {
                return Err("SmoothGrid: truncated chunk header".into());
            }
            let d: [i32; 3] = std::array::from_fn(|i| i32::from_be_bytes([buf[p + i], buf[p + 3 + i], buf[p + 6 + i], buf[p + 9 + i]]));
            cx = cx.wrapping_add(d[0]);
            cy = cy.wrapping_add(d[1]);
            cz = cz.wrapping_add(d[2]);
            p += 12;
            let mut chunk = Chunk::new(cx, cy, cz);
            let mut n = 0usize;
            while n < CELLS {
                if p >= buf.len() {
                    return Err("SmoothGrid: data ends inside a chunk".into());
                }
                let head = buf[p];
                p += 1;
                let mat = head & 0x3f;
                let (mut occ, mut run, mut extra) = (255u8, 1usize, None);
                if head & 0x40 != 0 {
                    occ = *buf.get(p).unwrap_or(&0);
                    p += 1;
                }
                if head & 0x80 != 0 {
                    let c = *buf.get(p).unwrap_or(&0);
                    p += 1;
                    if c == 0 {
                        extra = Some(*buf.get(p).unwrap_or(&0));
                        p += 1;
                    }
                    run = c as usize + 1;
                }
                if n + run > CELLS {
                    return Err("SmoothGrid: run past the end of a chunk".into());
                }
                if let Some(e) = extra {
                    chunk.extra.get_or_insert_with(HashMap::new).insert(n, e);
                }
                chunk.mat[n..n + run].fill(mat);
                chunk.occ[n..n + run].fill(occ);
                if mat != 0 {
                    chunk.solid += run as u32;
                }
                n += run;
            }
            let key = (cx, cy, cz);
            if !grid.chunks.contains_key(&key) {
                grid.order.push(key);
            }
            grid.chunks.insert(key, chunk);
        }
        Ok(grid)
    }

    /// The SmoothGrid bytes (chunks with no solid cell left out unless they came from the file).
    pub fn to_smooth_grid(&self) -> Vec<u8> {
        let mut chunks: Vec<&Chunk> = self.chunks.values().filter(|c| c.solid > 0 || c.from_file).collect();
        if chunks.is_empty() {
            return Vec::new();
        }
        chunks.sort_by_key(|c| (c.x, c.y, c.z));
        let mut out = vec![self.version, self.log2];
        let (mut px, mut py, mut pz) = (0i32, 0i32, 0i32);
        for c in chunks {
            let d = [c.x.wrapping_sub(px), c.y.wrapping_sub(py), c.z.wrapping_sub(pz)];
            for byte in 0..4 {
                for v in d {
                    out.push(((v as u32) >> (24 - 8 * byte)) as u8);
                }
            }
            px = c.x;
            py = c.y;
            pz = c.z;
            write_runs(&mut out, c, 0..CELLS, CELLS);
        }
        out
    }

    /// Whether no cell is solid.
    pub fn is_empty(&self) -> bool {
        self.chunks.values().all(|c| c.solid == 0)
    }

    /// [material index, occupancy 0..255]; air reads as [0, 0].
    pub fn get(&self, x: i32, y: i32, z: i32) -> (u8, u8) {
        match self.chunks.get(&(floor_div(x, SIDE), floor_div(y, SIDE), floor_div(z, SIDE))) {
            None => (0, 0),
            Some(c) => {
                let i = (modp(x, SIDE) + SIDE * (modp(z, SIDE) + SIDE * modp(y, SIDE))) as usize;
                if c.mat[i] != 0 {
                    (c.mat[i], c.occ[i])
                } else {
                    (0, 0)
                }
            }
        }
    }

    /// Sets a cell (occupancy rounded and clamped; air is stored full).
    pub fn set(&mut self, x: i32, y: i32, z: i32, mat: u8, occ: f64) {
        let mut occ = rbx_net::js::round(occ).clamp(0.0, 255.0) as u8;
        if mat == 0 {
            occ = 255;
        }
        let key = (floor_div(x, SIDE), floor_div(y, SIDE), floor_div(z, SIDE));
        if !self.chunks.contains_key(&key) {
            if mat == 0 {
                return;
            }
            let mut c = Chunk::new(key.0, key.1, key.2);
            c.from_file = false;
            self.chunks.insert(key, c);
            self.order.push(key);
        }
        let c = self.chunks.get_mut(&key).unwrap();
        let i = (modp(x, SIDE) + SIDE * (modp(z, SIDE) + SIDE * modp(y, SIDE))) as usize;
        if c.mat[i] == mat && c.occ[i] == occ && !c.extra.as_ref().is_some_and(|e| e.contains_key(&i)) {
            return;
        }
        if c.mat[i] != 0 && mat == 0 {
            c.solid -= 1;
        } else if c.mat[i] == 0 && mat != 0 {
            c.solid += 1;
        }
        c.mat[i] = mat;
        c.occ[i] = occ;
        if let Some(e) = c.extra.as_mut() {
            e.remove(&i);
        }
        self.mark([floor_div(x, NET_SIDE), floor_div(y, NET_SIDE), floor_div(z, NET_SIDE)]);
    }

    fn mark(&mut self, key: [i32; 3]) {
        if self.dirty_set.insert(key) {
            self.dirty.push(key);
        }
    }

    /// Network chunks changed since the last call, in the order they changed.
    pub fn take_dirty(&mut self) -> Vec<[i32; 3]> {
        self.dirty_set.clear();
        std::mem::take(&mut self.dirty)
    }

    /// Calls f(x, y, z, mat, occ) for every solid cell, chunks in the order
    /// they were added, optionally only inside [lo, hi] (cells, inclusive)
    /// (`forEachSolid`).
    pub fn for_each_solid(&self, mut f: impl FnMut(i32, i32, i32, u8, u8), bounds: Option<([i32; 3], [i32; 3])>) {
        for key in &self.order {
            let Some(c) = self.chunks.get(key) else { continue };
            if c.solid == 0 {
                continue;
            }
            let (bx, by, bz) = (c.x * SIDE, c.y * SIDE, c.z * SIDE);
            if let Some((lo, hi)) = bounds {
                if bx + SIDE - 1 < lo[0] || by + SIDE - 1 < lo[1] || bz + SIDE - 1 < lo[2] || bx > hi[0] || by > hi[1] || bz > hi[2] {
                    continue;
                }
            }
            for i in 0..CELLS {
                if c.mat[i] == 0 {
                    continue;
                }
                let (x, z, y) = (bx + (i as i32 & 31), bz + ((i as i32 >> 5) & 31), by + (i as i32 >> 10));
                if let Some((lo, hi)) = bounds {
                    if x < lo[0] || y < lo[1] || z < lo[2] || x > hi[0] || y > hi[1] || z > hi[2] {
                        continue;
                    }
                }
                f(x, y, z, c.mat[i], c.occ[i]);
            }
        }
    }

    /// Every cell becomes air (`clear`).
    pub fn clear(&mut self) {
        let mut keys = Vec::new();
        for key in &self.order {
            let Some(c) = self.chunks.get(key) else { continue };
            if c.solid == 0 {
                continue;
            }
            for s in 0..8 {
                keys.push([c.x * 2 + (s & 1), c.y * 2 + ((s >> 1) & 1), c.z * 2 + ((s >> 2) & 1)]);
            }
        }
        for k in keys {
            self.mark(k);
        }
        self.chunks.clear();
        self.order.clear();
    }

    /// A copy of the cells inside [lo, hi] (cells, inclusive), same coordinates (`copy`).
    pub fn copy(&self, lo: [i32; 3], hi: [i32; 3]) -> TerrainGrid {
        let mut out = TerrainGrid::new();
        self.for_each_solid(|x, y, z, m, o| out.set(x, y, z, m, o as f64), Some((lo, hi)));
        out.take_dirty();
        out
    }

    /// Pastes region so that extents_min lands on corner; paste_empty: air in
    /// the region's extents clears what is there (`paste`).
    pub fn paste(&mut self, region: &TerrainGrid, min: [i32; 3], max: [i32; 3], corner: [i32; 3], paste_empty: bool) {
        let off = [corner[0] - min[0], corner[1] - min[1], corner[2] - min[2]];
        if paste_empty {
            let lo = [min[0] + off[0], min[1] + off[1], min[2] + off[2]];
            let hi = [max[0] + off[0], max[1] + off[1], max[2] + off[2]];
            let mut doomed = Vec::new();
            self.for_each_solid(|x, y, z, _, _| {
                if region.get(x - off[0], y - off[1], z - off[2]).0 == 0 {
                    doomed.push([x, y, z]);
                }
            }, Some((lo, hi)));
            for [x, y, z] in doomed {
                self.set(x, y, z, 0, 0.0);
            }
        }
        let mut cells = Vec::new();
        region.for_each_solid(|x, y, z, m, o| cells.push((x, y, z, m, o)), Some((min, max)));
        for (x, y, z, m, o) in cells {
            self.set(x + off[0], y + off[1], z + off[2], m, o as f64);
        }
    }

    /// Fills by a signed distance (studs, positive inside) at each cell
    /// centre: occupancy rises from 0 to 1 across one cell around the
    /// surface; mat 0 carves (`fill`).
    pub fn fill(&mut self, lo: [i32; 3], hi: [i32; 3], distance: impl Fn(f64, f64, f64) -> f64, mat: u8) {
        for y in lo[1]..=hi[1] {
            for z in lo[2]..=hi[2] {
                for x in lo[0]..=hi[0] {
                    let d = distance(4.0 * x as f64 + 2.0, 4.0 * y as f64 + 2.0, 4.0 * z as f64 + 2.0);
                    let amount = rbx_net::js::max(0.0, rbx_net::js::min(1.0, 0.5 + d / 4.0));
                    if amount < 1.0 / 256.0 {
                        continue;
                    }
                    let (m, o) = self.get(x, y, z);
                    if mat != 0 {
                        let occ = occupancy_to_byte(amount);
                        if m == mat && o as f64 >= occ {
                            continue;
                        }
                        let keep = if m != 0 { o as f64 } else { 0.0 };
                        self.set(x, y, z, mat, rbx_net::js::max(occ, keep));
                    } else if m != 0 {
                        let left = rbx_net::js::min(byte_to_occupancy(o as f64), 1.0 - amount);
                        self.set(x, y, z, if left >= 1.0 / 256.0 { m } else { 0 }, occupancy_to_byte(left));
                    }
                }
            }
        }
    }

    /// Every non-empty network chunk (for a join).
    pub fn all_net_chunks(&self) -> Vec<[i32; 3]> {
        let mut keys = Vec::new();
        for key in &self.order {
            let c = &self.chunks[key];
            if c.solid == 0 {
                continue;
            }
            for (s, order) in sub_order().iter().enumerate() {
                if order.iter().any(|&i| c.mat[i as usize] != 0) {
                    let s = s as i32;
                    keys.push([c.x * 2 + (s & 1), c.y * 2 + ((s >> 1) & 1), c.z * 2 + ((s >> 2) & 1)]);
                }
            }
        }
        keys
    }

    /// The join's cluster packets straight from SmoothGrid bytes, without
    /// keeping the grid: the same packets as
    /// `from_smooth_grid(data).cluster_packets(reference, all_net_chunks())`,
    /// but each 32-cell chunk is read, its non-empty network chunks' cells
    /// coded, and let go (NepGame's terrain is about 200 MB as a grid, a few
    /// MB coded).
    pub fn join_packets(data: Option<&[u8]>, reference: &[u8]) -> Result<Vec<Vec<u8>>, String> {
        let mut coded: HashMap<[i32; 3], Vec<u8>> = HashMap::new();
        let Some(buf) = data else { return Ok(Vec::new()) };
        if buf.len() < 2 {
            return Ok(Vec::new());
        }
        if buf[1] != LOG2 {
            return Err(format!("SmoothGrid: chunk size 2^{} not supported", buf[1]));
        }
        let (mut p, mut cx, mut cy, mut cz) = (2usize, 0i32, 0i32, 0i32);
        let mut chunk = Chunk::new(0, 0, 0);
        while p < buf.len() {
            if p + 12 > buf.len() {
                return Err("SmoothGrid: truncated chunk header".into());
            }
            let d: [i32; 3] = std::array::from_fn(|i| i32::from_be_bytes([buf[p + i], buf[p + 3 + i], buf[p + 6 + i], buf[p + 9 + i]]));
            cx = cx.wrapping_add(d[0]);
            cy = cy.wrapping_add(d[1]);
            cz = cz.wrapping_add(d[2]);
            p += 12;
            chunk.x = cx;
            chunk.y = cy;
            chunk.z = cz;
            chunk.mat.fill(0);
            chunk.occ.fill(255);
            chunk.extra = None;
            chunk.solid = 0;
            let mut n = 0usize;
            while n < CELLS {
                if p >= buf.len() {
                    return Err("SmoothGrid: data ends inside a chunk".into());
                }
                let head = buf[p];
                p += 1;
                let mat = head & 0x3f;
                let (mut occ, mut run, mut extra) = (255u8, 1usize, None);
                if head & 0x40 != 0 {
                    occ = *buf.get(p).unwrap_or(&0);
                    p += 1;
                }
                if head & 0x80 != 0 {
                    let c = *buf.get(p).unwrap_or(&0);
                    p += 1;
                    if c == 0 {
                        extra = Some(*buf.get(p).unwrap_or(&0));
                        p += 1;
                    }
                    run = c as usize + 1;
                }
                if n + run > CELLS {
                    return Err("SmoothGrid: run past the end of a chunk".into());
                }
                if let Some(e) = extra {
                    chunk.extra.get_or_insert_with(HashMap::new).insert(n, e);
                }
                chunk.mat[n..n + run].fill(mat);
                chunk.occ[n..n + run].fill(occ);
                if mat != 0 {
                    chunk.solid += run as u32;
                }
                n += run;
            }
            // A chunk given again replaces the earlier one (as the grid's map does).
            for s in 0..8i32 {
                coded.remove(&[cx * 2 + (s & 1), cy * 2 + ((s >> 1) & 1), cz * 2 + ((s >> 2) & 1)]);
            }
            if chunk.solid == 0 {
                continue;
            }
            for (s, order) in sub_order().iter().enumerate() {
                if !order.iter().any(|&i| chunk.mat[i as usize] != 0) {
                    continue;
                }
                let s = s as i32;
                let mut runs = Vec::new();
                write_runs(&mut runs, &chunk, order.iter().map(|&i| i as usize), order.len());
                coded.insert([cx * 2 + (s & 1), cy * 2 + ((s >> 1) & 1), cz * 2 + ((s >> 2) & 1)], runs);
            }
        }
        let mut keys: Vec<[i32; 3]> = coded.keys().copied().collect();
        keys.sort();
        let mut packets = Vec::new();
        for group in keys.chunks(NET_CHUNKS_PER_PACKET) {
            let mut out = Vec::new();
            let (mut px, mut py, mut pz) = (0i32, 0i32, 0i32);
            for key in group {
                let [nx, ny, nz] = *key;
                let d = [nx - px, ny - py, nz - pz];
                px = nx;
                py = ny;
                pz = nz;
                write_delta(&mut out, d);
                out.push(0);
                out.extend_from_slice(&coded[key]);
                out.push(0);
            }
            packets.push(cluster_packet(reference, &out));
        }
        Ok(packets)
    }

    /// Cluster packets (0x8D) for these network chunks of the Terrain with this reference (`clusterPackets`).
    pub fn cluster_packets(&self, reference: &[u8], net_keys: &[[i32; 3]]) -> Vec<Vec<u8>> {
        let mut list: Vec<[i32; 3]> = net_keys.to_vec();
        list.sort();
        let mut packets = Vec::new();
        for group in list.chunks(NET_CHUNKS_PER_PACKET) {
            let mut out = Vec::new();
            let (mut px, mut py, mut pz) = (0i32, 0i32, 0i32);
            for &[nx, ny, nz] in group {
                let d = [nx - px, ny - py, nz - pz];
                px = nx;
                py = ny;
                pz = nz;
                write_delta(&mut out, d);
                let c = self.chunks.get(&(floor_div(nx, 2), floor_div(ny, 2), floor_div(nz, 2)));
                let s = (modp(nx, 2) | (modp(ny, 2) << 1) | (modp(nz, 2) << 2)) as usize;
                let order = &sub_order()[s];
                let empty = match c {
                    None => true,
                    Some(c) => !order.iter().any(|&i| c.mat[i as usize] != 0),
                };
                out.push(empty as u8);
                if !empty {
                    write_runs(&mut out, c.unwrap(), order.iter().map(|&i| i as usize), order.len());
                }
                out.push(0);
            }
            packets.push(cluster_packet(reference, &out));
        }
        packets
    }
}
