// Avatar pictures drawn in plain JavaScript: a software
// renderer, no WebGL and no three.js. It draws the scene the server builds
// with the game's own avatar code (/api/avatar/scene): R6 body parts with
// Roblox's own body texture (body colours, bundle textures, Shirt / Pants /
// T-shirt, made the way the client makes it), Roblox's R6 meshes or a
// bundle's, the head and its face, and every accessory from its Roblox mesh
// and texture; framed and lit like Roblox's own avatar thumbnails (a full
// body turned a little to the side, and a headshot), on a transparent
// background. The live view that turns (avatar-view.js) draws the same
// drawables (drawablesOf) with WebGL.
//
//   const canvas = await renderAvatar(scene, { size: 420, view: "body" | "head", yaw });
//
// How: every part becomes triangles in world space; they are turned, viewed
// through a perspective camera fitted to the character, and filled into a
// depth buffer at twice the size (then averaged down, for smooth edges) with
// perspective-correct texture coordinates and one key light plus ambient.

const asset = (id) => (String(id).startsWith("/") ? id : `/v1/asset?id=${id}`);

// ---- Roblox meshes (.mesh) -----------------------------------------------------
// Versions 1.00/1.01 (text), 2.00, 3.00, 4.00/4.01 and 5.00 (binary), and the
// chunked 6.00 and 7.00 (7.00's geometry is Draco-compressed). Returns
// { positions, normals, uvs, indices } for the highest level of detail, or a
// promise of it for a compressed mesh.
export function parseMesh(buffer) {
  const bytes = new Uint8Array(buffer);
  const head = new TextDecoder().decode(bytes.subarray(0, 12));
  const version = /version (\d\.\d\d)/.exec(head)?.[1];
  if (!version) throw new Error("not a Roblox mesh");
  if (version.startsWith("1.")) {
    const text = new TextDecoder().decode(bytes);
    const lines = text.split("\n");
    const nums = [...lines.slice(2).join("").matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].split(",").map(Number));
    const faces = Number(lines[1]);
    const scale = version === "1.00" ? 0.5 : 1;
    const positions = [], normals = [], uvs = [], indices = [];
    for (let i = 0; i < faces * 3 && i * 3 + 2 < nums.length; i++) {
      const [p, n, t] = [nums[i * 3], nums[i * 3 + 1], nums[i * 3 + 2]];
      positions.push(p[0] * scale, p[1] * scale, p[2] * scale);
      normals.push(...n);
      uvs.push(t[0], t[1]); // v already counts from the bottom in 1.x
      indices.push(i);
    }
    return { positions, normals, uvs, indices };
  }
  const view = new DataView(buffer);
  let o = bytes.indexOf(10) + 1; // after "version x.xx\n"
  if (Number(version[0]) >= 6) return parseChunked(bytes, view, o);
  const headerSize = view.getUint16(o, true);
  let vertexSize, numVerts, numFaces;
  const lods = [];
  const major = Number(version[0]);
  if (major === 2) {
    vertexSize = view.getUint8(o + 2);
    numVerts = view.getUint32(o + 4, true); numFaces = view.getUint32(o + 8, true);
  } else if (major === 3) {
    vertexSize = view.getUint8(o + 2);
    // u16 header size, u8 vertex size, u8 face size, u16 LOD size, u16 LOD count, u32 vertices, u32 faces.
    const numLods = view.getUint16(o + 6, true);
    numVerts = view.getUint32(o + 8, true); numFaces = view.getUint32(o + 12, true);
    o += headerSize;
    const verts = o; o += numVerts * vertexSize;
    const faces = o; o += numFaces * 12;
    for (let i = 0; i < numLods; i++) lods.push(view.getUint32(o + i * 4, true));
    return readGeometry(view, verts, vertexSize, numVerts, faces, numFaces, lods);
  } else if (major >= 4) {
    numVerts = view.getUint32(o + 4, true); numFaces = view.getUint32(o + 8, true);
    const numLods = view.getUint16(o + 12, true), numBones = view.getUint16(o + 14, true);
    vertexSize = 40;
    const headerAt = o;
    o += headerSize;
    const verts = o; o += numVerts * 40;
    const pulls = o;
    if (numBones) o += numVerts * 8; // skinning
    const faces = o; o += numFaces * 12;
    for (let i = 0; i < numLods; i++) lods.push(view.getUint32(o + i * 4, true));
    const g = readGeometry(view, verts, vertexSize, numVerts, faces, numFaces, lods), names = view.getUint32(headerAt + 16, true);
    o += numLods * 4;
    if (numBones) g.skin = readSkin(bytes, view, pulls, numVerts, o, numBones, o + numBones * 60, o + numBones * 60 + names, view.getUint16(headerAt + 20, true));
    return g;
  }
  o += headerSize;
  const verts = o; o += numVerts * vertexSize;
  return readGeometry(view, verts, vertexSize, numVerts, o, numFaces, lods);
}
// Version 6 and 7: chunks of { 8-byte name, u32 version, u32 size, data }.
// COREMESH 1 holds the vertices (40 bytes each, as in version 4) and faces;
// COREMESH 2 a u32 length and a Draco bitstream. LODS 1: u16 type, u8 count of
// high-quality levels, u32 count, then the face offsets of each level.
function parseChunked(bytes, view, o) {
  let core = null, skin = null;
  const lods = [];
  while (o + 16 <= bytes.length) {
    const name = new TextDecoder().decode(bytes.subarray(o, o + 8)).replace(/\0+$/, "");
    const version = view.getUint32(o + 8, true), size = view.getUint32(o + 12, true), at = o + 16;
    if (name === "COREMESH") core = { version, at };
    else if (name === "LODS" && version === 1) {
      const count = view.getUint32(at + 3, true);
      for (let i = 0; i < count; i++) lods.push(view.getUint32(at + 7 + i * 4, true));
    }
    else if (name === "SKINNING" && version === 1) skin = at;
    o = at + size;
  }
  // SKINNING 1: the vertices' bones, the bones, their names, the subsets (each after its count).
  const skinned = (g) => {
    if (skin === null) return g;
    const n = view.getUint32(skin, true), pulls = skin + 4, bones = pulls + n * 8 + 4, numBones = view.getUint32(bones - 4, true);
    const names = bones + numBones * 60 + 4, subsets = names + view.getUint32(names - 4, true) + 4;
    if (numBones && n === g.positions.length / 3) g.skin = readSkin(bytes, view, pulls, n, bones, numBones, names, subsets, view.getUint32(subsets - 4, true));
    return g;
  };
  if (!core) throw new Error("mesh without a COREMESH chunk");
  if (core.version === 1) {
    const numVerts = view.getUint32(core.at, true), verts = core.at + 4;
    const facesAt = verts + numVerts * 40;
    return skinned(readGeometry(view, verts, 40, numVerts, facesAt + 4, view.getUint32(facesAt, true), lods));
  }
  if (core.version === 2) {
    const data = new Int8Array(bytes.buffer, bytes.byteOffset + core.at + 4, view.getUint32(core.at, true));
    // Only the most detailed level: the others are coarser copies of the same shape, and
    // drawn together they cover its details (a protogen helmet's face under its plain shell).
    return dracoDecoder().then((draco) => skinned(decodeDraco(draco, data, lods)));
  }
  throw new Error(`COREMESH version ${core.version} is not known`);
}

// The Draco decoder (website/public/portal/draco/, Google's), loaded the first time
// a compressed mesh is drawn.
let dracoLoading = null;
function dracoDecoder() {
  dracoLoading ??= (async () => {
    if (!globalThis.DracoDecoderModule) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/portal/draco/draco_wasm_wrapper.js";
        script.onload = resolve;
        script.onerror = () => reject(new Error("the Draco decoder did not load"));
        document.head.append(script);
      });
    }
    const response = await fetch("/portal/draco/draco_decoder.wasm", { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`the Draco decoder: ${response.status}`);
    const wasmBinary = await response.arrayBuffer();
    // (without onAbort a decoder that can't start is never heard of again, and every mesh waiting for it with it)
    return new Promise((resolve, reject) => { globalThis.DracoDecoderModule({ wasmBinary, onModuleLoaded: resolve, onAbort: (why) => reject(new Error(`the Draco decoder: ${why}`)) }); });
  })();
  dracoLoading.catch(() => { dracoLoading = null; }); // a broken download: the next mesh asks again
  return dracoLoading;
}
// Roblox's Draco meshes: POSITION, the normals as a 3-component GENERIC
// attribute, TEX_COORD (v counted from the top, as in the other versions),
// then tangents and vertex colours (not needed here).
function decodeDraco(draco, data, lods) {
  const topFaces = lods.length > 1 ? lods[1] : 0;
  const decoder = new draco.Decoder(), mesh = new draco.Mesh();
  try {
    const status = decoder.DecodeArrayToMesh(data, data.byteLength, mesh);
    if (!status.ok() || mesh.ptr === 0) throw new Error(`Draco: ${status.error_msg()}`);
    const points = mesh.num_points(), faces = mesh.num_faces();
    const read = (attribute, components) => {
      if (!attribute || attribute.ptr === 0) return null;
      const n = points * components, size = n * 4, ptr = draco._malloc(size);
      decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco.DT_FLOAT32, size, ptr);
      const out = new Float32Array(draco.HEAPF32.buffer, ptr, n).slice();
      draco._free(ptr);
      return out;
    };
    const byType = (type) => { const id = decoder.GetAttributeId(mesh, type); return id >= 0 ? decoder.GetAttribute(mesh, id) : null; };
    let normalAttribute = byType(draco.NORMAL);
    for (let i = 0; !normalAttribute && i < mesh.num_attributes(); i++) {
      const a = decoder.GetAttribute(mesh, i);
      if (a.attribute_type() === draco.GENERIC && a.num_components() === 3) normalAttribute = a;
    }
    const positions = read(byType(draco.POSITION), 3);
    if (!positions) throw new Error("Draco mesh without positions");
    const normals = read(normalAttribute, 3) ?? new Float32Array(points * 3);
    const uv = read(byType(draco.TEX_COORD), 2) ?? new Float32Array(points * 2);
    const uvs = new Float32Array(points * 2);
    for (let i = 0; i < points; i++) { uvs[i * 2] = uv[i * 2]; uvs[i * 2 + 1] = 1 - uv[i * 2 + 1]; }
    const size = faces * 12, ptr = draco._malloc(size);
    decoder.GetTrianglesUInt32Array(mesh, size, ptr);
    const kept = topFaces > 0 && topFaces < faces ? topFaces : faces;
    const all = new Uint32Array(draco.HEAPU32.buffer, ptr, faces * 3).slice();
    draco._free(ptr);
    return { positions, normals, uvs, indices: all.slice(0, kept * 3), coarser: coarserOf(all, lods) };
  } finally {
    draco.destroy(mesh);
    draco.destroy(decoder);
  }
}

/** Which bones pull each vertex: { index, weight (4 bytes a vertex), bones: [{ name, parent, at: position, turn: 3x3 by rows }] }. */
function readSkin(bytes, view, pulls, numVerts, bonesAt, numBones, namesAt, subsetsAt, numSubsets) {
  const index = new Uint8Array(numVerts * 4), weight = new Uint8Array(numVerts * 4), bones = [], f = (o) => view.getFloat32(o, true);
  for (let i = 0; i < numBones; i++) {
    const o = bonesAt + i * 60, from = namesAt + view.getUint32(o, true), parent = view.getUint16(o + 4, true);
    let to = from; while (bytes[to]) to++;
    bones.push({ name: new TextDecoder().decode(bytes.subarray(from, to)), parent: parent === 0xffff ? -1 : parent, turn: Array.from({ length: 9 }, (_, k) => f(o + 12 + k * 4)), at: [f(o + 48), f(o + 52), f(o + 56)] });
  }
  // A vertex names its bones by their place in its subset's own list of (at most 26).
  for (let s = 0; s < numSubsets; s++) {
    const o = subsetsAt + s * 72, first = view.getUint32(o + 8, true), end = Math.min(numVerts, first + view.getUint32(o + 12, true));
    for (let v = first; v < end; v++) for (let k = 0; k < 4; k++) {
      const w = bytes[pulls + v * 8 + 4 + k], b = bytes[pulls + v * 8 + k];
      if (!w || b >= 26) continue;
      const bone = view.getUint16(o + 20 + b * 2, true);
      if (bone < numBones) { index[v * 4 + k] = bone; weight[v * 4 + k] = w; }
    }
  }
  return { index, weight, bones };
}

function readGeometry(view, verts, vertexSize, numVerts, faces, numFaces, lods) {
  const positions = new Float32Array(numVerts * 3), normals = new Float32Array(numVerts * 3), uvs = new Float32Array(numVerts * 2);
  for (let i = 0; i < numVerts; i++) {
    const at = verts + i * vertexSize;
    for (let k = 0; k < 3; k++) { positions[i * 3 + k] = view.getFloat32(at + k * 4, true); normals[i * 3 + k] = view.getFloat32(at + 12 + k * 4, true); }
    uvs[i * 2] = view.getFloat32(at + 24, true);
    uvs[i * 2 + 1] = 1 - view.getFloat32(at + 28, true); // Roblox v counts from the top
  }
  // The highest level of detail (faces up to the first LOD boundary); the coarser ones apart.
  const count = lods.length > 1 && lods[1] > 0 ? Math.min(numFaces, lods[1]) : numFaces, all = new Uint32Array(numFaces * 3);
  for (let i = 0; i < numFaces * 3; i++) all[i] = view.getUint32(faces + i * 4, true);
  return { positions, normals, uvs, indices: all.slice(0, count * 3), coarser: coarserOf(all, lods) };
}
/** The coarser levels of detail of a mesh, each its own indices. lods: where each level's faces start (and the last one's end). */
function coarserOf(all, lods) {
  const out = [];
  for (let i = 1; i + 1 < lods.length; i++) if (lods[i + 1] > lods[i] && lods[i + 1] * 3 <= all.length) out.push(all.slice(lods[i] * 3, lods[i + 1] * 3));
  return out;
}

// ---- loading (cached) -----------------------------------------------------------
const meshCache = new Map(), imageCache = new Map();
export function loadMesh(id) {
  if (!meshCache.has(id)) {
    meshCache.set(id, fetch(asset(id)).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`mesh ${id}: ${r.status}`))))
      .then(parseMesh).catch((error) => { console.warn(error.message); meshCache.delete(id); return null; }));
  }
  return meshCache.get(id);
}
/** An image as { width, height, data (RGBA) }, or null. */
export function loadImage(src) {
  if (!src) return Promise.resolve(null);
  if (!imageCache.has(src)) {
    imageCache.set(src, new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = Math.min(1024, img.naturalWidth), h = Math.min(1024, img.naturalHeight);
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        resolve({ width: w, height: h, data: ctx.getImageData(0, 0, w, h).data, element: img });
      };
      img.onerror = () => { imageCache.delete(src); resolve(null); }; // (asked for again next time)
      img.src = src;
    }));
  }
  return imageCache.get(src);
}

// ---- the R6 body texture (Roblox's compositing) ---------------------------------
// Roblox draws every R6 body part with one 1024x512 texture it builds from the
// body colours and the clothing. The recipe ships with the client
// (content/avatar/compositing, served as /portal/r6/): each layer is a flat
// mesh whose positions are pixels of that texture (y counted from the bottom)
// and whose texture coordinates pick from the layer's image. In order: the
// body colours (one mesh per part), a bundle part's base texture (the whole
// texture), the pants template, the shirt template, the T-shirt, a bundle
// part's overlay texture. The client's own R6 meshes (content/avatar/meshes)
// and bundle parts' meshes (CharacterMesh) are mapped onto that texture.
const CW = 1024, CH = 512;
const r6 = (name) => `/portal/r6/${name}.mesh`;
const BODY_BASE = { Torso: "CompositTorsoBase", "Left Arm": "CompositLeftArmBase", "Right Arm": "CompositRightArmBase", "Left Leg": "CompositLeftLegBase", "Right Leg": "CompositRightLegBase" };
export const BODY_MESH = { Torso: "torso", "Left Arm": "leftarm", "Right Arm": "rightarm", "Left Leg": "leftleg", "Right Leg": "rightleg" };
const BODY_SIZE = { Torso: [2, 2, 1] };

/** Fills a layer mesh's triangles into the texture `target`: from `image` (by the mesh's texture coordinates), or one colour. */
function paintLayer(target, mesh, image, color = null) {
  const { positions, uvs, indices } = mesh;
  const data = target.data, W = target.width, H = target.height;
  const iw = image?.width ?? 0, ih = image?.height ?? 0, idata = image?.data;
  for (let f = 0; f < indices.length; f += 3) {
    const ia = indices[f], ib = indices[f + 1], ic = indices[f + 2];
    const ax = positions[ia * 3], ay = H - positions[ia * 3 + 1];
    const bx = positions[ib * 3], by = H - positions[ib * 3 + 1];
    const cx = positions[ic * 3], cy = H - positions[ic * 3 + 1];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    const inv = 1 / area;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * inv;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * inv;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        let r, g, b, a;
        if (color) { [r, g, b] = color; a = 255; }
        else {
          const u = w0 * uvs[ia * 2] + w1 * uvs[ib * 2] + w2 * uvs[ic * 2];
          const v = w0 * uvs[ia * 2 + 1] + w1 * uvs[ib * 2 + 1] + w2 * uvs[ic * 2 + 1];
          const tx = Math.min(iw - 1, Math.max(0, Math.floor(u * iw)));
          const ty = Math.min(ih - 1, Math.max(0, Math.floor((1 - v) * ih)));
          const t = (ty * iw + tx) * 4;
          r = idata[t]; g = idata[t + 1]; b = idata[t + 2]; a = idata[t + 3];
          if (!a) continue;
        }
        blendOver(data, (y * W + x) * 4, r, g, b, a);
      }
    }
  }
}
/** A whole-texture layer (a bundle part's base or overlay texture). */
function paintFull(target, image) {
  const data = target.data, W = target.width, H = target.height;
  for (let y = 0; y < H; y++) {
    const ty = Math.min(image.height - 1, Math.floor(((y + 0.5) / H) * image.height));
    for (let x = 0; x < W; x++) {
      const t = (ty * image.width + Math.min(image.width - 1, Math.floor(((x + 0.5) / W) * image.width))) * 4;
      if (image.data[t + 3]) blendOver(data, (y * W + x) * 4, image.data[t], image.data[t + 1], image.data[t + 2], image.data[t + 3]);
    }
  }
}
function blendOver(data, o, r, g, b, a) {
  if (a === 255 || !data[o + 3]) { data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = Math.max(a, data[o + 3]); return; }
  const k = a / 255, keep = 1 - k;
  data[o] = r * k + data[o] * keep; data[o + 1] = g * k + data[o + 1] * keep; data[o + 2] = b * k + data[o + 2] * keep;
  data[o + 3] = a + data[o + 3] * keep;
}

const compositeCache = new Map();
/** The R6 body texture for one part: { width, height, data }. layers: { colors (part name -> hex), shirt, pants, tshirt, base, overlay } images. */
export function compositeOf(colors, layers, keyParts) {
  const key = JSON.stringify(keyParts);
  if (!compositeCache.has(key)) {
    compositeCache.set(key, (async () => {
      const names = ["CompositShirtTemplate", "CompositPantsTemplate", "CompositTShirt", ...Object.values(BODY_BASE)];
      const meshes = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await loadMesh(r6(name))])));
      if (Object.values(meshes).some((m) => !m)) return null;
      const target = { width: CW, height: CH, data: new Uint8ClampedArray(CW * CH * 4) };
      for (const [part, name] of Object.entries(BODY_BASE)) paintLayer(target, meshes[name], null, hexColor(colors[part] ?? "a3a2a5"));
      if (layers.base) paintFull(target, layers.base);
      if (layers.pants) paintLayer(target, meshes.CompositPantsTemplate, layers.pants);
      if (layers.shirt) paintLayer(target, meshes.CompositShirtTemplate, layers.shirt);
      if (layers.tshirt) paintLayer(target, meshes.CompositTShirt, layers.tshirt);
      if (layers.overlay) paintFull(target, layers.overlay);
      return target;
    })());
    if (compositeCache.size > 24) compositeCache.delete(compositeCache.keys().next().value);
  }
  const made = compositeCache.get(key);
  made.then((t) => { if (!t) compositeCache.delete(key); }, () => compositeCache.delete(key)); // (its meshes didn't come: tried again next time)
  return made;
}

// ---- body parts -------------------------------------------------------------------
// Faces of the classic clothing template (585x559): [x, y, w, h].
const TEMPLATE = {
  torso: { front: [231, 74, 128, 128], back: [427, 74, 128, 128], left: [361, 74, 64, 128], right: [165, 74, 64, 128], up: [231, 8, 128, 64], down: [231, 204, 128, 64] },
  right: { front: [217, 355, 64, 128], back: [85, 355, 64, 128], left: [151, 355, 64, 128], right: [19, 355, 64, 128], up: [217, 289, 64, 64], down: [217, 485, 64, 64] },
  left: { front: [308, 355, 64, 128], back: [440, 355, 64, 128], left: [374, 355, 64, 128], right: [506, 355, 64, 128], up: [308, 289, 64, 64], down: [308, 485, 64, 64] }
};
const TW = 585, TH = 559;
const hexColor = (hex) => [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];

/** The clothing template painted for one part: body colour, then the layers, then the T-shirt on the torso's front. */
function paintTemplate(color, layers, tshirt) {
  const canvas = document.createElement("canvas");
  canvas.width = TW; canvas.height = TH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = `#${color}`;
  ctx.fillRect(0, 0, TW, TH);
  for (const layer of layers) if (layer) ctx.drawImage(layer.element, 0, 0, TW, TH);
  if (tshirt) { const [x, y, w, h] = TEMPLATE.torso.front; ctx.drawImage(tshirt.element, x + w * 0.08, y + h * 0.08, w * 0.84, h * 0.84); }
  return { width: TW, height: TH, data: ctx.getImageData(0, 0, TW, TH).data };
}

// A box as triangles with the template's face regions as texture coordinates.
// The character faces -Z; +X is its right side. Each face lists its corners
// as seen from outside: top-left, top-right, bottom-right, bottom-left.
function boxGeometry([sx, sy, sz], regions) {
  const x = sx / 2, y = sy / 2, z = sz / 2;
  const faces = {
    front: [[x, y, -z], [-x, y, -z], [-x, -y, -z], [x, -y, -z], [0, 0, -1]],
    back: [[-x, y, z], [x, y, z], [x, -y, z], [-x, -y, z], [0, 0, 1]],
    right: [[x, y, z], [x, y, -z], [x, -y, -z], [x, -y, z], [1, 0, 0]],
    left: [[-x, y, -z], [-x, y, z], [-x, -y, z], [-x, -y, -z], [-1, 0, 0]],
    up: [[x, y, z], [-x, y, z], [-x, y, -z], [x, y, -z], [0, 1, 0]],
    down: [[x, -y, -z], [-x, -y, -z], [-x, -y, z], [x, -y, z], [0, -1, 0]]
  };
  const positions = [], normals = [], uvs = [], indices = [];
  for (const [name, [a, b, c, d, n]] of Object.entries(faces)) {
    const [rx, ry, rw, rh] = regions[name];
    const base = positions.length / 3;
    for (const p of [a, b, c, d]) { positions.push(...p); normals.push(...n); }
    // v counts from the bottom (as meshes): 1 - y / height.
    uvs.push(rx / TW, 1 - ry / TH, (rx + rw) / TW, 1 - ry / TH, (rx + rw) / TW, 1 - (ry + rh) / TH, rx / TW, 1 - (ry + rh) / TH);
    // Counter-clockwise seen from outside, as Roblox's meshes are.
    indices.push(base, base + 3, base + 2, base, base + 2, base + 1);
  }
  return { positions, normals, uvs, indices };
}

// The face decal: the front quarter of a cylinder around the head.
export function faceGeometry(segments = 12) {
  const positions = [], normals = [], uvs = [], indices = [];
  const radius = 0.625, half = 0.6;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const angle = (t - 0.5) * Math.PI / 2; // -45..45 degrees around -Z
    // u = 0 at the character's right (+X), as the viewer in front sees it on the left.
    const px = -Math.sin(angle) * radius, pz = -Math.cos(angle) * radius;
    positions.push(px, half, pz, px, -half, pz);
    normals.push(px / radius, 0, pz / radius, px / radius, 0, pz / radius);
    uvs.push(t, 1, t, 0);
    if (i < segments) { const b = i * 2; indices.push(b, b + 1, b + 3, b, b + 3, b + 2); }
  }
  return { positions, normals, uvs, indices };
}

// ---- the picture -----------------------------------------------------------------
// One drawable: geometry in its own space, a 3x4 matrix to the world,
// a texture or a flat colour, and how to treat transparency.
function matrixOf(cframe, scale = [1, 1, 1], offset = [0, 0, 0]) {
  const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cframe;
  return {
    r: [r00 * scale[0], r01 * scale[1], r02 * scale[2], r10 * scale[0], r11 * scale[1], r12 * scale[2], r20 * scale[0], r21 * scale[1], r22 * scale[2]],
    n: [r00, r01, r02, r10, r11, r12, r20, r21, r22],
    t: [x + r00 * offset[0] + r01 * offset[1] + r02 * offset[2], y + r10 * offset[0] + r11 * offset[1] + r12 * offset[2], z + r20 * offset[0] + r21 * offset[1] + r22 * offset[2]]
  };
}

/**
 * Loads everything the scene needs and returns its drawables (world space):
 * { geometry, matrix, texture, color, and how the texture's transparency
 * counts: cutout (see-through), under (the colour shows through), blend }.
 */
export async function drawablesOf(scene) {
  const [shirt, pants, tshirt, face] = await Promise.all([
    loadImage(scene.shirt && asset(scene.shirt)), loadImage(scene.pants && asset(scene.pants)), loadImage(scene.tshirt && asset(scene.tshirt)),
    loadImage(scene.face === "default" ? "/portal/face.png" : scene.face && asset(scene.face))
  ]);
  const colors = Object.fromEntries(scene.parts.map((p) => [p.name, p.color]));
  const out = [];
  let head = null;
  await Promise.all(scene.parts.map(async (part) => {
    if (part.name === "Head") {
      // The classic head is Roblox's own head mesh; a catalog head brings its
      // own. Where a head's texture is see-through the head's colour shows
      // (a dynamic head's texture is only its eyes and mouth).
      const [geometry, texture] = await Promise.all([loadMesh(part.headMesh?.meshId ?? "/portal/head.mesh"),
        loadImage(part.headMesh?.textureId && asset(part.headMesh.textureId))]);
      const scale = part.headMesh?.scale ?? [1, 1, 1];
      head = part;
      if (geometry) out.push({ geometry, matrix: matrixOf(part.cframe, scale), texture, color: hexColor(part.color), under: Boolean(texture) });
      if (face) out.push({ geometry: faceGeometry(), matrix: matrixOf(part.cframe, scale), texture: face, color: [255, 255, 255], blend: true });
      return;
    }
    // Roblox's R6 meshes, or a bundle part's (CharacterMesh), on the body texture.
    const [geometry, base, overlay] = await Promise.all([loadMesh(part.characterMesh ?? r6(BODY_MESH[part.name])),
      loadImage(part.baseTexture && asset(part.baseTexture)), loadImage(part.overlayTexture && asset(part.overlayTexture))]);
    const texture = geometry && await compositeOf(colors, { shirt, pants, tshirt, base, overlay },
      [colors, scene.shirt, scene.pants, scene.tshirt, part.baseTexture, part.overlayTexture]);
    if (geometry && texture) {
      // Roblox's own meshes are made for the standard part sizes.
      const standard = BODY_SIZE[part.name] ?? [1, 2, 1];
      const scale = part.characterMesh ? [1, 1, 1] : part.size.map((v, i) => v / standard[i]);
      out.push({ geometry, matrix: matrixOf(part.cframe, scale), texture, color: [255, 255, 255] });
      return;
    }
    // Without them: a box painted from the clothing templates.
    const regions = part.name === "Torso" ? TEMPLATE.torso : /Right/.test(part.name) ? TEMPLATE.right : TEMPLATE.left;
    const layers = part.name === "Torso" ? [pants, shirt] : /Arm/.test(part.name) ? [shirt] : [pants];
    out.push({ geometry: boxGeometry(part.size, regions), matrix: matrixOf(part.cframe),
      texture: paintTemplate(part.color, layers, part.name === "Torso" ? tshirt : null), color: [255, 255, 255] });
  }));
  await Promise.all((scene.accessories ?? []).map(async (accessory) => {
    const [geometry, texture] = await Promise.all([loadMesh(accessory.mesh.meshId), loadImage(accessory.mesh.textureId && asset(accessory.mesh.textureId))]);
    if (!geometry) return;
    out.push({ accessory: true, geometry, matrix: matrixOf(accessory.cframe, accessory.mesh.scale, accessory.mesh.offset), texture,
      // One-sided, as Roblox draws them: some items hide parts behind inward-facing shells
      // (a protogen helmet's face sits under a visor shell that faces in, so only the face shows).
      // A mirrored scale turns the triangles around.
      color: texture ? [255, 255, 255] : [163, 162, 165], cutout: Boolean(texture), mirrored: (accessory.mesh.scale ?? [1, 1, 1]).reduce((a, b) => a * b, 1) < 0 });
  }));
  return { drawables: out, head };
}

const VIEWS = {
  // Like Roblox's avatar thumbnails: turned a little, seen from slightly above.
  body: { yaw: -22, pitch: 8, fov: 28, margin: 1.08 },
  head: { yaw: -16, pitch: 4, fov: 24, margin: 1 }
};
const LIGHT = normalize([0.45, 0.75, -0.5]); // from the upper left of the picture, in front (+X is on the left)
function normalize(v) { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); }

/**
 * Draws the scene. size: pixels (square); view: "body" or "head"; yaw:
 * degrees the character is turned (default: the view's own).
 */
/** How far (studs) accessories may widen the picture beyond the body. */
export const ROOM = 0.9;
export async function renderAvatar(scene, { size = 420, view = "body", yaw = null, scale = 2 } = {}) {
  const { drawables, head } = await drawablesOf(scene);
  const preset = VIEWS[view] ?? VIEWS.body;
  const turn = ((yaw ?? preset.yaw) * Math.PI) / 180, tilt = (preset.pitch * Math.PI) / 180;
  const cy = Math.cos(turn), sy = Math.sin(turn), cp = Math.cos(tilt), sp = Math.sin(tilt);
  // World -> view: turn about Y, then tilt about X. The camera looks along +Z
  // (the character faces -Z, toward the camera).
  const toView = (x, y, z) => {
    const x1 = cy * x + sy * z, z1 = -sy * x + cy * z;
    return [x1, cp * y - sp * z1, sp * y + cp * z1];
  };
  // Transform every vertex once; find what to frame.
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const bodyLo = [...lo], bodyHi = [...hi];
  const headCenter = head ? toView(head.cframe[0], head.cframe[1], head.cframe[2]) : [0, 1.5, 0];
  for (const d of drawables) {
    const { positions, normals } = d.geometry;
    const count = positions.length / 3;
    const p = new Float32Array(count * 3), n = new Float32Array(count * 3);
    const { r, n: rot, t } = d.matrix;
    for (let i = 0; i < count; i++) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      const v = toView(r[0] * x + r[1] * y + r[2] * z + t[0], r[3] * x + r[4] * y + r[5] * z + t[1], r[6] * x + r[7] * y + r[8] * z + t[2]);
      p[i * 3] = v[0]; p[i * 3 + 1] = v[1]; p[i * 3 + 2] = v[2];
      const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
      const w = toView(rot[0] * nx + rot[1] * ny + rot[2] * nz, rot[3] * nx + rot[4] * ny + rot[5] * nz, rot[6] * nx + rot[7] * ny + rot[8] * nz);
      n[i * 3] = w[0]; n[i * 3 + 1] = w[1]; n[i * 3 + 2] = w[2];
      for (let k = 0; k < 3; k++) { if (v[k] < lo[k]) lo[k] = v[k]; if (v[k] > hi[k]) hi[k] = v[k]; if (!d.accessory) { if (v[k] < bodyLo[k]) bodyLo[k] = v[k]; if (v[k] > bodyHi[k]) bodyHi[k] = v[k]; } }
    }
    d.viewPositions = p; d.viewNormals = n;
  }
  if (!drawables.length) { lo = [-2, -3, -1]; hi = [2, 3, 1]; }
  // Accessories widen the picture only so far: big wings may leave it, the character doesn't shrink to a dot.
  if (bodyLo[1] < bodyHi[1]) for (let k = 0; k < 2; k++) { lo[k] = Math.max(lo[k], bodyLo[k] - ROOM); hi[k] = Math.min(hi[k], bodyHi[k] + ROOM); }
  // The frame: the whole character, or a box around the head (hats and hair
  // reach into it; they are cut at the edge as in Roblox's headshots).
  let cx, cyc, halfW, halfH;
  if (view === "head") { cx = headCenter[0]; cyc = headCenter[1] + 0.12; halfW = halfH = 1.28; }
  else { cx = (lo[0] + hi[0]) / 2; cyc = (lo[1] + hi[1]) / 2; halfW = (hi[0] - lo[0]) / 2; halfH = (hi[1] - lo[1]) / 2; }
  const half = Math.max(halfW, halfH) * preset.margin;
  const focal = 1 / Math.tan((preset.fov * Math.PI) / 360);
  const distance = half * focal + (hi[2] - lo[2]) / 2 + 0.5; // camera at z = -distance from the middle
  const midZ = (lo[2] + hi[2]) / 2;
  const camZ = midZ - distance;

  const W = size * scale, H = size * scale;
  const color = new Uint8ClampedArray(W * H * 4), depth = new Float32Array(W * H).fill(Infinity);
  const project = (x, y, z) => {
    const dz = z - camZ; // in front of the camera when positive
    const k = (focal / dz) * (W / 2);
    // The camera is in front of the character, so its right side (+X) is on the left.
    return [W / 2 - (x - cx) * k, H / 2 - (y - cyc) * k, dz];
  };
  // Opaque parts first, then cut-outs, then blended ones (the face).
  const order = [...drawables].sort((a, b) => (a.blend ? 2 : a.cutout ? 1 : 0) - (b.blend ? 2 : b.cutout ? 1 : 0));
  for (const d of order) rasterize(d, project, color, depth, W, H);

  // Average down (anti-aliasing) into the canvas.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(size, size);
  const out = image.data, samples = scale * scale;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) {
      const at = ((y * scale + j) * W + x * scale + i) * 4;
      const alpha = color[at + 3];
      r += color[at] * alpha; g += color[at + 1] * alpha; b += color[at + 2] * alpha; a += alpha;
    }
    const at = (y * size + x) * 4;
    if (a) { out[at] = r / a; out[at + 1] = g / a; out[at + 2] = b / a; out[at + 3] = a / samples; }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function rasterize(d, project, color, depth, W, H) {
  const { uvs, indices } = d.geometry;
  const P = d.viewPositions, N = d.viewNormals;
  const tex = d.texture, base = d.color;
  const tw = tex?.width ?? 0, th = tex?.height ?? 0, tdata = tex?.data;
  for (let f = 0; f < indices.length; f += 3) {
    const ia = indices[f], ib = indices[f + 1], ic = indices[f + 2];
    const a = project(P[ia * 3], P[ia * 3 + 1], P[ia * 3 + 2]);
    const b = project(P[ib * 3], P[ib * 3 + 1], P[ib * 3 + 2]);
    const c = project(P[ic * 3], P[ic * 3 + 1], P[ic * 3 + 2]);
    if (a[2] <= 0.05 || b[2] <= 0.05 || c[2] <= 0.05) continue;
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (area === 0) continue;
    // Back faces are skipped (both sides only where twoSided is set; a mirrored mesh's are the other way round).
    // (Triangles are counter-clockwise from outside; with screen y pointing
    // down a front face has a negative area here.)
    if ((d.mirrored ? area < 0 : area > 0) && !d.twoSided) continue;
    const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), maxX = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), maxY = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    if (minX > maxX || minY > maxY) continue;
    const wa = 1 / a[2], wb = 1 / b[2], wc = 1 / c[2];
    const ua = uvs[ia * 2] * wa, va = uvs[ia * 2 + 1] * wa, ub = uvs[ib * 2] * wb, vb = uvs[ib * 2 + 1] * wb, uc = uvs[ic * 2] * wc, vc = uvs[ic * 2 + 1] * wc;
    const flip = area > 0 ? -1 : 1;
    // Light per corner (key light and ambient), interpolated.
    const light = (i) => {
      const dot = (N[i * 3] * LIGHT[0] + N[i * 3 + 1] * LIGHT[1] + N[i * 3 + 2] * LIGHT[2]) * flip;
      const len = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
      return 0.62 + 0.48 * Math.max(0, dot / len);
    };
    const la = light(ia), lb = light(ib), lc = light(ic);
    const inv = 1 / area;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        let w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) * inv;
        let w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) * inv;
        let w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const w = w0 * wa + w1 * wb + w2 * wc; // 1 / depth
        const z = 1 / w;
        const at = y * W + x;
        if (z >= depth[at] - (d.blend ? -0.02 : 0)) continue;
        let r = base[0], g = base[1], bl = base[2], alpha = 255;
        if (tdata) {
          const u = (w0 * ua + w1 * ub + w2 * uc) * z, v = (w0 * va + w1 * vb + w2 * vc) * z;
          // Wrap, then nearest texel (the picture is averaged down afterwards).
          const tx = Math.min(tw - 1, Math.max(0, Math.floor((u - Math.floor(u)) * tw)));
          const ty = Math.min(th - 1, Math.max(0, Math.floor((1 - (v - Math.floor(v))) * th)));
          const t = (ty * tw + tx) * 4;
          alpha = tdata[t + 3];
          if (d.cutout && alpha < 13) continue;
          if (d.blend && alpha < 4) continue;
          if (d.under) {
            // The colour shows through the texture's see-through parts.
            const k = alpha / 255;
            r = tdata[t] * k + base[0] * (1 - k); g = tdata[t + 1] * k + base[1] * (1 - k); bl = tdata[t + 2] * k + base[2] * (1 - k);
          } else { r = (tdata[t] * base[0]) / 255; g = (tdata[t + 1] * base[1]) / 255; bl = (tdata[t + 2] * base[2]) / 255; }
          if (!d.blend) alpha = 255;
        }
        const shade = d.blend ? 1 : w0 * la + w1 * lb + w2 * lc;
        const o = at * 4;
        if (d.blend && color[o + 3]) {
          // Over what is there (the face on the head): no depth write.
          const k = alpha / 255;
          color[o] = color[o] * (1 - k) + r * k; color[o + 1] = color[o + 1] * (1 - k) + g * k; color[o + 2] = color[o + 2] * (1 - k) + bl * k;
          continue;
        }
        depth[at] = z;
        color[o] = r * shade; color[o + 1] = g * shade; color[o + 2] = bl * shade; color[o + 3] = alpha;
      }
    }
  }
}
