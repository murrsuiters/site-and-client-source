// Terrain's script API on the server: Workspace.Terrain and
// TerrainRegion, on the voxel grid of gameserver/terrain.mjs. Changes mark
// the grid's network chunks dirty and tell the DataModel ("terrain" change),
// so live replication sends them to every client.
import * as api from "./roblox-api.mjs";
import { TerrainGrid, MATERIALS, MATERIAL_INDEX, MAX_EXTENT, materialColor, withMaterialColor, byteToOccupancy, occupancyToByte } from "./terrain.mjs";

export const NOT_TERRAIN = Symbol("not a terrain call");

/** The node's voxel grid (Terrain or TerrainRegion), decoded from its SmoothGrid once. */
export function gridOf(node) {
  const data = node.props.get("SmoothGrid");
  if (node.terrain && (node.terrainSource === data || node.className === "Terrain")) return node.terrain;
  node.terrain = TerrainGrid.fromSmoothGrid(typeof data === "string" ? data : null);
  node.terrainSource = data;
  return node.terrain;
}

const enumName = (value) => (typeof value === "number" ? api.enumItemName("Material", value) : typeof value === "string" ? value : null);
/** Enum.Material (value or name) -> voxel material index; throws for materials terrain doesn't have. */
function voxelMaterial(value) {
  const name = enumName(value);
  const index = name === null ? undefined : MATERIAL_INDEX.get(name);
  if (index === undefined) throw new Error(`Material ${name ?? value} is not valid for terrain`);
  return index;
}
const materialEnum = (index) => ({ $enum: `Material.${MATERIALS[index]}`, v: api.enums.Material[MATERIALS[index]] });

const v3 = (value, what) => {
  if (!Array.isArray(value) || value.length < 3 || value.slice(0, 3).some((v) => typeof v !== "number")) throw new Error(`Unable to cast value to ${what}`);
  return value;
};
// Region3 ($r3) and Region3int16 ($r3i) arrive as [[min], [max]].
const region = (value, what = "Region3") => {
  const r = value?.$r3 ?? value?.$r3i ?? value;
  if (!Array.isArray(r) || r.length !== 2 || !Array.isArray(r[0]) || !Array.isArray(r[1])) throw new Error(`Unable to cast value to ${what}`);
  return r;
};
/** A Region3 in studs, on the 4-stud grid, as inclusive cell bounds. */
function cellsOf(value, resolution) {
  if (Number(resolution) !== 4) throw new Error("Only resolution 4 is supported");
  const [min, max] = region(value);
  for (const v of [...min, ...max]) if (Math.abs(v / 4 - Math.round(v / 4)) > 1e-4) throw new Error("Region has to be aligned to the grid (use Region3:ExpandToGrid)");
  const lo = min.map((v) => Math.round(v / 4)), hi = max.map((v) => Math.round(v / 4) - 1);
  return { lo, hi, size: hi.map((v, i) => Math.max(0, v - lo[i] + 1)) };
}

// CFrame arrays: [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22]; the
// columns of the rotation are the part's right, up and back vectors.
const toLocal = (cf, x, y, z) => {
  const dx = x - cf[0], dy = y - cf[1], dz = z - cf[2];
  return [cf[3] * dx + cf[6] * dy + cf[9] * dz, cf[4] * dx + cf[7] * dy + cf[10] * dz, cf[5] * dx + cf[8] * dy + cf[11] * dz];
};
/** Signed distance, positive inside, of a box of half sizes h at the origin. */
function boxInside(p, h) {
  const q = p.map((v, i) => Math.abs(v) - h[i]);
  const outside = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0));
  return -(outside + Math.min(Math.max(q[0], q[1], q[2]), 0));
}
/** World-space bounding cells of a box (CFrame, size). */
function boxCells(cf, size, pad = 1) {
  const h = size.map((v) => Math.abs(v) / 2);
  const ext = [0, 1, 2].map((i) => Math.abs(cf[3 + i * 3]) * h[0] + Math.abs(cf[4 + i * 3]) * h[1] + Math.abs(cf[5 + i * 3]) * h[2]);
  return { lo: [0, 1, 2].map((i) => Math.floor((cf[i] - ext[i]) / 4) - pad), hi: [0, 1, 2].map((i) => Math.floor((cf[i] + ext[i]) / 4) + pad) };
}
const tooBig = (lo, hi) => (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 64e6;

/**
 * A Terrain or TerrainRegion method; NOT_TERRAIN when the node isn't one or
 * the method isn't a terrain method. ctx: { model, out(node), changed(node, keys) }.
 */
export function terrainCall(ctx, node, name, args) {
  if (node.className === "TerrainRegion") {
    if (name === "ConvertToSmooth" || name === "ApplyTransform") return null;
    return NOT_TERRAIN;
  }
  if (node.className !== "Terrain") return NOT_TERRAIN;
  const grid = gridOf(node);
  const done = () => { const keys = grid.takeDirty(); if (keys.length) ctx.changed(node, keys); return null; };
  switch (name) {
    case "Clear": grid.clear(); return done();
    case "CellCenterToWorld": { const [x, y, z] = args.map(Number); return { $v3: [4 * x + 2, 4 * y + 2, 4 * z + 2] }; }
    case "CellCornerToWorld": { const [x, y, z] = args.map(Number); return { $v3: [4 * x, 4 * y, 4 * z] }; }
    case "WorldToCell": case "WorldToCellPreferSolid": case "WorldToCellPreferEmpty": {
      const p = v3(args[0], "Vector3");
      return { $v3: p.slice(0, 3).map((v) => Math.floor(v / 4)) };
    }
    case "GetMaterialColor": {
      const rgb = materialColor(node.props.get("MaterialColors"), voxelMaterial(args[0])) ?? [0, 0, 0];
      return { $c3: rgb.map((c) => c / 255) };
    }
    case "SetMaterialColor": {
      const index = voxelMaterial(args[0]);
      const c = v3(args[1], "Color3").map((v) => Math.max(0, Math.min(255, Math.round(v * 255))));
      ctx.model.set(node, "MaterialColors", withMaterialColor(node.props.get("MaterialColors"), index, c));
      return null;
    }
    case "ReadVoxels": {
      const { lo, size } = cellsOf(args[0], args[1]);
      if (size[0] * size[1] * size[2] > 4e6) throw new Error("Region is too large");
      const mats = [], occs = [];
      for (let x = 0; x < size[0]; x++) for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) {
        const [m, o] = grid.get(lo[0] + x, lo[1] + y, lo[2] + z);
        mats.push(api.enums.Material[MATERIALS[m]]);
        occs.push(m ? byteToOccupancy(o) : 0);
      }
      return { $tuple: [{ $vox: { size, material: true, v: mats } }, { $vox: { size, v: occs } }], n: 2 };
    }
    case "WriteVoxels": {
      const { lo, size } = cellsOf(args[0], args[1]);
      const mats = args[2], occs = args[3];
      if (!Array.isArray(mats) || !Array.isArray(occs)) throw new Error("WriteVoxels expects material and occupancy arrays");
      for (let x = 0; x < size[0]; x++) for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) {
        const m = mats[x]?.[y]?.[z], o = occs[x]?.[y]?.[z];
        if (m === undefined || o === undefined) throw new Error("Bad array size: material and occupancy arrays must match the region");
        const index = voxelMaterial(m);
        // Below the smallest occupancy a cell stores (1/256) it is air.
        const amount = Math.max(0, Math.min(1, Number(o) || 0));
        grid.set(lo[0] + x, lo[1] + y, lo[2] + z, amount >= 1 / 256 ? index : 0, occupancyToByte(amount));
      }
      return done();
    }
    case "FillBlock": {
      const cf = v3(args[0], "CFrame"), size = v3(args[1], "Vector3"), mat = voxelMaterial(args[2]);
      const { lo, hi } = boxCells(cf, size);
      if (tooBig(lo, hi)) throw new Error("Region is too large");
      const h = size.map((v) => Math.abs(v) / 2);
      grid.fill(lo, hi, (x, y, z) => boxInside(toLocal(cf, x, y, z), h), mat);
      return done();
    }
    case "FillBall": {
      const c = v3(args[0], "Vector3"), r = Math.abs(Number(args[1])), mat = voxelMaterial(args[2]);
      const lo = c.map((v) => Math.floor((v - r) / 4) - 1), hi = c.map((v) => Math.floor((v + r) / 4) + 1);
      if (tooBig(lo, hi)) throw new Error("Region is too large");
      grid.fill(lo, hi, (x, y, z) => r - Math.hypot(x - c[0], y - c[1], z - c[2]), mat);
      return done();
    }
    case "FillCylinder": {
      const cf = v3(args[0], "CFrame"), height = Math.abs(Number(args[1])), r = Math.abs(Number(args[2])), mat = voxelMaterial(args[3]);
      const { lo, hi } = boxCells(cf, [2 * r, height, 2 * r]);
      if (tooBig(lo, hi)) throw new Error("Region is too large");
      grid.fill(lo, hi, (x, y, z) => {
        const p = toLocal(cf, x, y, z);
        const radial = r - Math.hypot(p[0], p[2]), axial = height / 2 - Math.abs(p[1]);
        return radial < 0 && axial < 0 ? -Math.hypot(radial, axial) : Math.min(radial, axial);
      }, mat);
      return done();
    }
    case "FillWedge": {
      // A WedgePart's shape: full height at the back (+Z), none at the front.
      const cf = v3(args[0], "CFrame"), size = v3(args[1], "Vector3"), mat = voxelMaterial(args[2]);
      const { lo, hi } = boxCells(cf, size);
      if (tooBig(lo, hi)) throw new Error("Region is too large");
      const h = size.map((v) => Math.abs(v) / 2);
      const n = [0, 1 / Math.max(h[1], 1e-6), -1 / Math.max(h[2], 1e-6)];
      const len = Math.hypot(n[1], n[2]);
      grid.fill(lo, hi, (x, y, z) => {
        const p = toLocal(cf, x, y, z);
        const plane = -(n[1] * p[1] + n[2] * p[2]) / len;
        return Math.min(boxInside(p, h), plane);
      }, mat);
      return done();
    }
    case "FillRegion": {
      const { lo, hi } = cellsOf(args[0], args[1]);
      const mat = voxelMaterial(args[2]);
      if (tooBig(lo, hi)) throw new Error("Region is too large");
      for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) for (let x = lo[0]; x <= hi[0]; x++) grid.set(x, y, z, mat, 255);
      return done();
    }
    case "ReplaceMaterial": {
      const { lo, hi } = cellsOf(args[0], args[1]);
      const from = voxelMaterial(args[2]), to = voxelMaterial(args[3]);
      const hits = [];
      grid.forEachSolid((x, y, z, m, o) => { if (m === from) hits.push(x, y, z, o); }, lo, hi);
      for (let i = 0; i < hits.length; i += 4) grid.set(hits[i], hits[i + 1], hits[i + 2], to, to ? hits[i + 3] : 0);
      return done();
    }
    case "CopyRegion": {
      const [min, max] = region(args[0], "Region3int16");
      const copy = grid.copy(min, max);
      const out = ctx.model.newInstance("TerrainRegion");
      out.props.set("Name", "TerrainRegion");
      out.props.set("ExtentsMin", [...min]);
      out.props.set("ExtentsMax", [...max]);
      out.props.set("SmoothGrid", copy.toSmoothGrid().toString("latin1"));
      out.terrain = copy;
      out.terrainSource = out.props.get("SmoothGrid");
      return ctx.out(out);
    }
    case "PasteRegion": {
      const source = args[0];
      if (!source || source.className !== "TerrainRegion") throw new Error("Unable to cast value to TerrainRegion");
      const corner = v3(args[1], "Vector3int16");
      const min = source.props.get("ExtentsMin") ?? [0, 0, 0], max = source.props.get("ExtentsMax") ?? [0, 0, 0];
      grid.paste(gridOf(source), min, max, corner, Boolean(args[2]));
      return done();
    }
    case "CountCells": { let n = 0; grid.forEachSolid(() => n++); return n; }
    case "ReadVoxelChannels": {
      const { lo, size } = cellsOf(args[0], args[1]);
      const wanted = Array.isArray(args[2]) ? args[2] : ["SolidMaterial", "SolidOccupancy", "LiquidOccupancy"];
      const result = {};
      for (const channel of wanted) {
        const v = [];
        for (let x = 0; x < size[0]; x++) for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) {
          const [m, o] = grid.get(lo[0] + x, lo[1] + y, lo[2] + z);
          const water = m === 1;
          if (channel === "SolidMaterial") v.push(api.enums.Material[MATERIALS[water ? 0 : m]]);
          else if (channel === "SolidOccupancy") v.push(water || !m ? 0 : byteToOccupancy(o));
          else if (channel === "LiquidOccupancy") v.push(water ? byteToOccupancy(o) : 0);
        }
        result[channel] = { $vox: { size, material: channel === "SolidMaterial", v } };
      }
      return result;
    }
  }
  return NOT_TERRAIN;
}

/** Terrain and TerrainRegion properties that aren't stored (MaxExtents, SizeInCells, IsSmooth). */
export function terrainProperty(node, key) {
  if (node.className === "Terrain" && key === "MaxExtents") return { $r3i: [[-MAX_EXTENT, -MAX_EXTENT, -MAX_EXTENT], [MAX_EXTENT, MAX_EXTENT, MAX_EXTENT]] };
  if (node.className === "Terrain" && key === "IsSmooth") return true;
  if (node.className === "TerrainRegion") {
    if (key === "IsSmooth") return true;
    if (key === "SizeInCells") {
      const min = node.props.get("ExtentsMin") ?? [0, 0, 0], max = node.props.get("ExtentsMax") ?? [0, 0, 0];
      return { $v3: max.map((v, i) => v - min[i]) };
    }
  }
  return undefined;
}

/**
 * Terrain along a ray (studs; direction is the whole ray), for
 * workspace:Raycast: the first cell at least half full, stepping cell by
 * cell. Water counts unless ignoreWater. { t (0..1), normal, material } or null.
 */
export function raycastTerrain(grid, origin, direction, ignoreWater = false) {
  if (!grid || grid.isEmpty) return null;
  const cell = origin.map((v) => Math.floor(v / 4));
  const step = direction.map((d) => (d > 0 ? 1 : d < 0 ? -1 : 0));
  const tDelta = direction.map((d) => (d ? Math.abs(4 / d) : Infinity));
  const tMax = direction.map((d, i) => {
    if (!d) return Infinity;
    const edge = (cell[i] + (d > 0 ? 1 : 0)) * 4;
    return (edge - origin[i]) / d;
  });
  let t = 0, axis = -1;
  const length = Math.hypot(...direction);
  const maxSteps = Math.ceil(length / 4) * 3 + 6;
  for (let i = 0; i < maxSteps && t <= 1; i++) {
    const [m, o] = grid.get(cell[0], cell[1], cell[2]);
    if (m && o >= 128 && !(ignoreWater && m === 1)) {
      const normal = [0, 0, 0];
      if (axis >= 0) normal[axis] = -step[axis];
      else normal[1] = 1;
      return { t, normal, material: materialEnum(m) };
    }
    axis = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : (tMax[1] < tMax[2] ? 1 : 2);
    t = tMax[axis];
    tMax[axis] += tDelta[axis];
    cell[axis] += step[axis];
  }
  return null;
}
