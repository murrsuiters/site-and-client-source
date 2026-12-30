// Smooth terrain: the voxel format of place files, the server's voxel grid,
// and the cluster packets that carry terrain to clients.
//
// Cells are 4 studs on a side; cell (x, y, z) covers world [4x, 4x + 4) on
// each axis (Terrain:CellCenterToWorld(0, 0, 0) is (2, 2, 2)). A cell has a
// material (an index into MATERIALS, 0 = air) and an occupancy (0..255, how
// full the cell is; the surface is drawn where occupancy crosses one half).
//
// ---- SmoothGrid (Terrain.SmoothGrid, TerrainRegion.SmoothGrid) ----------
//
//   u8 version (1), u8 chunkSizeLog2 (5: chunks of 32 x 32 x 32 cells)
//   then chunks to the end of the data, each:
//     the chunk's index, as a delta from the previous chunk's (the first
//       from 0, 0, 0): three int32, interleaved big-endian (byte 0 of x, y
//       and z, then byte 1 of each, ...; two's complement, no zigzag), in
//       chunk units (a chunk index times 32 is its first cell)
//     its 32768 cells, x fastest, then z, then y (index = x + 32 * (z + 32 * y)),
//       run-length coded, a run being:
//         u8 head: bits 0-5 the material, bit 6 an occupancy byte follows
//                  (else 255), bit 7 a count byte follows (else 1 cell)
//         [u8 occupancy]
//         [u8 count - 1]: 1..255 for runs of 2..256 cells; 0 marks one cell
//                  followed by an extra byte (the engine's escape; no place
//                  seen uses it, kept as it is)
//   Chunks are in order of x, then y, then z. Air runs have no occupancy
//   byte. A TerrainRegion's chunks use the same absolute cell coordinates as
//   its ExtentsMin / ExtentsMax.
//   PhysicsGrid is a separate collision format; clients build their own
//   collision from the cells, so it is kept as it is and not sent.
//
// ---- Cluster packets (0x8D, server to client; from the engine's reader) -----
//
//   0x8D, the Terrain's reference (peer byte, u32 id), [u8 item type: only
//   when the client was told so in the 0x81 settings; this server sends 0
//   there], then u32 compressed size, u32 size, zstd(chunks):
//     u8 header: bits 0-3 chunkSizeLog2 (4: 16-cell chunks; larger ones are
//       refused by the client's limit), bits 4-5 how the index delta is
//       written (0 int8, 1 int16, 2 int32, little-endian, signed), bits 6-7
//       level of detail (0)
//     the chunk index delta from the previous chunk in this packet (the
//       first from 0, 0, 0), in chunks of that size
//     u8 isEmpty; when 0, the cells (x fastest, then z, then y, run-length
//       coded as in SmoothGrid)
//     u8 mask count, then 3 bytes per mask (nibble-packed sub-boxes; 0 here)
//   An empty chunk clears it on the client, so changes that remove terrain
//   are sent the same way.
import { zstdCompressSync } from "node:zlib";

// Voxel material indexes (the engine's table, in WebClient.wasm) and their
// Enum.Material names. MaterialColors has 3 bytes per index (air and water 0).
export const MATERIALS = ["Air", "Water", "Grass", "Slate", "Concrete", "Brick", "Sand", "WoodPlanks", "Rock", "Glacier",
  "Snow", "Sandstone", "Mud", "Basalt", "Ground", "CrackedLava", "Asphalt", "Cobblestone", "Ice", "LeafyGrass", "Salt",
  "Limestone", "Pavement"];
export const MATERIAL_INDEX = new Map(MATERIALS.map((name, i) => [name, i]));

const LOG2 = 5, SIDE = 32, CELLS = SIDE ** 3;
const NET_LOG2 = 4, NET_SIDE = 16;
// Network chunks per cluster packet (at most 64 x 4096 cells; zstd keeps them small).
const NET_CHUNKS_PER_PACKET = 64;
export const MAX_EXTENT = 32000;

// Occupancy as scripts see it (0..1) and as cells store it (0..255): the
// engine reads a stored byte b as (b + 1) / 256 (the WASM client's
// ReadVoxels gives exactly that for cells this server sent).
export const byteToOccupancy = (b) => (b + 1) / 256;
export const occupancyToByte = (f) => Math.max(0, Math.min(255, Math.round(Number(f) * 256) - 1));

const key = (x, y, z) => `${x},${y},${z}`;
const floorDiv = (a, b) => Math.floor(a / b);
const mod = (a, b) => ((a % b) + b) % b;

class Chunk {
  constructor(x, y, z) {
    this.x = x; this.y = y; this.z = z;
    this.mat = new Uint8Array(CELLS);
    this.occ = new Uint8Array(CELLS).fill(255);
    this.extra = null; // Map cell index -> escape byte
    this.solid = 0; // non-air cells
  }
}

function readRuns(buf, p, count, chunk) {
  let n = 0;
  while (n < count) {
    if (p >= buf.length) throw new Error("SmoothGrid: data ends inside a chunk");
    const head = buf[p++];
    const mat = head & 0x3f;
    let occ = 255, run = 1, extra;
    if (head & 0x40) occ = buf[p++];
    if (head & 0x80) {
      const c = buf[p++];
      if (c === 0) extra = buf[p++];
      run = c + 1;
    }
    if (n + run > count) throw new Error("SmoothGrid: run past the end of a chunk");
    if (extra !== undefined) (chunk.extra ??= new Map()).set(n, extra);
    chunk.mat.fill(mat, n, n + run);
    chunk.occ.fill(occ, n, n + run);
    if (mat) chunk.solid += run;
    n += run;
  }
  return p;
}

/** Run-length codes the cells at these indexes, in this order. */
function writeRuns(out, mat, occ, extra, indexes) {
  const n = indexes.length;
  let i = 0;
  while (i < n) {
    const c = indexes[i];
    const m = mat[c], o = occ[c];
    const e = extra?.get(c);
    if (e !== undefined) {
      out.push(m | 0x80 | (o !== 255 ? 0x40 : 0));
      if (o !== 255) out.push(o);
      out.push(0, e);
      i++;
      continue;
    }
    let run = 1;
    while (i + run < n && run < 256) {
      const d = indexes[i + run];
      if (mat[d] !== m || occ[d] !== o || extra?.has(d)) break;
      run++;
    }
    out.push(m | (o !== 255 ? 0x40 : 0) | (run > 1 ? 0x80 : 0));
    if (o !== 255) out.push(o);
    if (run > 1) out.push(run - 1);
    i += run;
  }
}

const FULL_ORDER = Array.from({ length: CELLS }, (_, i) => i);
// Cell indexes (in a 32-chunk) of each 16-cell network chunk, in network order.
const SUB_ORDER = [];
for (let s = 0; s < 8; s++) {
  const ox = (s & 1) * NET_SIDE, oy = ((s >> 1) & 1) * NET_SIDE, oz = ((s >> 2) & 1) * NET_SIDE;
  const list = new Int32Array(NET_SIDE ** 3);
  let k = 0;
  for (let y = 0; y < NET_SIDE; y++) for (let z = 0; z < NET_SIDE; z++) for (let x = 0; x < NET_SIDE; x++) {
    list[k++] = (ox + x) + SIDE * ((oz + z) + SIDE * (oy + y));
  }
  SUB_ORDER.push(list);
}

export class TerrainGrid {
  constructor() {
    this.chunks = new Map(); // "cx,cy,cz" (32-cell chunks) -> Chunk
    this.version = 1;
    this.log2 = LOG2;
    this.dirty = new Set(); // "nx,ny,nz" network (16-cell) chunks changed since the last take
    this.listeners = new Set();
  }

  static fromSmoothGrid(data) {
    const grid = new TerrainGrid();
    if (data === undefined || data === null) return grid;
    const buf = typeof data === "string" ? Buffer.from(data, "latin1") : Buffer.from(data);
    if (buf.length < 2) return grid;
    grid.version = buf[0];
    grid.log2 = buf[1];
    if (grid.log2 !== LOG2) throw new Error(`SmoothGrid: chunk size 2^${grid.log2} not supported`);
    let p = 2, cx = 0, cy = 0, cz = 0;
    while (p < buf.length) {
      if (p + 12 > buf.length) throw new Error("SmoothGrid: truncated chunk header");
      const d = [0, 1, 2].map((i) => (buf[p + i] << 24 | buf[p + 3 + i] << 16 | buf[p + 6 + i] << 8 | buf[p + 9 + i]) | 0);
      cx += d[0]; cy += d[1]; cz += d[2];
      p += 12;
      const chunk = new Chunk(cx, cy, cz);
      p = readRuns(buf, p, CELLS, chunk);
      grid.chunks.set(key(cx, cy, cz), chunk);
    }
    return grid;
  }

  /** The SmoothGrid bytes (chunks with no solid cell left out unless they came from the file). */
  toSmoothGrid() {
    const out = [this.version, this.log2];
    let px = 0, py = 0, pz = 0;
    const chunks = [...this.chunks.values()].filter((c) => c.solid || c.fromFile !== false)
      .sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z);
    if (!chunks.length) return Buffer.alloc(0);
    for (const c of chunks) {
      const d = [c.x - px, c.y - py, c.z - pz];
      for (let byte = 0; byte < 4; byte++) for (let i = 0; i < 3; i++) out.push((d[i] >>> (24 - 8 * byte)) & 255);
      px = c.x; py = c.y; pz = c.z;
      writeRuns(out, c.mat, c.occ, c.extra, FULL_ORDER);
    }
    return Buffer.from(out);
  }

  get isEmpty() {
    for (const c of this.chunks.values()) if (c.solid) return false;
    return true;
  }

  /** [material index, occupancy 0..255]; air reads as [0, 0]. */
  get(x, y, z) {
    const c = this.chunks.get(key(floorDiv(x, SIDE), floorDiv(y, SIDE), floorDiv(z, SIDE)));
    if (!c) return [0, 0];
    const i = mod(x, SIDE) + SIDE * (mod(z, SIDE) + SIDE * mod(y, SIDE));
    return c.mat[i] ? [c.mat[i], c.occ[i]] : [0, 0];
  }

  set(x, y, z, mat, occ) {
    occ = Math.max(0, Math.min(255, Math.round(occ)));
    if (!mat) occ = 255;
    const cx = floorDiv(x, SIDE), cy = floorDiv(y, SIDE), cz = floorDiv(z, SIDE);
    const k = key(cx, cy, cz);
    let c = this.chunks.get(k);
    if (!c) {
      if (!mat) return;
      c = new Chunk(cx, cy, cz);
      c.fromFile = false;
      this.chunks.set(k, c);
    }
    const i = mod(x, SIDE) + SIDE * (mod(z, SIDE) + SIDE * mod(y, SIDE));
    if (c.mat[i] === mat && c.occ[i] === occ && !c.extra?.has(i)) return;
    if (c.mat[i] && !mat) c.solid--;
    else if (!c.mat[i] && mat) c.solid++;
    c.mat[i] = mat;
    c.occ[i] = occ;
    c.extra?.delete(i);
    this.dirty.add(key(floorDiv(x, NET_SIDE), floorDiv(y, NET_SIDE), floorDiv(z, NET_SIDE)));
  }

  /** Calls fn(x, y, z, mat, occ) for every solid cell, optionally only inside [lo, hi] (cells, inclusive). */
  forEachSolid(fn, lo = null, hi = null) {
    for (const c of this.chunks.values()) {
      if (!c.solid) continue;
      const bx = c.x * SIDE, by = c.y * SIDE, bz = c.z * SIDE;
      if (lo && (bx + SIDE - 1 < lo[0] || by + SIDE - 1 < lo[1] || bz + SIDE - 1 < lo[2] || bx > hi[0] || by > hi[1] || bz > hi[2])) continue;
      for (let i = 0; i < CELLS; i++) {
        if (!c.mat[i]) continue;
        const x = bx + (i & 31), z = bz + ((i >> 5) & 31), y = by + (i >> 10);
        if (lo && (x < lo[0] || y < lo[1] || z < lo[2] || x > hi[0] || y > hi[1] || z > hi[2])) continue;
        fn(x, y, z, c.mat[i], c.occ[i]);
      }
    }
  }

  /** Solid cells' bounds in cells, or null. */
  bounds() {
    let lo = null, hi = null;
    this.forEachSolid((x, y, z) => {
      if (!lo) { lo = [x, y, z]; hi = [x, y, z]; return; }
      if (x < lo[0]) lo[0] = x; if (y < lo[1]) lo[1] = y; if (z < lo[2]) lo[2] = z;
      if (x > hi[0]) hi[0] = x; if (y > hi[1]) hi[1] = y; if (z > hi[2]) hi[2] = z;
    });
    return lo ? { lo, hi } : null;
  }

  clear() {
    for (const c of this.chunks.values()) {
      if (!c.solid) continue;
      for (let s = 0; s < 8; s++) {
        this.dirty.add(key(c.x * 2 + (s & 1), c.y * 2 + ((s >> 1) & 1), c.z * 2 + ((s >> 2) & 1)));
      }
    }
    this.chunks.clear();
  }

  /** A copy of the cells inside [lo, hi] (cells, inclusive), same coordinates. */
  copy(lo, hi) {
    const out = new TerrainGrid();
    this.forEachSolid((x, y, z, mat, occ) => out.set(x, y, z, mat, occ), lo, hi);
    out.dirty.clear();
    return out;
  }

  /**
   * Pastes region (its cells' coordinates in the same space as extentsMin)
   * so that extentsMin lands on corner. pasteEmpty: cells inside the
   * region's extents that are air in the region clear what is there.
   */
  paste(region, extentsMin, extentsMax, corner, pasteEmpty) {
    const off = [0, 1, 2].map((i) => corner[i] - extentsMin[i]);
    if (pasteEmpty) {
      const lo = extentsMin.map((v, i) => v + off[i]), hi = extentsMax.map((v, i) => v + off[i]);
      const doomed = [];
      this.forEachSolid((x, y, z) => {
        const [m] = region.get(x - off[0], y - off[1], z - off[2]);
        if (!m) doomed.push(x, y, z);
      }, lo, hi);
      for (let i = 0; i < doomed.length; i += 3) this.set(doomed[i], doomed[i + 1], doomed[i + 2], 0, 0);
    }
    region.forEachSolid((x, y, z, mat, occ) => this.set(x + off[0], y + off[1], z + off[2], mat, occ), extentsMin, extentsMax);
  }

  /**
   * Fill by a signed distance (studs, positive inside) at each cell centre:
   * occupancy rises from 0 to 1 across one cell around the surface, as
   * Roblox's fills do. mat 0 (air) carves instead.
   */
  fill(lo, hi, distance, mat) {
    for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) for (let x = lo[0]; x <= hi[0]; x++) {
      const d = distance(4 * x + 2, 4 * y + 2, 4 * z + 2);
      const amount = Math.max(0, Math.min(1, 0.5 + d / 4));
      if (amount < 1 / 256) continue;
      const [m, o] = this.get(x, y, z);
      if (mat) {
        const occ = occupancyToByte(amount);
        if (m === mat && o >= occ) continue;
        this.set(x, y, z, mat, Math.max(occ, m ? o : 0));
      } else if (m) {
        const left = Math.min(byteToOccupancy(o), 1 - amount);
        this.set(x, y, z, left >= 1 / 256 ? m : 0, occupancyToByte(left));
      }
    }
  }

  /** Network chunks changed since the last call (and clears the list). */
  takeDirty() {
    const keys = [...this.dirty];
    this.dirty.clear();
    return keys;
  }

  /** Every non-empty network chunk (for a join). */
  allNetChunks() {
    const keys = [];
    for (const c of this.chunks.values()) {
      if (!c.solid) continue;
      for (let s = 0; s < 8; s++) {
        const order = SUB_ORDER[s];
        let any = false;
        for (let i = 0; i < order.length; i++) if (c.mat[order[i]]) { any = true; break; }
        if (any) keys.push(key(c.x * 2 + (s & 1), c.y * 2 + ((s >> 1) & 1), c.z * 2 + ((s >> 2) & 1)));
      }
    }
    return keys;
  }

  /** Cluster packets (0x8D) for these network chunks of the Terrain with this reference. */
  clusterPackets(reference, netKeys) {
    const list = netKeys.map((k) => k.split(",").map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const packets = [];
    for (let at = 0; at < list.length; at += NET_CHUNKS_PER_PACKET) {
      const out = [];
      let px = 0, py = 0, pz = 0;
      for (const [nx, ny, nz] of list.slice(at, at + NET_CHUNKS_PER_PACKET)) {
        const d = [nx - px, ny - py, nz - pz];
        px = nx; py = ny; pz = nz;
        const width = d.every((v) => v >= -128 && v <= 127) ? 0 : d.every((v) => v >= -32768 && v <= 32767) ? 1 : 2;
        out.push(NET_LOG2 | (width << 4));
        for (const v of d) {
          if (width === 0) out.push(v & 255);
          else if (width === 1) out.push(v & 255, (v >> 8) & 255);
          else out.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
        }
        const c = this.chunks.get(key(floorDiv(nx, 2), floorDiv(ny, 2), floorDiv(nz, 2)));
        const s = mod(nx, 2) | (mod(ny, 2) << 1) | (mod(nz, 2) << 2);
        const order = SUB_ORDER[s];
        let empty = !c;
        if (c) { empty = true; for (let i = 0; i < order.length; i++) if (c.mat[order[i]]) { empty = false; break; } }
        out.push(empty ? 1 : 0);
        if (!empty) writeRuns(out, c.mat, c.occ, c.extra, order);
        out.push(0); // no masks
      }
      const raw = Buffer.from(out);
      const compressed = zstdCompressSync(raw);
      const tail = Buffer.alloc(8);
      tail.writeUInt32LE(compressed.length, 0);
      tail.writeUInt32LE(raw.length, 4);
      packets.push(Buffer.concat([Buffer.of(0x8d), reference, tail, compressed]));
    }
    return packets;
  }
}

/** World position -> cell (Terrain:WorldToCell). */
export const worldToCell = (p) => p.map((v) => Math.floor(v / 4));
/** Cell -> its centre (Terrain:CellCenterToWorld). */
export const cellCenter = (x, y, z) => [4 * x + 2, 4 * y + 2, 4 * z + 2];

// MaterialColors: 23 RGB triples by material index (air and water unused).
export function materialColor(colors, index) {
  const buf = typeof colors === "string" ? Buffer.from(colors, "latin1") : colors;
  if (!buf || buf.length < 3 * (index + 1)) return null;
  return [buf[3 * index], buf[3 * index + 1], buf[3 * index + 2]];
}
export function withMaterialColor(colors, index, rgb) {
  const buf = Buffer.alloc(69);
  const old = typeof colors === "string" ? Buffer.from(colors, "latin1") : colors;
  if (old) old.copy(buf, 0, 0, Math.min(69, old.length));
  buf[3 * index] = rgb[0]; buf[3 * index + 1] = rgb[1]; buf[3 * index + 2] = rgb[2];
  return buf.toString("latin1");
}
