import "./rbx-reader-patch.mjs"; // parsed instances keep one copy of their properties
import { readFileSync } from "node:fs";
import { newInstance, nameOf } from "./place-source.mjs";
import { loadClientScript } from "./client-scripts.mjs";
import { encodeAttributes } from "./attributes.mjs";
import { SCRIPT_SOURCE } from "./script-codec.mjs";
import { DEFAULT_PLAYER_SCRIPTS } from "./default-scripts.mjs";
import { applyAvatar } from "./avatar.mjs";
import { parse } from "./rbx-binary.mjs";

const CONTENT = new URL("../../client/engine/webclient/content/", import.meta.url);

// The complete stock R6 rig shipped with the client: HumanoidRootPart with the
// stock RootJoint (C0 = C1 = 0,0,0, -1,0,0, 0,0,1, 0,1,0), Torso with the five
// stock Motor6Ds, limbs, head and Humanoid.
const R6_RIG = "avatar/morpherEditorR6.rbxmx";
// Stock R6 Animate LocalScript (the one the engine's loadHumanoidAnimationScripts uses).
// Its bytecode is about 12 KB, far over the client's 256-byte limit, so by
// default the character gets the small procedural Animate from
// tools/client-scripts/animate instead. CHARACTER_ANIMATE=stock|small|none.
// Without compiled Source the small scripts could not run, so they are only
// added in compiled mode.
const COMPILED = SCRIPT_SOURCE === "compiled";
// Since large scripts run (24-byte trailer, script-codec.mjs) the default is
// the stock R6 Animate: keyframe animations through the Animator, the ones
// Roblox uses today. It needs the animation assets in the local store
// (tools/assets/extract.mjs always fetches them); without them it falls
// back to the small procedural one so characters still move their limbs.
function animationsStored() {
  try {
    const ids = JSON.parse(readFileSync(new URL("../assets/index.json", import.meta.url), "utf8")).ids ?? {};
    return Boolean(ids["180426354"] && ids["180435571"]);
  } catch { return false; }
}
// Decided when the first character is made: reading the asset index (several
// MB of JSON) at startup left about 10 MB in every game server's process.
let characterAnimate = null;
const CHARACTER_ANIMATE = () => (characterAnimate ??= process.env.CHARACTER_ANIMATE || (!COMPILED || animationsStored() ? "stock" : "small"));
// Small client scripts that stand in for PlayerModule (keyboard control and a
// follow camera), each split into ModuleScripts under the 256-byte limit.
// CHARACTER_SCRIPTS is a comma list of tools/client-scripts directories.
// With the stock PlayerModule installed (default-scripts.mjs) they are not needed.
const CHARACTER_SCRIPTS = (process.env.CHARACTER_SCRIPTS ?? (COMPILED && !DEFAULT_PLAYER_SCRIPTS ? "control,camera" : "")).split(",").filter(Boolean);
const R6_ANIMATE = "avatar/unification/humanoidAnimateR6WithFace.rbxm";

function loadRoots(path) {
  const { result } = parse(readFileSync(new URL(path, CONTENT)));
  return result.filter((entry) => !entry.Parent);
}

function children(instance) {
  return instance.Children.filter((child) => child.Parent === instance);
}

function descendantsOf(root) {
  const out = [root];
  for (let index = 0; index < out.length; index++) out.push(...children(out[index]));
  return out;
}

function toUint8Color(value) {
  if (!Array.isArray(value)) return value;
  return value.every((channel) => channel <= 1) ? value.map((channel) => Math.round(channel * 255)) : value;
}

// Parsed instances keep their values in Properties only (rbx-reader-patch.mjs).
const prop = (instance, name) => instance?.Properties?.[name]?.value;
function findSpawn(world) {
  const spawns = world.filter(({ instance }) => instance.ClassName === "SpawnLocation" &&
    prop(instance, "Neutral") && prop(instance, "CFrame")?.slice(0, 3).every(Number.isFinite));
  return spawns.reduce((nearest, entry) => {
    const [x, , z] = prop(entry.instance, "CFrame");
    const [nx, , nz] = prop(nearest.instance, "CFrame");
    return Math.hypot(x, z) < Math.hypot(nx, nz) ? entry : nearest;
  }, spawns[0])?.instance;
}

/**
 * Builds the local player's character and Player instance.
 * Returns { model, player, entries } where entries are { instance, parent }
 * in parent-before-child order; parent is an instance, or the string
 * "Workspace"/"Players" for the service roots.
 */
/** Roblox's verified check mark, a private-use character drawn by the client's emoji font. */
export const VERIFIED_MARK = "\uE000";

/** ReggieAge (any age the site allows, 16 and over), ReggieGender and ReggieFreeUse as the Player's attributes (AttributesSerialize), or nothing. */
function tagAttributes(tag) {
  const list = [];
  if (Number.isInteger(tag?.age) && tag.age >= 16 && tag.age <= 99) list.push(["ReggieAge", tag.age]);
  if (typeof tag?.gender === "string" && tag.gender) list.push(["ReggieGender", tag.gender.slice(0, 20)]);
  if (tag?.freeUse === true) list.push(["ReggieFreeUse", true]);
  if (["Top", "Switch", "Bottom"].includes(tag?.preference)) list.push(["ReggiePreference", tag.preference]);
  if (Number.isInteger(tag?.minutes) && tag.minutes > 0) list.push(["ReggieMinutes", tag.minutes]);
  const bytes = encodeAttributes(list);
  return bytes ? { AttributesSerialize: bytes.toString("latin1") } : {};
}

export function makeLocalCharacter(world, { userId = 1, name = "local", displayName = null, withAnimate = true, dropHeight = 0, avatar = null, verified = false, tag = null } = {}) {
  displayName ||= name;
  // The verified mark (admin panel, 5.13): this client's player list and
  // menu don't draw one from HasVerifiedBadge, so it is part of the name
  // players see: Roblox's own check-mark character (U+E000, in the client's
  // emoji font), as Roblox's UI appends it to a name.
  if (verified && !displayName.endsWith(VERIFIED_MARK)) displayName = `${displayName} ${VERIFIED_MARK}`;
  const spawn = findSpawn(world);
  const [x, y, z] = prop(spawn, "CFrame") ?? [0, 8, 0];
  const floor = y + (prop(spawn, "size")?.[1] ?? 0) / 2;

  const model = loadRoots(R6_RIG).find((entry) => entry.ClassName === "Model");
  const torso = children(model).find((part) => nameOf(part) === "Torso");
  const root = children(model).find((part) => nameOf(part) === "HumanoidRootPart");
  const humanoid = children(model).find((part) => part.ClassName === "Humanoid");
  if (!torso || !root || !humanoid) throw new Error(`${R6_RIG} is missing Torso, HumanoidRootPart or Humanoid`);

  // The imported avatar (tools/avatar): accessories, clothing, colours.
  const { outfit } = applyAvatar(model, avatar);

  // Translate the whole rig so the torso stands on the spawn. Rotations are kept.
  const torsoFrame = torso.Properties.CFrame.value;
  // Later players stand a few studs apart on the spawn instead of inside
  // each other (3.3): UserId 1 at its centre, then around it.
  const slot = Math.max(0, userId - 1);
  const offset = slot ? [Math.cos(slot * 2.4) * 4, Math.sin(slot * 2.4) * 4] : [0, 0];
  const shift = [x + offset[0] - torsoFrame[0], floor + 3 + dropHeight - torsoFrame[1], z + offset[1] - torsoFrame[2]];
  for (const part of descendantsOf(model)) {
    if (part.ClassName !== "Part" && part.ClassName !== "MeshPart") continue;
    const [px, py, pz, ...rotation] = part.Properties.CFrame.value;
    part.Properties.CFrame = { value: [px + shift[0], py + shift[1], pz + shift[2], ...rotation] };
    part.Properties.Anchored = { value: false };
    if (part.Properties.Color3uint8) part.Properties.Color3uint8 = { value: toUint8Color(part.Properties.Color3uint8.value) };
  }
  root.Properties.CanCollide = { value: false };
  // Network ownership: NetworkOwnerV3 is the owning peer id (a varint on the
  // wire). Owning its rig is what lets the client simulate the character.
  // CHARACTER_OWNER=none leaves it server-owned.
  // The owner is the client's assigned peer id (CLIENT_PEER, 5 like stock).
  // With owner == the server's peer byte (1), the client simulates the rig
  // but never sends its physics (task 1.11).
  const owner = process.env.CHARACTER_OWNER ?? String(process.env.GLOBALS_PEER || 5);
  if (owner !== "none") {
    for (const part of descendantsOf(model)) {
      if (part.ClassName === "Part" || part.ClassName === "MeshPart") part.Properties.NetworkOwnerV3 = { value: Number(owner) };
    }
  }
  // The rig file stores Health and MaxHealth as 0; a spawned character has 100.
  for (const humanoid of descendantsOf(model)) {
    if (humanoid.ClassName !== "Humanoid") continue;
    if (!Number(humanoid.Properties.MaxHealth?.value)) humanoid.Properties.MaxHealth = { value: 100 };
    if (!Number(humanoid.Properties.Health_XML?.value)) humanoid.Properties.Health_XML = { value: 100 };
  }
  model.Properties.Name = { value: name };
  model.Properties.PrimaryPart = { value: root };
  // The name over the character (4.7): the Humanoid's DisplayName.
  humanoid.Properties.DisplayName = { value: displayName };
  if (!children(humanoid).some((child) => child.ClassName === "Animator")) newInstance("Animator", {}, humanoid);

  if (withAnimate && CHARACTER_ANIMATE() === "small") {
    loadClientScript("animate", model);
  } else if (withAnimate && CHARACTER_ANIMATE() === "stock") {
    const animate = loadRoots(R6_ANIMATE).find((entry) => entry.ClassName === "LocalScript");
    if (animate) {
      // rbx-reader exposes Parent as a getter over Properties.Parent.
      animate.Properties.Parent = { value: model };
      model.Children.push(animate);
    }
    // Other players' animations arrive as the real tracks (Animator
    // OnCombinedUpdate relayed by remotes.mjs). REMOTE_ANIMATE=1 instead
    // animates them on each client from their movement (the old stand-in).
    if (process.env.REMOTE_ANIMATE === "1") loadClientScript("remote-animate", model);
  }

  if (withAnimate) for (const dir of CHARACTER_SCRIPTS) loadClientScript(dir, model);
  // Roblox's own chat window (CoreGui) is used; the stand-in window is
  // opt-in (CHAT_UI=1).
  if (withAnimate && process.env.CHAT !== "0" && process.env.CHAT_UI === "1") loadClientScript("chat-ui", model);

  const player = newInstance("Player", {
    Name: name, DisplayName: displayName, UserId: userId, Character: model,
    // The verified mark next to the name (admin panel, 5.13).
    ...(verified ? { HasVerifiedBadge: true } : {}),
    // The name tag's age and gender (player-tags client script, games with tags on).
    ...tagAttributes(tag),
    CameraMinZoomDistance: 0.5, CameraMaxZoomDistance: 400,
    // Chat permission, as a Roblox server replicates it (Enum.ChatPrivacyMode.
    // AllUsers): CanUserChatAsync reads it and the chat window needs it.
    ChatPrivacyMode: 0, SuperSafeChatReplicate: false
  });
  newInstance("Backpack", {}, player);
  newInstance("PlayerGui", {}, player);

  const entries = [];
  for (const instance of descendantsOf(model)) {
    entries.push({ instance, parent: instance === model ? "Workspace" : instance.Parent });
  }
  for (const instance of descendantsOf(player)) {
    entries.push({ instance, parent: instance === player ? "Players" : instance.Parent });
  }
  return { model, player, root, entries, outfit };
}
