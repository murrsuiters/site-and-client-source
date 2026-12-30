// Avatar import (tools/avatar/fetch-avatar.mjs): dresses a character rig in a
// Roblox user's avatar from the local asset store: accessories (welded at
// their attachments, like Humanoid:AddAccessory), Shirt/Pants/T-shirt, face
// and body colours.
//
// The avatar is avatars/<userId>/avatar.json for AVATAR_USER=<userId>, or
// the one avatars/active.json names. AVATAR_USER=none turns it off.
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { newInstance, nameOf } from "./place-source.mjs";
import { multiply, inverse } from "./joints.mjs";
import { parse } from "./rbx-binary.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// BrickColor ids for body colours when avatar.json has no Color3s.
const BRICK = { 1001: [248, 248, 248], 1: [242, 243, 243], 208: [229, 228, 223], 194: [163, 162, 165], 199: [99, 95, 98],
  26: [27, 42, 53], 21: [196, 40, 28], 23: [13, 105, 172], 24: [245, 205, 48], 28: [40, 127, 71], 106: [218, 133, 65],
  125: [234, 184, 146], 18: [204, 142, 105], 38: [160, 95, 53], 192: [105, 64, 40], 217: [124, 92, 70], 226: [253, 234, 141],
  5: [215, 197, 154], 1030: [255, 204, 153], 101: [218, 134, 122], 9: [232, 186, 200], 330: [255, 152, 220], 1003: [17, 17, 17] };
const PARTS = { head: "Head", torso: "Torso", rightArm: "Right Arm", leftArm: "Left Arm", rightLeg: "Right Leg", leftLeg: "Left Leg" };
// Enum.AccessoryType by catalog asset type, as Roblox sets it on an
// accessory it puts on a character (some files leave it Unknown).
const ACCESSORY_TYPE = { 8: 1, 41: 2, 42: 3, 43: 4, 44: 5, 45: 6, 46: 7, 47: 8, 64: 9, 65: 10, 66: 11, 67: 12, 68: 13,
  69: 14, 70: 15, 71: 16, 72: 17, 76: 18, 77: 19 };

let cached;
const logged = new Set();
// Handle class, mesh and texture ids and attachment: what the server log
// shows per accessory, to tell why one does not appear.
function describe(accessory) {
  const handle = childrenOf(accessory).find((c) => nameOf(c) === "Handle");
  if (!handle) return `no Handle; children ${childrenOf(accessory).map((c) => c.ClassName).join(",")}`;
  const mesh = handle.ClassName === "MeshPart" ? handle : childrenOf(handle).find((c) => /Mesh$/.test(c.ClassName));
  const p = mesh?.Properties ?? {};
  const value = (v) => { v = v?.value; return typeof v === "string" ? v || "empty" : v?.uri ?? (v === undefined ? "missing" : typeof v); };
  const att = childrenOf(handle).filter((c) => c.ClassName === "Attachment").map(nameOf).join(",") || "none";
  return `Handle ${handle.ClassName}, mesh ${mesh?.ClassName ?? "none"} ${value(p.MeshId ?? p.MeshContent)}, texture ${value(p.TextureId ?? p.TextureID ?? p.TextureContent)}, attachment ${att}`;
}
function loadAvatar() {
  if (cached !== undefined) return cached;
  cached = null;
  let userId = process.env.AVATAR_USER;
  if (userId === "none") return cached;
  try { userId ??= String(JSON.parse(readFileSync(join(ROOT, "avatars", "active.json"), "utf8")).userId); } catch {}
  if (!userId) return cached;
  try {
    const avatar = JSON.parse(readFileSync(join(ROOT, "avatars", userId, "avatar.json"), "utf8"));
    const index = JSON.parse(readFileSync(join(ROOT, "assets", "index.json"), "utf8"));
    avatar.models = [];
    for (const asset of avatar.assets) {
      const entry = index.ids?.[asset.id];
      const file = entry && join(ROOT, "assets", "blobs", entry.hash);
      if (!file || !existsSync(file)) continue;
      try { avatar.models.push({ asset, bytes: readFileSync(file) }); } catch {}
    }
    console.log(`[avatar] user ${userId}: ${avatar.models.length}/${avatar.assets.length} items in the asset store`);
    cached = avatar;
  } catch (error) {
    console.log(`[avatar] user ${userId}: ${error.message}`);
  }
  return cached;
}

/** The default outfit (players without a saved avatar): { bodyColor3s, assets } or null. */
export function defaultOutfit() {
  const avatar = loadAvatar();
  return avatar && { bodyColor3s: avatar.bodyColor3s ?? {}, assets: avatar.assets ?? [] };
}

const childrenOf = (e) => (e.Children ?? []).filter((c) => c.Parent === e);
const descendants = (root) => { const out = [root]; for (let i = 0; i < out.length; i++) out.push(...childrenOf(out[i])); return out; };
const cframeOf = (e) => e?.Properties?.CFrame?.value;
const hex = (s) => (typeof s === "string" && /^[0-9a-f]{6}$/i.test(s) ? [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) : null);

// A fresh parse each time: every character gets its own instances.
function rootsOf(bytes) {
  const { result } = parse(bytes);
  return result.filter((e) => !e.Parent);
}
function adopt(instance, parent) {
  instance.Properties.Parent = { value: parent };
  if (instance.Parent !== parent) { try { instance.Parent = parent; } catch {} }
  parent.Children.push(instance);
}
function detach(instance) {
  const parent = instance.Parent;
  if (parent) parent.Children = parent.Children.filter((c) => c !== instance);
  instance.Properties.Parent = { value: null };
  try { instance.Parent = null; } catch {}
}

/** Dresses the R6 rig `model` (rbx-reader instances); returns what was added. */
/** An account's outfit (gameserver/portal.mjs avatarSpec) with its models from the asset store. */
function withModels(spec) {
  // Models already loaded (the public site's Worker reads them from R2).
  if (spec.models) return { ...spec, assets: spec.assets ?? [], models: spec.models };
  let index = {};
  try { index = JSON.parse(readFileSync(join(ROOT, "assets", "index.json"), "utf8")); } catch {}
  const models = [];
  for (const asset of spec.assets ?? []) {
    const entry = index.ids?.[asset.id];
    const file = entry && join(ROOT, "assets", "blobs", entry.hash);
    if (!file || !existsSync(file)) continue;
    try { models.push({ asset, bytes: readFileSync(file) }); } catch {}
  }
  return { ...spec, assets: spec.assets ?? [], models };
}

/**
 * Dresses the R6 rig `model`. spec: an account's outfit ({ bodyColor3s,
 * assets: [{ id, name, assetTypeId, meta }] }); without it, the imported
 * Roblox avatar (avatars/active.json or AVATAR_USER).
 */
export function applyAvatar(model, spec = null) {
  const avatar = spec ? withModels(spec) : loadAvatar();
  // outfit: what the character wears, for the game's appearance APIs
  // (server-runtime.mjs: GetHumanoidDescriptionFromUserId, GetAppliedDescription, ...).
  const done = { accessories: 0, clothing: 0, face: false, colors: false, outfit: null };
  if (!avatar) return done;
  const parts = new Map(childrenOf(model).filter((c) => /Part$/.test(c.ClassName)).map((p) => [nameOf(p), p]));
  // Character attachments by name (HatAttachment, HairAttachment, ...).
  const attachments = new Map();
  for (const part of parts.values()) for (const c of childrenOf(part)) if (c.ClassName === "Attachment") attachments.set(nameOf(c), { attachment: c, part });

  // Body colours.
  for (const [key, partName] of Object.entries(PARTS)) {
    const color = hex(avatar.bodyColor3s?.[`${key}Color3`]) ?? BRICK[avatar.bodyColors?.[`${key}ColorId`]];
    const part = parts.get(partName);
    if (color && part) { part.Properties.Color3uint8 = { value: color }; done.colors = true; }
  }
  // A "Body Colors" BodyColors with the parts' colours, as a Roblox character has (native/replication/src/character.rs
  // does the same; OHIO's framework waits for character:WaitForChild("Body Colors")).
  if (!childrenOf(model).some((c) => c.ClassName === "BodyColors")) {
    const props = { Name: "Body Colors" };
    const KEYS = { head: "HeadColor3", torso: "TorsoColor3", rightArm: "RightArmColor3", leftArm: "LeftArmColor3", rightLeg: "RightLegColor3", leftLeg: "LeftLegColor3" };
    for (const [key, partName] of Object.entries(PARTS)) {
      const c = parts.get(partName)?.Properties.Color3uint8?.value;
      if (Array.isArray(c) && c.length === 3) props[KEYS[key]] = c.every((v) => v <= 1) ? [...c] : c.map((v) => v / 255);
    }
    newInstance("BodyColors", props, model);
  }

  // Heads and body parts first: a dynamic head moves the head's
  // attachments, which the accessories are then welded to.
  const FIRST = new Set([17, 79, 27, 28, 29, 30, 31]);
  const models = [...avatar.models].sort((a, b) => Number(FIRST.has(b.asset.assetTypeId)) - Number(FIRST.has(a.asset.assetTypeId)));
  for (const { asset, bytes } of models) {
    const note = (text) => { if (!logged.has(asset.id)) { logged.add(asset.id); console.log(`[avatar] ${asset.name}: ${text}`); } };
    let roots;
    try { roots = rootsOf(bytes); }
    catch (error) { note(`could not read the file (${bytes.length} bytes, starts ${JSON.stringify(bytes.subarray(0, 8).toString("latin1"))}): ${error.message}`); continue; }
    // Body parts (27-31) hold R15, R15ArtistIntent, R15Fixed and R6 folders:
    // the R6 rig wears the R6 folder's CharacterMesh.
    if (roots.some((root) => root.ClassName === "Folder" && nameOf(root) === "R6")) {
      roots = roots.filter((root) => nameOf(root) === "R6");
    }
    // Some downloads wrap the item in a Model or Folder.
    roots = roots.flatMap((root) => /^(Model|Folder)$/.test(root.ClassName) ? childrenOf(root) : [root]);
    if (!roots.length) note("the file has no instances");
    for (const root of roots) {
      const cls = root.ClassName;
      if (cls === "Accessory" || cls === "Hat" || cls === "Accoutrement") {
        // The catalog item it came from (Humanoid:ApplyDescription diffs by asset id).
        root.assetId = Number(asset.id);
        if (cls === "Accessory" && !Number(root.Properties.AccessoryType?.value) && ACCESSORY_TYPE[asset.assetTypeId]) {
          root.Properties.AccessoryType = { value: ACCESSORY_TYPE[asset.assetTypeId] };
        }
        const worn = wearAccessory(model, root, parts, attachments, asset.meta);
        if (worn) done.accessories++;
        note(`${worn ? "worn" : "NOT worn"} (${describe(root)})`);
      } else if (cls === "Shirt" || cls === "Pants" || cls === "ShirtGraphic") {
        for (const old of childrenOf(model)) if (old.ClassName === cls) detach(old);
        root.assetId = Number(asset.id);
        adopt(root, model);
        done.clothing++;
        note(`${cls} ${String(root.Properties.ShirtTemplate?.value ?? root.Properties.PantsTemplate?.value ?? root.Properties.Graphic?.value ?? "")}`);
      } else if (cls === "Decal" && asset.assetTypeId === 18) {
        const head = parts.get("Head");
        const face = head && childrenOf(head).find((c) => c.ClassName === "Decal" && nameOf(c) === "face");
        if (face) { face.Properties.Texture = root.Properties.Texture; done.face = true; }
        note("face");
      } else if (cls === "CharacterMesh") {
        // R6 body part mesh (BodyPart: 0 Head, 1 Torso, 2 LeftArm, 3 RightArm, 4 LeftLeg, 5 RightLeg).
        const bodyPart = Number(root.Properties.BodyPart?.value);
        for (const old of childrenOf(model)) if (old.ClassName === "CharacterMesh" && Number(old.Properties.BodyPart?.value) === bodyPart) detach(old);
        adopt(root, model);
        note(`body part mesh for ${["Head", "Torso", "Left Arm", "Right Arm", "Left Leg", "Right Leg"][bodyPart] ?? bodyPart} (mesh ${root.Properties.MeshId?.value})`);
      } else if (cls === "SpecialMesh" && (asset.assetTypeId === 17 || asset.assetTypeId === 79)) {
        // A classic head shape, or a dynamic head's R6 form (its asset holds
        // a SpecialMesh and Vector3Values with its attachment positions):
        // replaces the Head's mesh.
        const head = parts.get("Head");
        const mesh = head && childrenOf(head).find((c) => c.ClassName === "SpecialMesh");
        if (mesh) detach(mesh);
        if (head) { root.Properties.Name = { value: "Mesh" }; adopt(root, head); }
        let moved = 0;
        for (const value of roots.filter((r) => r.ClassName === "Vector3Value")) {
          const attachment = head && childrenOf(head).find((c) => c.ClassName === "Attachment" && nameOf(c) === nameOf(value));
          const v = value.Properties.Value?.value;
          if (!attachment || !Array.isArray(v)) continue;
          const cf = attachment.Properties.CFrame?.value ?? [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
          attachment.Properties.CFrame = { value: [...v.slice(0, 3).map(Number), ...cf.slice(3)] };
          moved++;
        }
        // The face is part of a dynamic head's mesh.
        if (asset.assetTypeId === 79) {
          const face = head && childrenOf(head).find((c) => c.ClassName === "Decal" && nameOf(c) === "face");
          if (face) detach(face);
        }
        note(`${asset.assetTypeId === 79 ? "dynamic head" : "head"} mesh ${assetIdOf(root.Properties.MeshId?.value)}${moved ? `, ${moved} attachments` : ""}`);
      } else if (cls === "Vector3Value" && asset.assetTypeId === 79) {
        // (read with the head's SpecialMesh above)
      } else note(`skipped: a ${cls}, not an accessory or clothing`);
    }
  }
  // A dynamic-head avatar draws its face with face accessories (eyes, mouth):
  // the classic face decal would show through them.
  if (!done.face && avatar.assets.some((a) => a.assetTypeId === 42)) {
    const head = parts.get("Head");
    const face = head && childrenOf(head).find((c) => c.ClassName === "Decal" && nameOf(c) === "face");
    if (face) detach(face);
  }
  // The colours the body ended up with (0-255) and the items worn.
  const colors = {};
  for (const [key, partName] of Object.entries(PARTS)) {
    const value = parts.get(partName)?.Properties.Color3uint8?.value;
    if (Array.isArray(value)) colors[key] = value.every((c) => c <= 1) ? value.map((c) => Math.round(c * 255)) : value.map(Number);
  }
  done.outfit = {
    colors,
    assets: (avatar.assets ?? []).filter((a) => Number(a.id)).map((a) => ({ id: Number(a.id), name: String(a.name ?? ""), assetTypeId: Number(a.assetTypeId) }))
  };
  return done;
}

const DEG = Math.PI / 180;
// CFrame.new(x, y, z) * CFrame.fromEulerAnglesXYZ(rx, ry, rz) as 12 numbers.
function cframeFrom(position, rotation) {
  const [rx, ry, rz] = rotation.map((v) => v * DEG);
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rx * Ry * Rz
  return [...position,
    cy * cz, -cy * sz, sy,
    cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy,
    sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy];
}

function wearAccessory(model, accessory, parts, attachments, meta = null) {
  const handle = childrenOf(accessory).find((c) => nameOf(c) === "Handle" && /Part$/.test(c.ClassName));
  if (!handle) return false;
  // Thumbnail cameras and similar are catalog-only.
  for (const c of childrenOf(accessory)) if (c.ClassName === "Configuration" || c.ClassName === "Camera") detach(c);
  for (const c of childrenOf(handle)) if (c.ClassName === "Camera") detach(c);
  let target, c0, c1;
  const own = childrenOf(handle).find((c) => c.ClassName === "Attachment" && attachments.has(nameOf(c)));
  if (own) {
    target = attachments.get(nameOf(own));
    c0 = cframeOf(own);
    c1 = cframeOf(target.attachment);
  } else {
    // Legacy hat: AttachmentPoint against the top of the head.
    target = attachments.get("HatAttachment") ?? { part: parts.get("Head"), attachment: null };
    if (!target.part) return false;
    c0 = accessory.Properties.AttachmentPoint?.value ?? [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    c1 = cframeOf(target.attachment) ?? [0, 0.5, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  const partFrame = cframeOf(target.part);
  if (!c0 || !c1 || !partFrame) return false;
  // The user's accessory adjustment (avatar editor): an offset and rotation
  // in the character attachment's space, and a scale of the item about its
  // attachment point.
  const vec = (v, fallback) => (v ? [Number(v.X ?? v.x ?? fallback), Number(v.Y ?? v.y ?? fallback), Number(v.Z ?? v.z ?? fallback)] : null);
  const position = vec(meta?.position, 0), rotation = vec(meta?.rotation, 0), scale = vec(meta?.scale, 1);
  if (position || rotation) c1 = multiply(c1, cframeFrom(position ?? [0, 0, 0], rotation ?? [0, 0, 0]));
  if (scale && scale.some((v) => v !== 1) && scale.every((v) => v > 0)) {
    c0 = [c0[0] * scale[0], c0[1] * scale[1], c0[2] * scale[2], ...c0.slice(3)];
    const size = handle.Properties.size?.value ?? handle.Properties.Size?.value;
    if (Array.isArray(size)) handle.Properties.size = { value: size.map((v, i) => v * scale[i]) };
    for (const mesh of childrenOf(handle)) {
      if (mesh.ClassName !== "SpecialMesh") continue;
      const s = mesh.Properties.Scale?.value ?? [1, 1, 1];
      mesh.Properties.Scale = { value: s.map((v, i) => v * scale[i]) };
    }
  }
  // Handle.CFrame = Part1.CFrame * C1 * C0:Inverse() (Part0 = Handle).
  handle.Properties.CFrame = { value: multiply(multiply(partFrame, c1), inverse(c0)) };
  Object.assign(handle.Properties, {
    Anchored: { value: false }, CanCollide: { value: false }, CanTouch: { value: false },
    CanQuery: { value: false }, Massless: { value: true }
  });
  delete handle.Properties.NetworkOwnerV3;
  newInstance("Weld", { Name: "AccessoryWeld", Part0: handle, Part1: target.part, C0: c0, C1: c1 }, handle);
  adopt(accessory, model);
  return true;
}

// ---- 3D preview (portal) ------------------------------------------------------------
const assetIdOf = (content) => /(\d{3,})/.exec(String(content?.uri ?? content ?? ""))?.[1] ?? null;
const vec3 = (v, fallback) => (Array.isArray(v) && v.length >= 3 ? v.slice(0, 3).map(Number) : fallback);

/**
 * What the site's 3D viewer draws for an outfit: the R6 rig dressed exactly
 * as in game (applyAvatar), in the HumanoidRootPart's frame. CFrames are 12
 * numbers (x, y, z, then the rotation matrix by rows); asset ids are served
 * by /v1/asset?id=.
 *   { parts: [{ name, size, cframe, color, characterMesh, baseTexture,
 *     overlayTexture, headMesh }], shirt, pants,
 *     tshirt, face, accessories: [{ name, size, cframe, mesh: { meshId,
 *     textureId, scale, offset, version } }] }
 */
export async function avatarScene(spec, { rig = null } = {}) {
  // rig: a fresh R6 rig Model (the public site's Worker builds one from
  // JSON; here, the client's own rig file through makeLocalCharacter).
  let model, root;
  if (rig) {
    model = rig;
    root = childrenOf(model).find((c) => nameOf(c) === "HumanoidRootPart");
    applyAvatar(model, spec);
  } else {
    const { makeLocalCharacter } = await import("./local-character.mjs");
    ({ model, root } = makeLocalCharacter([], { withAnimate: false, avatar: spec, name: "preview" }));
  }
  const base = inverse(root.Properties.CFrame.value);
  const rel = (e) => multiply(base, e.Properties.CFrame.value);
  const hex = (c) => (Array.isArray(c) ? c.map((v) => Math.round(v <= 1 && c.every((x) => x <= 1) ? v * 255 : v).toString(16).padStart(2, "0")).join("") : "a3a2a5");
  const kids = childrenOf(model);
  // Bundle body parts (R6): the mesh, and the textures drawn under and over the clothing.
  const characterMeshes = new Map(kids.filter((c) => c.ClassName === "CharacterMesh")
    .map((c) => [Number(c.Properties.BodyPart?.value), { mesh: assetIdOf(c.Properties.MeshId?.value),
      base: assetIdOf(c.Properties.BaseTextureId?.value), overlay: assetIdOf(c.Properties.OverlayTextureId?.value) }]));
  const BODY = ["Head", "Torso", "Left Arm", "Right Arm", "Left Leg", "Right Leg"];
  const parts = kids.filter((c) => BODY.includes(nameOf(c))).map((p) => {
    const special = childrenOf(p).find((c) => c.ClassName === "SpecialMesh");
    const fileMesh = special && Number(special.Properties.MeshType?.value) === 5 ? assetIdOf(special.Properties.MeshId?.value ?? special.Properties.MeshContent?.value) : null;
    return {
      name: nameOf(p), size: vec3(p.Properties.size?.value, [1, 1, 1]), cframe: rel(p), color: hex(p.Properties.Color3uint8?.value),
      characterMesh: characterMeshes.get(BODY.indexOf(nameOf(p)))?.mesh ?? null,
      baseTexture: characterMeshes.get(BODY.indexOf(nameOf(p)))?.base ?? null,
      overlayTexture: characterMeshes.get(BODY.indexOf(nameOf(p)))?.overlay ?? null,
      // A head from the catalog (classic or dynamic): its mesh replaces the default head.
      headMesh: fileMesh && { meshId: fileMesh, textureId: assetIdOf(special.Properties.TextureId?.value), scale: vec3(special.Properties.Scale?.value, [1, 1, 1]) }
    };
  });
  const clothing = (cls, key) => assetIdOf(kids.find((c) => c.ClassName === cls)?.Properties?.[key]?.value);
  const head = kids.find((c) => nameOf(c) === "Head");
  const faceDecal = head && childrenOf(head).find((c) => c.ClassName === "Decal" && nameOf(c) === "face");
  const faceValue = faceDecal ? String(faceDecal.Properties.Texture?.value ?? faceDecal.Properties.TextureContent?.value ?? "") : "";
  const accessories = [];
  for (const acc of kids.filter((c) => /^(Accessory|Hat|Accoutrement)$/.test(c.ClassName))) {
    const handle = childrenOf(acc).find((c) => nameOf(c) === "Handle");
    if (!handle) continue;
    const special = childrenOf(handle).find((c) => /Mesh$/.test(c.ClassName));
    const p = special?.Properties ?? handle.Properties;
    const meshId = assetIdOf(p.MeshId?.value ?? p.MeshContent?.value);
    if (!meshId) continue;
    let scale = vec3(special?.Properties.Scale?.value, [1, 1, 1]);
    if (!special && handle.ClassName === "MeshPart") {
      const size = vec3(handle.Properties.size?.value, [1, 1, 1]), initial = vec3(handle.Properties.InitialSize?.value, size);
      scale = size.map((v, i) => (initial[i] ? v / initial[i] : 1));
    }
    // The texture: the mesh's own, or (newer accessories, PBR "Shiny" ones) the colour map of a SurfaceAppearance on the handle,
    // which Roblox draws instead (a MeshPart whose TextureID is empty was drawn untextured on the site's pictures).
    const surface = childrenOf(handle).find((c) => c.ClassName === "SurfaceAppearance")?.Properties;
    const textureId = assetIdOf(p.TextureId?.value ?? p.TextureID?.value ?? p.TextureContent?.value) ??
      assetIdOf(surface?.ColorMap?.value ?? surface?.ColorMapContent?.value);
    accessories.push({ name: nameOf(acc), size: vec3(handle.Properties.size?.value, [1, 1, 1]), cframe: rel(handle),
      mesh: { meshId, textureId, scale,
        offset: vec3(special?.Properties.Offset?.value, [0, 0, 0]) } });
  }
  return {
    parts, accessories,
    shirt: clothing("Shirt", "ShirtTemplate"), pants: clothing("Pants", "PantsTemplate"), tshirt: clothing("ShirtGraphic", "Graphic"),
    face: !faceDecal ? null : assetIdOf(faceValue) ?? (/face\.png/i.test(faceValue) || !faceValue ? "default" : null)
  };
}
