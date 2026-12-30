// A place file's terrain: every Terrain and TerrainRegion SmoothGrid, with
// its chunks, bounds (cells and studs) and cells per material, and a check
// that gameserver/terrain.mjs reads and writes it back byte for byte.
//
//   node tools/places/terrain.mjs "places/OHIO - condo.rbxl"
//
// Reads the raw chunks (no full parse), so it is quick on big places.
import { readFileSync } from "node:fs";
import { readChunks, readString } from "./rbxl-chunks.mjs";
import { TerrainGrid, MATERIALS } from "../../gameserver/terrain.mjs";

const file = process.argv[2];
if (!file) {
  console.log('usage: node tools/places/terrain.mjs <place.rbxl>');
  process.exit(1);
}
const { chunks } = readChunks(readFileSync(file));
const classes = new Map();
for (const c of chunks) if (c.name === "INST") {
  const [name, at] = readString(c.data, 4);
  classes.set(c.data.readUInt32LE(0), { name, count: c.data.readUInt32LE(at + 1) });
}
let failed = 0;
for (const c of chunks) {
  if (c.name !== "PROP") continue;
  const cls = classes.get(c.data.readUInt32LE(0));
  if (cls?.name !== "Terrain" && cls?.name !== "TerrainRegion") continue;
  const [prop, at] = readString(c.data, 4);
  if (prop !== "SmoothGrid" || c.data[at] !== 0x01) continue;
  let p = at + 1;
  for (let i = 0; i < cls.count; i++) {
    const n = c.data.readUInt32LE(p);
    const data = c.data.subarray(p + 4, p + 4 + n);
    p += 4 + n;
    const label = `${cls.name} #${i + 1}`;
    if (n <= 2) { console.log(`${label}: empty (${n} bytes)`); continue; }
    const grid = TerrainGrid.fromSmoothGrid(data);
    const same = grid.toSmoothGrid().equals(data);
    if (!same) failed++;
    const counts = new Map();
    grid.forEachSolid((x, y, z, m) => counts.set(m, (counts.get(m) ?? 0) + 1));
    const bounds = grid.bounds();
    console.log(`${label}: ${n} bytes, ${grid.chunks.size} chunks, round trip ${same ? "byte for byte" : "DIFFERS"}`);
    if (bounds) console.log(`  cells ${bounds.lo.join(",")} .. ${bounds.hi.join(",")} (studs ${bounds.lo.map((v) => v * 4).join(",")} .. ${bounds.hi.map((v) => v * 4 + 4).join(",")})`);
    console.log(`  ${[...counts].sort((a, b) => b[1] - a[1]).map(([m, k]) => `${MATERIALS[m]} ${k}`).join(", ")}`);
  }
}
process.exit(failed ? 1 : 0);
