import "./rbx-reader-patch.mjs"; // parsed instances keep one copy of their properties
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { findSurfaceJoints } from "./joints.mjs";
import { parse } from "./rbx-binary.mjs";
import { readPlace } from "./place-reader.mjs";

const PART_CLASSES = new Set(["Part", "WedgePart", "CornerWedgePart", "TrussPart", "SpawnLocation", "Seat", "VehicleSeat",
  "MeshPart", "UnionOperation", "SkateboardPlatform", "FlagStand"]);
const prop = (e, k) => e.Properties?.[k]?.value;
/**
 * Load-time physics setup for Workspace (task 3.4):
 *  - surface joints (gameserver/joints.mjs): old places hold buildings
 *    together with Studs/Inlet/Weld surfaces, not saved joints;
 *  - loose unanchored parts (not in a character) get NetworkOwnerV3 = the
 *    client peer (5): a client simulates them and reports their physics.
 *    Unowned, they were simulated for a while and then froze in the air.
 */
export function prepareWorkspacePhysics(workspace, report = {}) {
  const parts = [];
  // Direct children only: a parsed instance's Children also lists deeper
  // descendants, which visited every part once per ancestor and made the
  // same joint many times over (Crossroads: 41,976 joints for 4,361 pairs,
  // all sent to each client as it joined).
  const walk = (e) => { for (const c of e.Children ?? []) { if (c.Parent !== e) continue; if (PART_CLASSES.has(c.ClassName)) parts.push(c); walk(c); } };
  walk(workspace);
  if (process.env.JOIN_SURFACES !== "0") {
    const joints = findSurfaceJoints(parts, {
      cframe: (p) => prop(p, "CFrame"), size: (p) => prop(p, "size") ?? prop(p, "Size"),
      surface: (p, name) => Number(prop(p, name) ?? 0), anchored: (p) => Boolean(prop(p, "Anchored"))
    });
    for (const j of joints) newInstance(j.className, { Name: j.className, Part0: j.a, Part1: j.b, C0: j.c0, C1: j.c1 }, j.a);
    report.joints = joints.length;
  }
  if (process.env.LOOSE_OWNER !== "none") {
    let owned = 0;
    // Not enumerable: the report goes into the place summary (JSON).
    Object.defineProperty(report, "looseParts", { value: [], enumerable: false });
    for (const p of parts) if (!prop(p, "Anchored") && prop(p, "NetworkOwnerV3") === undefined) {
      p.Properties.NetworkOwnerV3 = { value: Number(process.env.LOOSE_OWNER ?? 5) };
      report.looseParts.push(p);
      owned++;
    }
    report.looseOwned = owned;
  }
  return report;
}

// Services the client is allowed to see, in bind order. Workspace must stay
// first: the world records and character reference it as id 1.
export const CLIENT_SERVICES = [
  "Workspace",
  "Players",
  "Lighting",
  "ReplicatedFirst",
  "ReplicatedStorage",
  "StarterGui",
  "StarterPack",
  "StarterPlayer",
  "SoundService",
  "Teams",
  "Chat",
  "TextChatService",
  // Roblox's own remotes for its UI (menu, top bar, player list), filled the
  // way a Roblox server's CoreScripts fill it (ROBLOX_REMOTES below).
  "RobloxReplicatedStorage",
  // The client's friend cache (what Player:RevokeFriendship / RequestFriendship check before they send anything) is filled by this
  // service's RemoteFriendStatusSignal, which the server fires (server-runtime.mjs friendNotify).
  "FriendService",
  // A place's own materials (MaterialVariants) and which built-in materials
  // they replace: without it GOATED(ECH)'s beach sand and rocks had none.
  "MaterialService"
];

// What a Roblox server's CoreScripts (ServerStarterScript and
// ServerCoreScripts/* in the client's InExperience package) create in
// RobloxReplicatedStorage. The client's UI waits for these: without them
// its menu, top bar and player list parts that use them never finish
// loading. gameserver/core-server.luau answers the RemoteFunctions.
export const ROBLOX_REMOTES = {
  RemoteFunction: ["GetServerVersion", "GetServerChannel", "GetServerType"],
  RemoteEvent: ["SetPlayerBlockList", "UpdatePlayerBlockList", "SendPlayerBlockList", "NewPlayerGroupDetails",
    "NewPlayerCanManageDetails", "CanChatWith", "SendPlayerProfileSettings", "ReferredPlayerJoin",
    "ShowFriendJoinedPlayerToast", "SetDialogInUse", "ModerateChat", "ServerSideBulkPurchaseEvent",
    "RequestDeviceCameraOrientationCapability", "RequestDeviceCameraCFrame"],
  UnreliableRemoteEvent: ["ReplicateDeviceCameraCFrame"]
};

// Never read, never replicated. Their contents stay on the host.
export const SERVER_ONLY_SERVICES = new Set(["ServerScriptService", "ServerStorage"]);

export function newInstance(className, properties = {}, parent = null) {
  const instance = {
    ClassName: className,
    Properties: Object.fromEntries(Object.entries({ Name: className, ...properties })
      .map(([key, value]) => [key, { value }])),
    Children: [],
    Parent: parent
  };
  if (parent) parent.Children.push(instance);
  return instance;
}

export const nameOf = (instance) => instance.Properties?.Name?.value ?? instance.Name ?? instance.ClassName;

// Studio defaults for a place that never touched StarterPlayer.
const STARTER_PLAYER_DEFAULTS = {
  CameraMaxZoomDistance: 400,
  CameraMinZoomDistance: 0.5,
  CharacterWalkSpeed: 16,
  CharacterJumpPower: 50,
  CharacterJumpHeight: 7.2,
  CharacterUseJumpPower: true,
  CharacterMaxSlopeAngle: 89,
  AutoJumpEnabled: true,
  LoadCharacterAppearance: false,
  CreateDefaultPlayerModule: true,
  EnableMouseLockOption: true,
  HealthDisplayDistance: 100,
  NameDisplayDistance: 100
};

function directChildren(instance) {
  // rbx-reader can include deeper descendants in Children.
  return instance.Children.filter((child) => child.Parent === instance);
}

function flatten(root) {
  const out = [{ instance: root, parent: null }];
  const seen = new Set([root]);
  for (let index = 0; index < out.length; index++) {
    for (const child of directChildren(out[index].instance)) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push({ instance: child, parent: index });
    }
  }
  return out;
}

// Roblox's defaults for the chat bubbles: replicated values the server leaves
// out reach the client as zeros (text size 0 drew empty-looking bubbles).
const BUILDER_SANS = "rbxasset://fonts/families/BuilderSans.json";
const CHAT_CONFIG_DEFAULTS = {
  BubbleChatConfiguration: {
    AdorneeName: "HumanoidRootPart", BackgroundColor3: [250 / 255, 250 / 255, 250 / 255], BackgroundTransparency: 0.1,
    BubbleDuration: 15, BubblesSpacing: 6, FontFace: { family: BUILDER_SANS, weight: 500 }, LocalPlayerStudsOffset: [0, 0, 0],
    MaxBubbles: 3, MaxDistance: 100, MinimizeDistance: 40, TailVisible: true,
    TextColor3: [57 / 255, 59 / 255, 61 / 255], TextSize: 16, VerticalStudsOffset: 0
  }
};

export function ensureDefaults(byClass) {
  for (const className of CLIENT_SERVICES) {
    if (!byClass.has(className)) byClass.set(className, newInstance(className));
  }
  // Every Roblox Workspace has a Terrain (old places, Crossroads, were saved
  // without one); scripts and the terrain API expect workspace.Terrain.
  const workspace = byClass.get("Workspace");
  if (workspace && !directChildren(workspace).some((child) => child.ClassName === "Terrain")) {
    // The properties Studio saves for a new place's Terrain.
    newInstance("Terrain", { Anchored: true, Locked: true, CanCollide: true, CastShadow: true, Decoration: true,
      CFrame: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], size: [2044, 252, 2044], Color3uint8: [163 / 255, 162 / 255, 165 / 255],
      BottomSurface: 4, TopSurface: 3, GrassLength: 0.7, WaterColor: [12 / 255, 84 / 255, 92 / 255],
      WaterReflectance: 1, WaterTransparency: 0.3, WaterWaveSize: 0.15, WaterWaveSpeed: 10 }, workspace);
  }
  const robloxStorage = byClass.get("RobloxReplicatedStorage");
  for (const [className, names] of Object.entries(ROBLOX_REMOTES)) {
    for (const name of names) {
      if (!directChildren(robloxStorage).some((child) => (child.Properties?.Name?.value ?? child.Name) === name)) newInstance(className, { Name: name }, robloxStorage);
    }
  }
  const starterPlayer = byClass.get("StarterPlayer");
  for (const [key, value] of Object.entries(STARTER_PLAYER_DEFAULTS)) {
    starterPlayer.Properties[key] ??= { value };
  }
  for (const className of ["StarterPlayerScripts", "StarterCharacterScripts"]) {
    if (!directChildren(starterPlayer).some((child) => child.ClassName === className)) {
      newInstance(className, {}, starterPlayer);
    }
  }
  // Chat (3.6): every place uses TextChatService (ChatVersion 1); legacy
  // chat needs Roblox's Lua chat system on the server. Like Roblox's server,
  // create the default channels: TextChannels.RBXGeneral and RBXSystem
  // (players get a TextSource in each when they join, server-runtime.mjs).
  if (process.env.CHAT !== "0") { // CHAT=0 turns chat off
    const chat = byClass.get("TextChatService");
    chat.Properties.ChatVersion = { value: 1 };
    chat.Properties.CreateDefaultTextChannels ??= { value: true };
    let channels = directChildren(chat).find((child) => (child.Properties?.Name?.value ?? child.Name) === "TextChannels");
    if (!channels) channels = newInstance("Folder", { Name: "TextChannels" }, chat);
    for (const name of ["RBXGeneral", "RBXSystem"]) {
      if (!directChildren(channels).some((child) => (child.Properties?.Name?.value ?? child.Name) === name)) {
        newInstance("TextChannel", { Name: name }, channels);
      }
    }
    // The chat UI's configuration objects a Roblox server creates under
    // TextChatService; the client shows the chat window, input bar and
    // bubbles only when they exist and are enabled.
    for (const className of ["ChatWindowConfiguration", "ChatInputBarConfiguration", "BubbleChatConfiguration", "ChannelTabsConfiguration"]) {
      if (!directChildren(chat).some((child) => child.ClassName === className)) {
        // Roblox's own bubbles; BUBBLES=custom draws them with
        // tools/client-scripts/bubbles instead (for clients without 3D UI).
        const enabled = className === "BubbleChatConfiguration" ? process.env.BUBBLES !== "custom" : className !== "ChannelTabsConfiguration";
        newInstance(className, { Enabled: enabled, ...(CHAT_CONFIG_DEFAULTS[className] ?? {}) }, chat);
      }
    }
  }
  return byClass;
}

// LinkedSource (task 2.1): legacy scripts with an empty Source that point at
// an asset id. The host fills Source from vendor/linked/<id>.lua (see
// vendor/linked/README.md) and never sends LinkedSource; the client and the
// server runtime both just see a normal script.
const LINKED_DIR = new URL("../vendor/linked/", import.meta.url);
export function resolveLinkedSources(instances, report = []) {
  for (const instance of instances) {
    const link = instance.Properties?.LinkedSource?.value ?? instance.LinkedSource;
    if (!link || !/Script$/.test(instance.ClassName)) continue;
    const current = instance.Properties?.Source?.value ?? instance.Source;
    if (typeof current === "string" && current.trim()) continue;
    const id = /(\d+)\s*$/.exec(String(link).split("?").pop())?.[1] ?? /\d+/.exec(String(link))?.[0];
    const file = id && new URL(`${id}.lua`, LINKED_DIR);
    if (!file || !existsSync(file)) { report.push({ id, name: instance.Name, resolved: false }); continue; }
    const code = readFileSync(file, "utf8");
    instance.Source = code;
    instance.Properties ??= {};
    instance.Properties.Source = { type: "string", value: code };
    delete instance.Properties.LinkedSource;
    delete instance.LinkedSource;
    report.push({ id, name: instance.Name, resolved: true });
    // Classic gear's client half reported the mouse as Humanoid.TargetPoint,
    // which the engine replicated; today's client keeps it local. Linked
    // tools get a TargetPointRelay RemoteEvent the client half fires, and
    // the host applies it to Humanoid.TargetPoint (remotes.mjs).
    const tool = instance.Parent;
    if (instance.ClassName === "LocalScript" && tool?.ClassName === "Tool" && !tool.Children?.some((c) => c.Name === "TargetPointRelay")) {
      const relay = newInstance("RemoteEvent", { Name: "TargetPointRelay" }, tool);
      tool.Children ??= [];
      if (!tool.Children.includes(relay)) tool.Children.push(relay);
    }
  }
  return report;
}

export async function loadPlaceSource(path) {
  // ServerStorage stays packed (packed-storage.mjs; PACK_STORAGE=0 parses it whole).
  // The file is read a chunk at a time (place-reader.mjs); PLACE_READER=parse
  // reads it whole with rbx-reader instead (rbx-binary.mjs), as before.
  const pack = process.env.PACK_STORAGE !== "0";
  let read = null;
  if (process.env.PLACE_READER !== "parse") {
    try { read = readPlace(path, { pack }); } catch (error) { console.log(`[place] ${basename(path)}: ${error.message}; reading it whole instead`); }
  }
  const { result, packed = null } = read ?? parse(await readFile(path), { pack });
  const linked = resolveLinkedSources(result);
  const byClass = new Map();
  const ignored = [];
  for (const instance of result.filter((entry) => !entry.Parent)) {
    if (CLIENT_SERVICES.includes(instance.ClassName) && !byClass.has(instance.ClassName)) {
      byClass.set(instance.ClassName, instance);
    } else {
      ignored.push(instance.ClassName);
    }
  }
  if (!byClass.has("Workspace")) throw new Error("The place has no Workspace.");
  const physics = prepareWorkspacePhysics(byClass.get("Workspace"));
  const present = [...byClass.keys()];
  ensureDefaults(byClass);

  const services = CLIENT_SERVICES.map((className) => ({ className, instances: flatten(byClass.get(className)) }));
  // Kept for the preview and older callers: Workspace and its descendants.
  const instances = services[0].instances;
  const descendants = services.reduce((sum, service) => sum + service.instances.length - 1, 0);
  return {
    instances,
    services,
    // Every top-level instance, server-only containers included: the server
    // runtime needs them; the replicator only ever reads `services`.
    roots: result.filter((entry) => !entry.Parent),
    // ServerStorage's objects, packed (the server DataModel unpacks them as used).
    packed,
    // Unanchored place parts given to a client to simulate (3.4: one owner,
    // the others get the owner's physics through the server).
    looseParts: physics.looseParts ?? [],
    summary: {
      file: basename(path),
      workspaceDescendants: instances.length - 1,
      clientDescendants: descendants,
      servicesFromFile: present,
      servicesSynthesized: CLIENT_SERVICES.filter((name) => !present.includes(name)),
      notReplicated: ignored.filter((name) => SERVER_ONLY_SERVICES.has(name)),
      classes: new Set(services.flatMap((service) => service.instances.map((entry) => entry.instance.ClassName))).size,
      physics,
      packed: packed ? { objects: packed.objects, blobs: packed.blobs.length, megabytes: +(packed.stats().data / 1048576).toFixed(1) } : null,
      linkedSources: { resolved: linked.filter((l) => l.resolved).length, missing: linked.filter((l) => !l.resolved).map((l) => l.id) }
    }
  };
}
