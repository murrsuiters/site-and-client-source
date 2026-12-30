// Unions. A UnionOperation saved with an AssetId keeps its
// geometry in that asset (a PartOperationAsset with MeshData), not in the
// place file, and the client's schema has no AssetId property: the server
// has to send the geometry itself. prepareUnions() fills MeshData (wire type
// 8) from the local asset store (tools/assets/extract.mjs) for every union
// in the place, server-only containers included (they are cloned into
// Workspace at runtime), and returns the binary shared-string payloads
// (PhysicalConfigData, MeshData2, AeroMeshData: wire type 46) whose keys
// must be prepared before encoding.
import "./rbx-reader-patch.mjs"; // parsed instances keep one copy of their properties
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "./rbx-binary.mjs";
import { StoredBytes, spill } from "./spill.mjs";

export { StoredBytes };

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const UNION_CLASSES = new Set(["UnionOperation", "NegateOperation", "IntersectOperation", "PartOperation"]);
const SHARED_BINARY = ["PhysicalConfigData", "MeshData2", "AeroMeshData"];

// Union geometry stays on disk (K.8): GOATED(ECH)'s 560 meshes from the asset
// store were 61 MB of memory, needed only while a union's record is encoded
// (once for all players, then from the record cache). The DataModel holds a
// StoredBytes (spill.mjs) for each; toBytes() reads it back.
/** A string as rbx-reader returns binary data (one char per byte), a Buffer, or StoredBytes. */
export const toBytes = (value) => (Buffer.isBuffer(value) ? value : value instanceof StoredBytes ? value.read() : Buffer.from(String(value), "latin1"));

/**
 * Walks the unions under roots, filling MeshData from the asset store
 * (onFill(instance, "MeshData", bytes) after each fill). A generator: it
 * yields after each union, so the walk can be spread over time.
 */
// A union asset's geometry, read once and shared by every union that uses it
// (both passes: what clients see first, server-only places later).
const meshCache = new Map();
/** A union asset's geometry from its file in the asset store (read once), or null. */
export function unionMesh(assetId, file) {
  if (meshCache.has(assetId)) return meshCache.get(assetId);
  let mesh = null;
  if (file && existsSync(file)) {
    try {
      const { result } = parse(readFileSync(file));
      const asset = result.find((e) => e.ClassName === "PartOperationAsset") ?? result[0];
      const data = asset?.Properties?.MeshData?.value;
      if (data && String(data).length) mesh = spill(toBytes(data));
    } catch {}
  }
  meshCache.set(assetId, mesh);
  return mesh;
}
/** Where these union assets' files are in the asset store: Map(asset id -> file). */
export function unionMeshFiles(assetIds, { root = ROOT } = {}) {
  const files = new Map();
  let index = null;
  try { index = JSON.parse(readFileSync(`${root}/assets/index.json`, "utf8")); } catch {}
  for (const id of assetIds) { const entry = index?.ids?.[id]; if (entry?.hash) files.set(id, `${root}/assets/blobs/${entry.hash}`); }
  return files;
}
function* walkUnions(roots, { root = ROOT, onFill = null } = {}) {
  const stats = { unions: 0, filled: 0, missing: 0, payloads: [] };
  let index = null;
  try { index = JSON.parse(readFileSync(`${root}/assets/index.json`, "utf8")); } catch {}
  const meshFor = (assetId) => {
    const entry = index?.ids?.[assetId];
    return unionMesh(assetId, entry && `${root}/assets/blobs/${entry.hash}`);
  };
  const seen = new Set();
  const meshShapes = new Set(); // MeshPart collision shapes already listed (many parts share one)
  const stack = [...roots].reverse();
  while (stack.length) {
    const e = stack.pop();
    if (!e || seen.has(e)) continue;
    seen.add(e);
    // A MeshPart's collision shape (PhysicalConfigData): without it the
    // client collides with the mesh's whole box (GOATED(ECH)'s beach props
    // had walls of air around them). Its key is prepared like a union's.
    if (e.ClassName === "MeshPart") {
      const value = e.Properties?.PhysicalConfigData?.value;
      if (value && String(value).length && !meshShapes.has(value)) { meshShapes.add(value); stats.payloads.push(toBytes(value)); }
    }
    if (UNION_CLASSES.has(e.ClassName)) {
      stats.unions++;
      const props = (e.Properties ??= {});
      const inline = props.MeshData?.value;
      if (!inline || !String(inline).length) {
        const assetId = /(\d{3,})/.exec(String(props.AssetId?.value ?? ""))?.[1];
        const mesh = assetId && meshFor(assetId);
        if (mesh) { props.MeshData = { value: mesh }; stats.filled++; onFill?.(e, "MeshData", mesh); } else stats.missing++;
      }
      for (const name of SHARED_BINARY) {
        const value = props[name]?.value;
        if (value && String(value).length) stats.payloads.push(toBytes(value));
      }
      yield stats;
    }
    // Direct children only (Children also lists deeper descendants).
    const children = (e.Children ?? []).filter((child) => (child.Parent ?? child.Properties?.Parent?.value) === e);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return stats;
}

export function prepareUnions(roots, options = {}) {
  const walk = walkUnions(roots, options);
  let step;
  do step = walk.next(); while (!step.done);
  return step.value;
}

/**
 * prepareUnions() for containers clients don't see yet (ServerStorage), in
 * the background: a few unions at a time, then their shared-string keys.
 * NepGame has 8,615 unions; doing them all before the first join took 16 s
 * and the client gave up waiting (Error 277).
 */
export async function prepareUnionsLater(roots, options = {}) {
  const { prepareSharedKeys } = await import("./script-codec.mjs");
  const walk = walkUnions(roots, options);
  let step, count = 0;
  const pause = () => new Promise((resolve) => setImmediate(resolve));
  while (!(step = walk.next()).done) if (++count % 25 === 0) await pause();
  const stats = step.value;
  for (let i = 0; i < stats.payloads.length; i += 200) {
    await prepareSharedKeys(stats.payloads.slice(i, i + 200));
    await pause();
  }
  return stats;
}
