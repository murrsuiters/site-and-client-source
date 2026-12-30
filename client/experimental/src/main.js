// The light client: joins a game on the same servers as Roblox's own client
// (/play/<id>), draws it with far less memory, and runs the game's own
// scripts and menus (client/experimental/README.md has the plan).
import { isHandles } from "./handles.js";
import { Tags } from "./tags.js";
import tagsCode from "../luau/tags.luauc";
import * as THREE from "three";
import { readSchema, readPacket, readMovement, movementItem, recorded } from "./wire.js";
import { Connection, requestJoin } from "./net.js";
import { World, child, descendants, isPart, under } from "./world.js";
import { Sounds } from "./sound.js";
import { Parts, partsTouched, fitted, matrixOf } from "./scene.js";
import { Terrain } from "./terrain.js";
import { Colliders } from "./collide.js";
import { Rig, Walker, rootOf, LIMBS } from "./character.js";
import { Controls, touch } from "./controls.js";
import { Pace, low, lowChosen, phone, levelSharp, setLow } from "./quality.js";
import { Api } from "./api.js";
import { Links, JOINT } from "./links.js";
import { Loose, BOND, solidPart } from "./loose.js";
import { Ropes } from "./ropes.js";
import { Scripts } from "./script.js";
import { Gui } from "./gui.js";
import { Viewports } from "./viewport.js";
import { Stage, cframeOf } from "./stage.js";
import { lerp } from "./maths.js";
import { Core } from "./core.js";
import { Input } from "./input.js";
import { mesh, union, urlOf, texture, skyTexture, dropSky, setTextureLimit, stats, onLate } from "./assets.js";
import { Lamps, Sky, start as startLook, grade, ownMaterials, redress, refit } from "./look.js";
import { U, Shadows, LampShadows, Finish, daylight, bodies, fitLamps } from "./light.js";
import { Room } from "./room.js";
import { Effects } from "./effects.js";
import { Outlines } from "./outline.js";

const $ = (id) => document.getElementById(id);
const placeId = Number(/^\/lite\/(\d+)/.exec(location.pathname)?.[1] ?? new URLSearchParams(location.search).get("placeId") ?? 0);
const ui = { stick: $("stick"), jump: $("jump") };
const say = (text) => { $("status").textContent = text; };
document.body.classList.toggle("touch", touch);
if (phone) setTextureLimit(256);

const renderer = new THREE.WebGLRenderer({ canvas: $("view"), antialias: false, depth: false, powerPreference: "high-performance" });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 1, 0.2, 12000);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // the last pass (light.js, Finish) writes the screen's own colours
scene.matrixWorldAutoUpdate = true; scene.matrixAutoUpdate = false; // (it stands still: worked out anew every frame, everything in it would be too)
const finish = new Finish(renderer);
const SHARPEST = Math.min(devicePixelRatio || 1, 2), SOFTEST = Math.min(SHARPEST, 1);
// How sharp the picture is, by how fast it is: Low Graphics down to half, everyone else down to 0.6, and a big or dense screen no sharper than about 2560 x 1440 to start with.
// Graphics Quality chosen by hand (the menu's Settings): that sharpness, kept (quality.js, levelSharp).
let level = (() => { try { return Number(JSON.parse(localStorage.getItem("lite-options") ?? "{}").graphics) || 0; } catch { return 0; } })();
const newPace = () => window.__liteReplay || level ? null : low ? new Pace() : new Pace({ steps: [1, 0.85, 0.75], pixels: 3.7e6, most: SHARPEST, rest: 8 });
let pace = newPace();
let sharp = SHARPEST;
function size() { if (pace) sharp = pace.sharp(); else if (level) sharp = levelSharp(level); renderer.setPixelRatio(sharp); renderer.setSize(innerWidth, innerHeight, false); finish.size(renderer.domElement.width, renderer.domElement.height); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener("resize", size);
size();
$("view").addEventListener("webglcontextlost", (e) => { e.preventDefault(); stop("The browser took back the graphics memory."); });

const world = new World(), links = new Links(world), parts = new Parts(world), terrain = new Terrain(scene), colliders = new Colliders();
terrain.sea.finish = finish;
const outlines = new Outlines(world, parts);
const lamps = new Lamps((part) => parts.frame(part)), effects = new Effects(world, scene, (part) => parts.frame(part));
startLook(renderer);
const controls = new Controls($("view"), ui), walker = new Walker(colliders);
scene.add(parts.root);
let view = low ? 500 : phone ? 900 : 2500; // studs: how far to draw

// ---- collisions --------------------------------------------------------------------
const rigs = new Map(); // root part -> Rig
const rigOf = new Map(); // part -> its Rig
parts.rigOf = (part) => rigOf.get(part) ?? null;
const arriving = new Set(); // parts whose shape is still on its way
parts.onPart = (part, there) => {
  if (part.drawn) return; // (only drawn: ropes.js)
  colliders.remove(part);
  part.solid = null;
  const rig = rigOf.get(part);
  if (!part.p.Anchored) loose.see(part, there && Boolean(part.p.CFrame)); else if (loose.of.has(part)) loose.see(part, false);
  if (!there || !part.p.CFrame || (rig && !rig.loose)) return;
  const solid = solidPart(part);
  if (!solid && part.p.CanQuery === false) return; // (what isn't solid is there for the scripts' rays and the mouse)
  if (!solid && (part.p.Transparency ?? 0) >= 1) { colliders.part(part, null, undefined, false); return; }
  const url = part.className === "MeshPart" ? urlOf(part.p.MeshContent) : null;
  const entry = url ? mesh(url) : part.p.MeshData?.length > 60 ? union(part.p.MeshData) : null;
  if (!entry || entry.failed) { colliders.part(part, null, undefined, solid); return; }
  const set = () => {
    if (part.solid !== entry) return; // changed since
    if (!entry.g) { colliders.part(part, null, undefined, solid); return; }
    const first = part.p.InitialSize ?? part.p.size;
    colliders.part(part, entry, url ? fitted(entry.g, part.p.size) : new THREE.Matrix4().makeScale(...part.p.size.map((v, i) => v / Math.max(1e-4, first[i]))), solid);
  };
  part.solid = entry;
  if (entry.g) set(); else { arriving.add(part); entry.wait.then(() => { if (part.solid === entry || !part.solid) arriving.delete(part); set(); }); }
};
walker.water = (at) => terrain.waterTop(at);
terrain.onGround = (key, m) => { if (m) colliders.set(key, "mesh", m.matrixWorld, { geometry: m.userData.fine }); else colliders.remove(key); };

// ---- characters --------------------------------------------------------------------
let me = null; // { userId, player, rig, humanoid }
const relink = new Set();
const newcomers = new Set(); // Humanoids whose character isn't complete yet
/** A character that is no player's (a bot): its limbs hang on its root as anybody's do. Whether that is settled. */
function body(h) {
  if (h.gone || !under(h, world.workspace)) return true;
  const root = rootOf(h.parent);
  if (!root?.p.CFrame || !links.of.has(root.id)) return false; // (the root and its first joint may still be on their way)
  if (!rigOf.has(root)) addRig(root);
  const rig = rigs.get(root);
  if (rig && !rig.player) rig.body = h;
  return true;
}
function addRig(root, mine = false, piece = null) {
  const rig = new Rig(root, links, mine);
  rig.loose = piece; // (a loose thing the physics moves, loose.js)
  rigs.set(root, rig);
  claim(rig);
  return rig;
}
/** The parts that hang on this rig move with it: drawn apart from the map, and nothing to bump into. */
function claim(rig) {
  for (const [part, r] of rigOf) if (r === rig && !rig.frames.has(part)) { rigOf.delete(part); parts.refresh(part); }
  rig.pose();
  for (const part of rig.frames.keys()) if (rigOf.get(part) !== rig) { rigOf.set(part, rig); parts.refresh(part); }
  for (const part of rig.frames.keys()) parts.move(part);
}
function dropRig(rig) {
  rigs.delete(rig.root);
  for (const [part, r] of rigOf) if (r === rig) { rigOf.delete(part); if (!part.gone) todo.add(part); }
}
function players() {
  const list = world.services.get("Players")?.children;
  if (!list) return;
  for (const player of list) {
    if (player.className !== "Player") continue;
    const root = rootOf(world.byId.get(player.p.Character));
    if (player.rig && (player.rig.root !== root || root.gone)) { dropRig(player.rig); player.rig = null; if (me?.player === player) me.rig = null; }
    if (!root || root.gone || player.rig || !root.p.CFrame || !under(root, world.workspace)) continue;
    const mine = player.p.UserId === me?.userId;
    if (rigs.has(root)) dropRig(rigs.get(root));
    player.rig = addRig(root, mine); player.rig.player = player;
    if (mine) spawned(player);
  }
}
function spawned(player) {
  const rig = player.rig, c = rig.root.p.CFrame;
  me.player = player; me.rig = rig; me.humanoid = child(rig.model, "Humanoid"); me.dying = 0;
  walker.teleport(c); walker.v.set(0, 0, 0);
  controls.yaw = walker.yaw; controls.pitch = 0.3; controls.pushed = null;
  stage.state = -1;
  humanoid();
  followPlayer();
  if (scripts.begun) for (const i of descendants(rig.model)) scripts.entered(i); // (its scripts may have come before the player's Character was set)
}
/** What StarterPlayer and the player say about the camera. */
function followPlayer() {
  const p = me?.player?.p;
  if (!p) return;
  const least = p.CameraMode === 1 ? 0.5 : p.CameraMinZoomDistance ?? 0.5;
  controls.range = [least, p.CameraMode === 1 ? 0.5 : Math.max(least, p.CameraMaxZoomDistance ?? 128)];
  controls.limit();
  controls.mayLock = stage.options.shiftLock && p.DevEnableMouseLock !== false;
  controls.holdMouse();
}
function humanoid() {
  const h = me?.humanoid?.p, root = me?.rig?.root.p;
  if (!h || !root) return;
  const s = walker.stats;
  s.gravity = world.workspace?.p.Gravity || 196.2;
  s.speed = h.WalkSpeed ?? 16;
  s.jump = h.UseJumpPower === false ? Math.sqrt(2 * s.gravity * (h.JumpHeight ?? 7.2)) : h.JumpPower ?? 50;
  walker.tall = root.size[1]; walker.stand = legs(h, root);
}
/** How high a character's root is over the ground it stands on: half of itself, and an R6 one's legs, as big as it is itself (Model:ScaleTo). */
function legs(h, root) { const tall = root.size?.[1] ?? 2; return tall / 2 + (h.HipHeight ?? 0) + ((h.RigType ?? 0) === 0 ? tall : 0); }

// ---- light, sky, fog ----------------------------------------------------------------
let skyKey = null;
const room = new Room(parts, terrain);
const heavens = new Sky(scene, renderer), shadows = new Shadows(renderer, scene, parts), dark = new LampShadows(renderer, scene, parts), way = new THREE.Vector3(0, 1, 0), sunAt = new THREE.Vector3(0, 1, 0);
const faces = new Map(); // url -> texture of the sun or moon
const squared = (v, c, k = 1) => v.set(c[0] * c[0] * k, c[1] * c[1] * k, c[2] * c[2] * k);
let around = null; // the sky's light by direction
/** The place's Lighting as the numbers Roblox's engine makes of it (light.js says where they come from). */
function lighting() {
  const service = world.services.get("Lighting"), p = service?.p ?? {}, u = heavens.uniforms, seen = heavens.seen;
  const [hours, minutes, seconds] = String(p.TimeOfDay ?? "14:00:00").split(":").map(Number), hour = hours + minutes / 60 + (seconds || 0) / 3600;
  const { sun, moon, from } = bodies(hour, p.GeographicLatitude ?? 41.733), day = daylight(hour), brightness = p.Brightness ?? 2;
  sunAt.copy(sun); way.copy(from); seen.moon.value.copy(moon);
  U.sunWay.value.copy(way);
  // A coloured ColorShift takes some of the light away and gives a little back in its colour (a grey one does nothing).
  const shift = (c) => { const s = (c ?? [0, 0, 0]).map((v) => v * v), least = Math.min(...s); return s.map((v) => v - least); }, above = shift(p.ColorShift_Top), below = shift(p.ColorShift_Bottom), scale = p.EnvironmentDiffuseScale ?? 0;
  U.sunLight.value.fromArray(above.map((v) => Math.max(0, 1 - 0.816 * Math.max(...above) + 0.3536 * v))).multiplyScalar(brightness * day.sun);
  U.backLight.value.fromArray(below.map((v) => 0.4 * (1 - scale) + 0.1414 * v)).multiplyScalar(brightness * day.sun);
  U.exposure.value = 2 ** (p.ExposureCompensation ?? 0);
  U.envSpec.value = p.EnvironmentSpecularScale ?? 0;
  const inside = p.Ambient ?? [0.27451, 0.27451, 0.27451], outside = p.OutdoorAmbient ?? [0.5, 0.5, 0.5];
  squared(U.flatIn.value, inside);
  squared(U.flatSky.value, outside.map((v, i) => Math.max(v, inside[i]))).sub(U.flatIn.value);
  // The server tells every connection with ?lite=1 (net.js) to do without shadows, for the phones that run Roblox's engine (server/native/replication world.rs, phone_lighting: Technology
  // Voxel and GlobalShadows off, both). That isn't the place's wish, and Settings has its own switch here.
  const shaded = p.GlobalShadows !== false || p.Technology === 1;
  shadows.on = !low && shaded && brightness > 0 && !shadows.off; shadows.softness = p.ShadowSoftness ?? 0.2;
  lamps.shaded = !low && shaded && !shadows.off && stage.options.lampShadows && !frames.plainLamps;
  grade(service, finish, stage.options.glow && !phone, stage.cameraInstance());
  // Sun rays as bright as the sun's light at this hour: at sunset (the sun on the horizon, the light already the moon's) a fifth of noon's, not all of it.
  finish.u.rayColour.value.multiplyScalar(Math.min(1, day.sun / 0.5064));

  const air = [...(service?.children ?? [])].filter((i) => i.className === "Atmosphere").at(-1)?.p;
  if (air) {
    const haze = air.Haze ?? 0, glare = air.Glare ?? 0;
    U.fogBy.value.set(0, air.Offset ?? 0, -0.144269 * (air.Density ?? 0.395) ** 4, 0);
    u.hazeBy.value.set(haze || glare ? -(0.02 + 0.98 * Math.max(0, Math.min(1, (haze - 2) / 3))) / Math.LN2 : 0, haze ? 0.6 + 0.5 * haze : 0);
    squared(u.hazeColour.value, air.Color ?? [0.78, 0.78, 0.78]);
    u.glare.value.set(...(air.Decay ?? [0.36, 0.36, 0.36]).map((v) => { v = Math.max(0.02, v); return Math.max(0, 15.2 * v - 15.8 * Math.log(v) - 14.8); }), glare);
  } else {
    const end = p.FogEnd ?? 1e5, start = p.FogStart ?? 0, long = Math.max(1, end - start);
    U.fogBy.value.set(end / long, 0, -1 / long, 1); squared(U.fogLight.value, p.FogColor ?? [0.75, 0.75, 0.75]);
    u.hazeBy.value.set(0, 0); u.glare.value.w = 0;
  }
  u.tintTop.value.fromArray(day.top); u.tintLow.value.fromArray(day.low);
  squared(U.gradTop.value, day.top); squared(U.gradLow.value, day.low);
  seen.sun.value.copy(sunAt);
  const s = child(service, "Sky")?.p, shown = s?.CelestialBodiesShown !== false;
  heavens.stars.show(shown && Math.max(...day.top) < 0.9 ? Math.min(5000, Math.max(0, Math.round(s?.StarCount ?? 3000))) : 0);
  seen.sunSize.value = shown ? Math.tan((s?.SunAngularSize ?? 21) * Math.PI / 360) : 1e-4;
  seen.moonSize.value = shown ? Math.tan((s?.MoonAngularSize ?? 11) * Math.PI / 360) : 1e-4;
  seen.moonSeen.value = 1;
  for (const [name, spot, n] of [["SunTextureContent", seen.sunPic, 0], ["MoonTextureContent", seen.moonPic, 1]]) {
    const url = urlOf(s?.[name]);
    if (!url || faces.has(url)) { if (url && faces.get(url)?.t) { spot.value = faces.get(url).t; seen.pics.value.setComponent(n, 1); } continue; }
    const e = texture(url, 50); faces.set(url, e); e.wait.then(() => { relight = true; });
  }
  // (a side without a picture, or a place without a Sky: Roblox's own sky)
  const urls = [["Right", "rt"], ["Left", "lf"], ["Up", "up"], ["Down", "dn"], ["Back", "bk"], ["Front", "ft"]].map(([n, own]) => { const url = urlOf(s?.[`Skybox${n}Content`]); return url && !/\.(tex|dds)$/.test(url) ? url : `/lite/sky/${own}.webp`; });
  // The sky's own light only changes with its pictures and its air.
  const key = JSON.stringify([urls, u.boxed.value, u.hazeBy.value, u.hazeColour.value, u.glare.value, u.glare.value.w ? [U.sunLight.value, way] : 0]);
  if (key !== skyKey) {
    const pictures = JSON.stringify(urls);
    if (pictures !== skyPictures) { skyPictures = pictures; skyTexture(urls).then((t) => { if (!t) { if (skyMissed++ < 6) setTimeout(() => { if (pictures === skyPictures) { skyPictures = skyKey = null; relight = true; } }, 3000 * skyMissed); return; } skyMissed = 0; if (pictures !== skyPictures) { dropSky(t); return; } if (u.boxed.value) dropSky(u.box.value); u.box.value = t; u.boxed.value = 1; skyKey = null; relight = true; }); }
    skyKey = key;
    // Its brightness by direction is the bare sky's; the haze then takes its own colour from that.
    const { x, y } = u.hazeBy.value, w = u.glare.value.w;
    u.hazeBy.value.set(0, 0); u.glare.value.w = 0;
    around = heavens.around.update();
    u.hazeCube.value.forEach((v, i) => v.copy(around[i]));
    u.hazeBy.value.set(x, y); u.glare.value.w = w;
    if (x || w) heavens.around.update();
  }
  // Up it has the top's tint, down the bottom's, sideways half of each; the light indoors is always the same, and out in the open the sky's takes its place.
  const top = U.gradTop.value, bottom = U.gradLow.value;
  around.forEach((v, i) => { U.cubeSky.value[i].copy(v).multiply(i === 2 ? top : i === 3 ? bottom : new THREE.Vector3().addVectors(top, bottom).multiplyScalar(0.5)).sub(V.fromArray(INDOORS[i])).multiplyScalar(scale); U.cubeIn.value[i].fromArray(INDOORS[i]).multiplyScalar(scale); });
  U.viewEnd.value = view;
}
const V = new THREE.Vector3();
let skyPictures = null, skyMissed = 0;
const INDOORS = [[0.04261, 0.03858, 0.03665], [0.03794, 0.03505, 0.03237], [0.05366, 0.05177, 0.04765], [0.0285, 0.02468, 0.02233], [0.04243, 0.03795, 0.03609], [0.05573, 0.05341, 0.049]]; // +x -x +y -y +z -z

// ---- changes from the server ----------------------------------------------------------
const todo = new Set(); // parts to look at again
const LIGHT = new Set(["Lighting", "Sky", "Atmosphere", "ColorCorrectionEffect", "BloomEffect", "SunRaysEffect", "BlurEffect", "DepthOfFieldEffect"]);
let remade = false; // the place's own materials changed
let relight = true;
onLate((e) => { for (const part of parts.wanting(e)) todo.add(part); });
function changes(ms) {
  const end = performance.now() + ms;
  if (world.removed.length) {
    for (const i of world.removed) {
      if (isPart(i)) { loose.gone(i); parts.clear(i); colliders.remove(i); i.solid = null; todo.delete(i); rigOf.delete(i); const r = rigs.get(i); if (r) dropRig(r); }
      else if (i.className === "Sound") stage.sounds.removed(i);
      else { partsTouched(i, todo); if (JOINT.test(i.className)) jointChanged(i); else if (BOND.test(i.className)) loose.unbond(i); if (LIGHT.has(i.className)) relight = true; }
    }
    world.removed.length = 0;
  }
  if (world.changed.size) {
    if (world.changed.size > 60) burst = performance.now();
    for (const i of world.changed) {
      partsTouched(i, todo);
      if (JOINT.test(i.className)) jointChanged(i);
      else if (BOND.test(i.className)) loose.bond(i);
      else if (i.className === "Vector3Value" && /^__Server(Rot)?Velocity$/.test(i.p.Name) && isPart(i.parent ?? i)) loose.fling(i.parent, i.p.Name.slice(8), i.p.Value ?? [0, 0, 0]); // (how our server tells the speed it gives a part: game-host.mjs)
      else if (LIGHT.has(i.className)) relight = true;
      else if (i.children && !isPart(i)) { // moved with everything in it
        const stack = [...i.children];
        while (stack.length) { const c = stack.pop(); if (isPart(c)) todo.add(c); else if (Outlines.is(c)) outlines.all.add(c); else if (Lamps.is(c) && under(c, world.workspace)) lamps.all.add(c); else if (Effects.is(c)) { if (under(c, world.workspace)) effects.add(c); } else if (c.className === "Humanoid") newcomers.add(c); else if (BOND.test(c.className)) loose.bond(c); if (c.children) stack.push(...c.children); }
      }
      if (i.className === "Sound") stage.sounds.changed(i);
      else if (isHandles(i)) stage.grips.all.add(i);
      else if (i.className === "Humanoid") newcomers.add(i);
      const waited = links.missing.get(i.id);
      if (waited) { links.missing.delete(i.id); for (const j of waited) if (!j.gone) jointChanged(j); } // (joints that came before what they join)
      if (i.className === "Terrain") terrain.settings(i.p);
      else if (Outlines.is(i)) outlines.all.add(i);
      else if (Lamps.is(i) && under(i, world.workspace)) lamps.all.add(i);
      else if (Effects.is(i) && under(i, world.workspace)) effects.add(i);
      else if (i.className === "MaterialVariant" || i.className === "MaterialService") remade = true;
    }
    world.changed.clear();
  }
  for (const [i, name, value] of world.props) {
    if (i.gone) continue;
    if (name === "CFrame" && (i.className === "Attachment" || i.className === "Bone")) loose.shift(i.id);
    if (name === "ReplicateCurrentAngle6D") { const rig = rigOf.get(world.byId.get(i.p.Part0)); if (rig && !rig.mine) { rig.angles[i.p.Name] = value[2]; rig.stale = rig.told = true; } }
    else if (name === "CFrame" && isPart(i)) moved(i, value);
    else if (i.className === "Bone") { let e = i.parent; while (e?.className === "Bone") e = e.parent; const rig = rigOf.get(e); if (rig?.onBones) rig.stale = true; } // (a mesh it bends looks at it itself, skin.js)
    else if (i.className === "Sound") stage.sounds.changed(i, name);
    else if (isHandles(i)) stage.grips.all.add(i);
    else if (JOINT.test(i.className)) { if (!((name === "C0" || name === "C1") && reposed(i))) jointChanged(i); }
    else if (BOND.test(i.className)) loose.bond(i);
    else if (name === "NetworkOwnerV3" && isPart(i)) loose.owns(i, value);
    else if ((name === "Velocity" || name === "RotVelocity") && isPart(i)) { if (loose.fling(i, name, value)) delete i.p[name]; }
    else if (name === "Anchored" && links.of.has(i.id)) { for (const j of links.of.get(i.id)) jointChanged(j); todo.add(i); } // (let go of, it hangs on what it is joined to)
    else if (LIGHT.has(i.className)) relight = true;
    else if (Effects.is(i)) { if (under(i, world.workspace)) effects.changed(i); }
    else if (i === me?.humanoid || name === "Gravity") humanoid();
    else if (i === me?.player && /^(Camera|DevEnable)/.test(name)) followPlayer();
    else if (name === "MaterialColors" || i.className === "Terrain") terrain.settings(i.p);
    else partsTouched(i, todo);
  }
  world.props.length = 0;
  if (world.terrainChunks.length) { terrain.add(world.terrainChunks); world.terrainChunks = []; }
  for (const rig of relink) if (!rig.root.gone) { rig.link(); claim(rig); }
  relink.clear();
  if (newcomers.size) { for (const h of newcomers) if (body(h)) newcomers.delete(h); }
  if (relight && world.loaded) { relight = false; lighting(); }
  heavens.stars.clock.value = performance.now() / 1000 % 1e4;
  if (remade && world.loaded) { remade = false; if (ownMaterials([...world.byId.values()].find((i) => i.className === "MaterialService"))) for (const part of parts.drawn.keys()) if (part.p.MaterialVariantSerialized) todo.add(part); }
  for (const part of todo) { todo.delete(part); parts.refresh(part); if (performance.now() > end) break; }
}
/** A joint only holds its parts another way (animations written in Luau do this every frame): what hangs on what stays. Whether that was all. */
function reposed(j) {
  const ends = links.ends.get(j);
  if (!ends) return false;
  const rig = rigOf.get(world.byId.get(ends[1])) ?? rigOf.get(world.byId.get(ends[0]));
  return Boolean(rig) && rig.reposed(j);
}
function jointChanged(j) {
  for (const id of links.update(j)) {
    const part = world.byId.get(id);
    if (!part) continue;
    const rig = rigOf.get(part) ?? rigs.get(part);
    loose.joint(part);
    if (rig?.loose) continue;
    if (rig) relink.add(rig); else if (part.p.CFrame) parts.move(part);
  }
}
function moved(part, c) {
  if (loose.place(part, c)) return;
  const rig = rigOf.get(part);
  if (rig) {
    part.put = performance.now();
    if (rig.root !== part) return;
    if (rig.mine) { walker.teleport(c); walker.v.set(0, 0, 0); me.landing = performance.now(); } // a script moved you
    else rig.heard({ position: c.slice(0, 3), rotation: c.slice(3), velocity: [0, 0, 0] });
    return;
  }
  parts.onPart(part, under(part, world.workspace));
  // Within its square it only moves; into another one it changes its list.
  parts.refresh(part);
}
function datagram(d) {
  let m = null;
  try { m = readMovement(d); } catch { return; }
  const part = m && world.byId.get(m.id);
  if (!part || !isPart(part) || !part.p.CFrame) return;
  if (loose.heard(part, m)) return;
  let rig = rigOf.get(part);
  if (!rig && !part.p.Anchored) { rig = addRig(part); rig.stray = true; } // (loose, but there is no physics here yet)
  if (rig && !rig.mine && rig.root === part) rig.heard(m);
}

// ---- packets, a few milliseconds at a time ---------------------------------------------
const packets = [];
let schema = null, first = 0, ready = false, starting = null, api = null, code = null, prelude = null;
let scripts = null, gui = null, core = null, input = null;
function read(ms) {
  const end = performance.now() + ms;
  while (first < packets.length) {
    const packet = packets[first];
    packets[first++] = null;
    try {
      if (packet[0] === 0x97) { schema = readSchema(packet); api.bind(schema); }
      else readPacket(packet, schema, world);
      if (!starting && world.workspace) starting = scripts.start(schema, code, prelude).then(() => { ready = true; }, (error) => { console.warn(`[scripts] ${error.stack ?? error}`); ready = true; }); // (the prelude looks up the services)
      world.arrived();
    } catch (error) { (window.__liteBad ??= []).push(packet, error.stack); console.warn(`packet 0x${packet[0].toString(16)} (${packet.length} bytes): ${error.message}`); if (!schema) stop(error.message); }
    if (performance.now() > end) return;
  }
  packets.length = first = 0;
}

// ---- the frame ------------------------------------------------------------------------
let beat = 0; // frames so far
let playing = false, stopped = false, last = performance.now(), sent = 0, moveSeq = 0, waitingSince = 0;
const move = new THREE.Vector3(), head = new THREE.Vector3();
const frames = { n: 0, since: performance.now(), fps: 0, worst: 0, slow: 0 };
function frame(now) { if (stopped) return; requestAnimationFrame(frame); step(now); }
// Another tab in front: browsers stop the pictures, but the game goes on (and so do its packets, which would pile up).
setInterval(() => { if (document.hidden && !stopped && connection && performance.now() - last > 200) step(performance.now()); }, 250);
/** One step of a frame: when it fails, the others still go on (a picture that stands still while the game goes on is worse than one without, say, a lamp). */
const failed = new Map();
function safely(what, does) {
  try { does(); } catch (error) {
    const n = (failed.get(what) ?? 0) + 1; failed.set(what, n);
    if (n === 1 || n % 600 === 0) console.error(`drawing: ${what} failed (${n} times): ${error.stack}`);
    renderer.autoClear = true;
  }
}
function step(now) {
  const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
  const gap = now - last; frames.worst = Math.max(frames.worst, gap);
  last = now;
  const began = performance.now(), ms = playing ? (low ? 3 : 5) : 24; beat++;
  mark = began;
  read(ms);
  changes(ms);
  if (world.loaded) players();
  const left = terrain.work(playing ? (low ? 2 : 4) : 12, walker.p);
  if (!playing) { loading(now, left); return; }
  lap("network and map");

  input.frame();
  controls.keyTurn(dt);
  controls.swimming = walker.swimming;
  controls.move(move);
  stage.steer(move);
  stage.want = move;
  const rig = me.rig;
  if (rig) mine(rig, dt, now);
  const later = [];
  for (const r of rigs.values()) if (!r.mine && !r.loose) { if (r.held) later.push(r); else other(r, dt); }
  safely("loose parts", () => loose.step(dt, now));
  for (const r of later) other(r, dt); // (after what they sit on)
  if (rig?.held) mine(rig, 0, now);
  if (rig && !(me.dying && walker.p.y < -480)) head.set(walker.p.x, walker.p.y + 1.5, walker.p.z);
  if (rig && now - sent > 48) send(now);
  lap("characters");
  scripts.before(dt, () => aim(dt));
  lap("scripts");
  stage.animations.step(dt);
  showCamera();
  safely("ropes", () => ropes.step(now));
  safely("sounds", () => stage.sounds.step(performance.now()));
  lap("other");
  safely("gui", () => gui.draw());
  safely("tags", () => stage.tags.draw(now));
  lap("interface");
  if (!document.hidden && !switching) safely("viewports", () => stage.viewports.draw(now));
  safely("stage", () => stage.tick(now));
  if (touch && now > jumpLook) { jumpLook = now + 400; placeJump(); }
  parts.setHidden(!stage.camera.scripted && controls.shown < 1);
  parts.eye.copy(camera.position);
  parts.scale = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
  safely("parts", () => { if (frames.n % 10 === 5) parts.relevel(); parts.settle(); if (frames.n % 12 === 0) parts.cull(camera.position, view, low ? 50 : phone ? 70 : 160); });
  if (frames.n % 6 === 0) safely("terrain", () => terrain.detail(camera.position, low ? 100 : phone ? 150 : 350));
  camera.updateMatrixWorld();
  safely("lamps", () => lamps.update(camera, frames.n % 10 === 0));
  safely("room", () => room.work(camera.position, low ? 1.5 : 3));
  if (!document.hidden && !switching) {
    if (!low) parts.gather(); if (shadows.ground !== terrain.changed) { shadows.ground = terrain.changed; shadows.all(); }
    if (shadows.every > 1) { dark.wait = 1000; dark.most = phone ? 0 : 2; }
    safely("lamp shadows", () => dark.update());
    safely("shadows", () => shadows.update(camera, way));
  }
  safely("effects", () => { terrain.sea.step(dt); effects.step(dt, camera); });
  lap("other"); timer.begin();
  const shows = !window.__liteBlind && !document.hidden && !switching; // (switching graphics: the last picture stays)
  if (shows) safely("picture", () => finish.draw(scene, camera, sunAt.y > -0.1 ? sunAt : null)); // (and the lines around what is highlighted, over it)
  if (shows) safely("outlines", () => outlines.draw(renderer, finish, camera));
  timer.end(); lap("picture");
  scripts.after(dt);
  lap("scripts");
  // (the map is still being built: not the picture's doing. But a slow machine that is never quite done building must not wait for ever: ten seconds of it, and as long without to forget them)
  const building = todo.size > 0 || performance.now() - burst < 800; built = Math.max(0, Math.min(20, built + (building ? dt : -dt)));
  if (pace && ((building && built < 10) || !me?.rig)) pace.calm();
  else if (pace && !document.hidden && !switching && !window.__liteReplay && pace.frame(gap, performance.now() - began)) size();
  readout(now);
}
// (a character the server put somewhere just now is not drawn there yet)
links.frame = (part) => { const rig = rigOf.get(part); return !rig || performance.now() - (part.put ?? -1e9) < 1000 ? part.p.CFrame : cframeOf(rig.frames.get(part) ?? matrixOf(part.p.CFrame)); };
const placeNow = (part) => rigOf.get(part)?.frames.get(part) ?? matrixOf(part.p.CFrame);
/** Moved to a place that is still on its way (the server brings some maps only when somebody goes there): wait for its ground. */
const DOWN = new THREE.Vector3(0, -1, 0);
function groundless(now) {
  if (!me.landing) return false;
  if (now - me.landing > 8000 || (!todo.size && now - me.landing > 3000) || walker.colliders.ray(walker.p, DOWN, 300)) { me.landing = 0; return false; }
  return true;
}
/** Your own character: walks by the keys, or sits on what it is joined to. */
function mine(rig, dt, now) {
  // (it may come after the root, or be made anew)
  if (!me.humanoid || me.humanoid.gone || me.humanoid.parent !== rig.model) { me.humanoid = child(rig.model, "Humanoid"); stage.state = -1; humanoid(); }
  if (rig.root.p.size[1] !== walker.tall) humanoid(); // (made bigger or smaller)
  const seat = rig.carried(placeNow), h = me.humanoid, dead = me.dying || (h?.p.Health_XML ?? 100) <= 0;
  if (seat) {
    walker.p.setFromMatrixPosition(seat); const e = seat.elements; walker.yaw = Math.atan2(e[8], e[10]); walker.v.set(0, 0, 0); walker.ground = walker.climbing = walker.swimming = false; walker.tilt = 0;
    rig.frames.get(rig.root).copy(seat);
    if (controls.jump) { me.leaving = now; stage.leaveSeat(); }
    if (dt) controls.jumpTapped = false;
    stage.setState(dead ? 15 : 13, 0);
  } else {
    const still = rig.root.p.Anchored || stage.forced === 16 || groundless(now), jump = controls.jump && !dead && h?.p.PlatformStand !== true, was = walker.ground;
    if (dead || h?.p.PlatformStand === true) move.set(0, 0, 0);
    walker.mayClimb = !dead && !h?.off?.has(12) && h?.p.PlatformStand !== true;
    walker.maySwim = !dead && !h?.off?.has(4) && h?.p.PlatformStand !== true;
    if (!still) for (let rest = dt; rest > 1e-6; rest -= 1 / 60) walker.step(Math.min(rest, 1 / 60), move, jump); else { walker.v.set(0, 0, 0); walker.climbing = walker.swimming = false; walker.tilt = 0; }
    if (dt) controls.jumpTapped = false;
    if ((controls.firstPerson || controls.locked || controls.scriptLock === 1) && h?.p.AutoRotate !== false && !dead && !walker.climbing) walker.yaw = controls.yaw;
    if (walker.p.y < (world.workspace?.p.FallenPartsDestroyHeight ?? -500) && !me.dying) { me.dying = now; stage.reset(); }
    rig.place(walker.p, walker.yaw, walker.tilt);
    const speed = Math.hypot(walker.v.x, walker.v.z);
    if (dead) { me.dying ||= now; stage.setState(15, 0); }
    else if (h?.p.PlatformStand === true) stage.setState(14, 0);
    else if (walker.climbing) stage.setState(12, walker.v.y);
    else if (walker.swimming) stage.setState(4, walker.v.length());
    else if (walker.ground || still) { if (!was && dt) stage.setState(7, 0); stage.setState(8, move.lengthSq() > 0.01 || speed > 1 ? speed : 0); }
    else if (walker.v.y > 5) stage.setState(3, 0); else stage.setState(5, 0);
  }
  if (dt) rig.motors(dt);
  if (dt && !rig.transforms) rig.walk(dt, Math.hypot(walker.v.x, walker.v.z), walker.ground || walker.swimming, Boolean(seat), walker.climbing ? walker.v.y : null);
  rig.pose();
  for (const part of rig.frames.keys()) parts.move(part);
}
/** A bot nobody moves stands on the ground under it (on Roblox its owner's client lets it fall; the server doesn't). */
function stand(r, dt) {
  const h = r.body, now = performance.now();
  if (r.fixed || h.gone || h.p.PlatformStand === true || now - (r.goal?.at ?? 0) < 500 || (!r.fall && now < (r.look ?? 0))) return;
  r.look = now + 300;
  const root = r.frames.get(r.root), from = E.setFromMatrixPosition(root);
  if (from.distanceToSquared(camera.position) > 300 ** 2) return;
  const hit = colliders.ray(from, DOWN, 60, (o) => o.solid);
  if (!hit) { r.fall = 0; return; }
  const down = hit.distance - legs(h.p, r.root.p);
  if (down < 0.05) { r.fall = 0; return; }
  r.fall = (r.fall || 0) + walker.stats.gravity * dt;
  root.elements[13] -= Math.min(down, r.fall * dt); r.stale = true;
  if (r.now) r.now.p.y = root.elements[13];
  if (r.goal) r.goal.p.y = root.elements[13];
}
const E = new THREE.Vector3();
/** Everybody else's: where the server says, or on what they are joined to. */
function other(r, dt) {
  if (low && dt) { // somebody far away: every second frame, or every fourth
    const e = r.frames.get(r.root)?.elements, far = e ? Math.hypot(e[12] - camera.position.x, e[13] - camera.position.y, e[14] - camera.position.z) : 0, every = far > 120 ? 4 : far > 45 ? 2 : 1;
    r.owed = (r.owed ?? 0) + dt; r.skip = (beat + r.root.id) % every !== 0;
    if (r.skip) return;
    dt = Math.min(0.1, r.owed); r.owed = 0;
  }
  const seat = r.held ? r.carried(placeNow) : null;
  if (r.body && !seat && dt) stand(r, dt);
  let moves = r.motors(dt) || r.stale || r.transforms !== null;
  if (seat) { const root = r.frames.get(r.root); if (!root.equals(seat)) { root.copy(seat); moves = true; } r.speed = 0; if (r.now) { r.now.p.setFromMatrixPosition(seat); r.now.q.setFromRotationMatrix(seat); } }
  else moves = r.follow(dt) || moves;
  if (!moves) return;
  if (!r.told && !r.transforms && r.goal) r.walk(dt, r.speed, true, Boolean(seat));
  r.pose();
  for (const part of r.frames.keys()) parts.move(part);
  r.stale = false;
}

// ---- the jump button --------------------------------------------------------------------
let jumpLook = 0;
/** Where Roblox's touch controls have it; to the left (then up) of there while the game has buttons of its own in that corner. */
function placeJump() {
  const small = Math.min(innerWidth, innerHeight) <= 500, size = small ? 70 : 120, b = $("jump");
  const right = size * 1.5 - 10, low = small ? size + 20 : size * 1.75;
  const taken = (x, y) => { for (const dx of [0, 0.5, 1]) for (const dy of [0, 0.5, 1]) if (gui.at(x + dx * size, y + dy * size).some((i) => /^(Text|Image)Button$/.test(i.className))) return true; return false; };
  let at = [innerWidth - right, innerHeight - low];
  if (gui && taken(...at)) search: for (let up = 0; up < 3; up++) for (let k = 1; k < 12; k++) { const x = innerWidth - right - k * 24, y = innerHeight - low - up * size; if (x > innerWidth * 0.55 && !taken(x, y)) { at = [x, y]; break search; } }
  const place = `${Math.round(at[0])}px`, top = `${Math.round(at[1])}px`;
  if (b.style.left !== place || b.style.top !== top || b.style.width !== `${size}px`) Object.assign(b.style, { left: place, top, width: `${size}px`, height: `${size}px` });
}

// ---- the camera -------------------------------------------------------------------------
const eyes = new THREE.Vector3();
/** Roblox's camera script's turn (Enum.RenderPriority.Camera): puts the camera behind you, unless a script holds it. */
function aim(dt) {
  const c = stage.camera, cam = stage.cameraInstance();
  if (c.way) { const w = c.way; w.at += dt; const k = Math.min(1, w.at / Math.max(0.01, w.time)); c.cf = lerp(w.from, w.to, k); if (k >= 1) c.way = null; return; }
  if ((cam?.p.CameraType ?? 5) === 6) { c.scripted = true; controls.heading = Math.atan2(c.cf[5], c.cf[11]); return; }
  if (c.scripted) { c.scripted = false; controls.heading = undefined; }
  eyes.copy(head); stage.subject(eyes);
  controls.place(camera, eyes, (from, way, max) => colliders.ray(from, way, max, (o) => o.solid && !(o.key.p && (o.key.p.Transparency ?? 0) >= 0.5))?.distance ?? null, dt);
  camera.updateMatrixWorld();
  c.cf = cframeOf(camera.matrixWorld); c.focus = [eyes.x, eyes.y, eyes.z, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (cam?.listen) stage.told(cam, "CFrame");
}
function showCamera() {
  const c = stage.camera, f = cameraFov();
  camera.matrixWorld.copy(matrixOf(c.cf)); camera.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale); camera.scale.set(1, 1, 1);
  if (camera.fov !== f) { camera.fov = f; camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
}
const cameraFov = () => Math.max(1, Math.min(120, stage.camera.fov));
/** Your movement to the server, 20 times a second (server/gameserver/rna-game.mjs moves the character with it and tells the others). */
function send(now) {
  sent = now;
  if (me.rig.root.p.Anchored && !me.dying) return; // held by a script, which may be moving it: where you were would undo that
  const v = walker.v, moving = Math.hypot(v.x, v.z) > 0.5;
  const state = me.dying ? 15 : stage.state === 13 ? 13 : walker.climbing ? 12 : walker.swimming ? 4 : walker.ground ? 8 : v.y > 5 ? 3 : 5; // Enum.HumanoidStateType: Dead, Seated, Climbing, Swimming, Running, Jumping, Freefall
  connection?.move(movementItem({ id: me.rig.root.id, position: [walker.p.x, walker.p.y, walker.p.z], yaw: walker.yaw, tilt: Math.abs(walker.tilt) > 0.02 ? walker.tilt : 0, velocity: moving || !walker.ground ? [v.x, v.y, v.z] : [0, 0, 0],
    state, joints: LIMBS.map((name) => (me.rig.transforms ? 0 : me.rig.angles[name] ?? 0)), clock: Math.round(now), seq: ++moveSeq }));
}

/** Until the place is here and there is ground to stand on. */
let warm = 0;
function loading(now, terrainLeft) {
  if (!world.loaded) { say(world.byId.size > 60 ? `Loading the game... ${world.byId.size.toLocaleString()} objects` : "Joining..."); return; }
  if (!ready) { say("Starting the game's scripts..."); waitingSince = now; return; }
  if (!scripts.begun && stage.player()) { gui.asleep = false; core.show(); scripts.begin(); }
  if (scripts.begun) { scripts.before(0.016, () => {}); scripts.after(0.016); }
  if (!me.rig || todo.size) { say(todo.size ? `Building the map... ${todo.size.toLocaleString()} parts left` : "Waiting for your character..."); waitingSince = now; return; }
  const near = [...arriving].some((p) => p.solid && !p.solid.g && !p.solid.failed && !p.gone && p.p.CFrame && Math.hypot(p.p.CFrame[0] - walker.p.x, p.p.CFrame[2] - walker.p.z) < 150);
  if ((near || terrainLeft > 2) && now - waitingSince < 12000) { say("Getting the ground ready..."); return; }
  if (low && !warm) { // the shaders of all that is here, before the game shows: made on the way, each would hold up a frame
    warm = 1; const done = () => { warm = 2; };
    try { renderer.setRenderTarget(finish.scene); renderer.compileAsync(scene, camera).then(done, done); } catch { done(); } finally { renderer.setRenderTarget(null); }
    setTimeout(done, 10000);
  }
  if (warm === 1) { say("Getting the graphics ready..."); return; }
  playing = true;
  frames.since = now; frames.n = 0;
  $("cover").classList.add("gone");
  stage.ready = true; core.show();
}

// ---- where the time goes (Performance Stats) ---------------------------------------------
let mark = 0, built = 0;
const spent = new Map();
/** What the page did since the last of these belongs to `what`. */
function lap(what) { const t = performance.now(); spent.set(what, (spent.get(what) ?? 0) + t - mark); mark = t; }
/** How long the graphics card takes for the picture, where the browser tells (WebGL's timer queries); only while the numbers are shown. */
const timer = {
  gl: null, ext: null, asked: null, open: false, ms: null,
  begin() {
    if (stage.options.stats !== true) { this.ms = null; return; }
    this.gl ??= renderer.getContext(); this.ext ??= this.gl.getExtension("EXT_disjoint_timer_query_webgl2") ?? false;
    const { gl, ext } = this; if (!ext) return;
    if (this.asked) {
      if (!gl.getQueryParameter(this.asked, gl.QUERY_RESULT_AVAILABLE)) return;
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) { const ms = gl.getQueryParameter(this.asked, gl.QUERY_RESULT) / 1e6; this.ms = this.ms === null ? ms : this.ms + (ms - this.ms) * 0.2; }
      gl.deleteQuery(this.asked); this.asked = null;
    }
    this.asked = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, this.asked); this.open = true;
  },
  end() { if (this.open) { this.open = false; this.gl.endQuery(this.ext.TIME_ELAPSED_EXT); } },
};
let numbers = "";
const mb = (n) => `${Math.round(n / 1048576).toLocaleString()} MB`;
function readout(now) {
  frames.n++;
  if (now - frames.since < 1000) return;
  frames.fps = Math.round((frames.n * 1000) / (now - frames.since));
  const heap = performance.memory?.usedJSHeapSize, each = [...spent].map(([what, ms]) => [what, ms / frames.n]).sort((a, b) => b[1] - a[1]); spent.clear();
  numbers = [`${frames.fps} FPS, slowest frame ${Math.round(frames.worst)} ms`, `${low ? "low graphics, " : ""}${level ? `quality ${level}, ` : ""}${renderer.domElement.width} x ${renderer.domElement.height}`, connection?.ping ? `ping ${Math.round(connection.ping)} ms` : null,
    `processor ${each.reduce((n, [, ms]) => n + ms, 0).toFixed(1)} ms a frame${timer.ms === null ? "" : `, graphics card ${timer.ms.toFixed(1)} ms`}`, each.filter(([, ms]) => ms >= 0.1).map(([what, ms]) => `${what} ${ms.toFixed(1)}`).join(", ") || null,
    `${renderer.info.render.calls} draws, ${(renderer.info.render.triangles / 1000).toFixed(0)}k triangles`, `graphics ~${mb(stats.textureBytes + stats.geometryBytes)}`, heap ? `page ${mb(heap)}` : null,
    `scripts ${scripts.running.size}, errors ${scripts.errors.size}`, failed.size ? `drawing failed: ${[...failed].map(([w, n]) => `${w} ${n}`).join(", ")}` : null, stats.waiting ? `${stats.waiting} still downloading` : null].filter(Boolean).join("\n");
  // Too slow for a few seconds: no shadows from lamps, no shade in corners (phones), shadows drawn less often, a softer picture, then a shorter view.
  frames.slow = frames.fps < 35 && !document.hidden && stats.waiting < 5 ? frames.slow + 1 : 0;
  // A softer picture that didn't make it faster is taken back: something else holds it up (a phone saving power draws 30 a second at most).
  if (frames.tried && ++frames.tried.for >= 4) { const { was, fps } = frames.tried; frames.tried = null; if (frames.fps < fps * 1.12) { sharp = was; frames.softened = true; size(); } }
  if (low) { if (frames.slow >= 4 && !window.__liteReplay && !level) { frames.slow = 0; if (view > 300) { view = Math.max(300, view * 0.8); lighting(); } else effects.most = Math.min(effects.most, 8); } } else if (frames.slow >= 4 && !window.__liteReplay && !level) { frames.slow = 0; if (lamps.shaded) { frames.plainLamps = true; lamps.shaded = false; } else if (phone && finish.shade) { finish.plain(); effects.most /= 2; } else if (shadows.every < 4) shadows.every = 4; else if (!pace && sharp > SOFTEST && !frames.softened) { frames.tried = { was: sharp, fps: frames.fps, for: 0 }; sharp = Math.max(SOFTEST, sharp * 0.75); size(); } else if (view > 500) { view = Math.max(500, view * 0.75); lighting(); } else if (touch && !shadows.off) { shadows.off = true; lighting(); } } // (the sun's shadows go last)
  frames.n = 0; frames.since = now; frames.worst = 0;
}

function stop(reason) {
  if (stopped) return;
  stopped = true;
  connection?.end("");
  console.error(reason); say(reason); // (first of all: what comes after may fail too, when the start did)
  document.exitPointerLock?.(); if (gui) { gui.asleep = true; safely("gui", () => gui.draw()); }
  $("cover").classList.remove("gone");
  $("again").hidden = false;
}
$("again").onclick = () => location.reload();
addEventListener("pagehide", () => connection?.end(""));

let connection = null;
// ---- loose parts (loose.js) ----------------------------------------------------------
let burst = 0; // when many parts came at once: the map may still be on its way
const loose = new Loose({ world, links, parts, colliders, rigs, rigOf, addRig, dropRig, walker, camera, todo, arriving, stage: null, me: () => me, send: (bytes) => connection?.move(bytes), get: (i, name) => gui.v(i, name), busy: () => todo.size > 60 || performance.now() - burst < 800 });
walker.carry = (key, at) => loose.carry(key, at); walker.shove = (key, at, n, speed) => loose.shove(key, at, n, speed); walker.drive = (dt) => loose.drive(dt);

const stage = new Stage({ world, parts, rigs, rigOf, links, loose, colliders, walker, controls, addRig, view3: camera, view: $("view"), placeId, connection: () => connection, sun: () => sunAt.toArray(), readout: () => numbers, kicked: (why) => stop(why), apply: options });
stage.switchGraphics = switchGraphics;
loose.stage = stage;
const ropes = new Ropes({ parts, rigOf, loose, camera, get: (i, name) => gui.v(i, name), brick: (n) => api.brick(n), place: (part) => stage.frame(part), workspace: () => world.workspace });
function options() { const o = stage.options; if ((o.graphics || 0) !== level) { level = o.graphics || 0; pace = newPace(); frames.tried = null; frames.softened = false; if (level) frames.plainLamps = false; size(); } view = low ? o.viewLow : o.view; shadows.off = !o.shadows; controls.sensitivity = o.sensitivity; if (me?.player) followPlayer(); if (world.loaded) relight = true; }
let switching = 0, switches = 0; // (while it is not 0, nothing is drawn)
/**
 * Low Graphics went on or off (the menu): all that is made for one of the two is made for the other, in the middle of the game. The last picture stays
 * until the new shaders are ready; everything else goes on meanwhile. Pictures in another size come after, each in place of the old one.
 */
async function switchGraphics() {
  if (lowChosen() === low) return;
  setLow(lowChosen()); const turn = switching = ++switches;
  setTextureLimit(phone ? 256 : 512); fitLamps(); shadows.fit(); dark.fit(); shadows.every = 1; dark.wait = 100; dark.most = touch ? 2 : 6;
  const { width, height } = renderer.domElement; finish.fit(); finish.size(width, height);
  redress(); terrain.refit(); parts.refit(); effects.refit(camera.position); room.fit(); refit().catch((e) => console.warn(String(e.message ?? e)));
  skyPictures = skyKey = null; pace = newPace(); sharp = SHARPEST; Object.assign(frames, { slow: 0, tried: null, softened: false, plainLamps: false });
  options(); if (world.loaded) { relight = false; lighting(); }
  await new Promise((done) => {
    setTimeout(done, 10000);
    try { renderer.setRenderTarget(finish.scene); renderer.compileAsync(scene, camera).then(done, done); } catch { done(); } finally { renderer.setRenderTarget(null); }
  });
  if (turn !== switches) return; // (switched again meanwhile)
  switching = 0; size();
}
async function start() {
  say("Starting...");
  const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r; };
  [api, code, prelude] = await Promise.all([get("/lite/api.json").then(async (r) => new Api(await r.json())), get("/lite/luau.wasm").then(async (r) => new Uint8Array(await r.arrayBuffer())), get("/lite/prelude.luauc").then(async (r) => new Uint8Array(await r.arrayBuffer()))]);
  world.api = api;
  scripts = stage.scripts = new Scripts(world, api, stage); scripts.tagsCode = tagsCode; stage.tags = new Tags(stage); gui = stage.gui = new Gui(world, api, $("gui"), stage); core = new Core($("ui"), stage); world.menus = gui; // (the top bar asks for both while it is made)
  stage.sounds = new Sounds(stage);
stage.viewports = new Viewports(world, renderer); stage.meet(scripts, gui, core);
  input = stage.input = new Input({ scripts, gui, controls, stage, view: window });
  options();
  // Tests: a recorded join (server/tools/rust/join-capture.mjs) in place of a server.
  if (window.__liteReplay) {
    me = stage.me = { userId: window.__liteReplay.userId ?? 1 };
    packets.push(...recorded(new Uint8Array(await (await fetch(window.__liteReplay.url)).arrayBuffer())));
    requestAnimationFrame(frame);
    return;
  }
  if (!placeId) throw new Error("No game in the address.");
  say("Asking for a server...");
  const join = await requestJoin(placeId, say);
  me = stage.me = { userId: join.userId };
  connection = new Connection({ packet: (p) => packets.push(p), datagram, closed: (reason) => { if (reason) stop(reason); } });
  say("Connecting... a server that was asleep takes a little longer.");
  requestAnimationFrame(frame);
  await connection.open(join);
}
lamps.dark = dark; parts.onStir = (at, r, soon) => { dark.stir(at, r, soon); shadows.stir(at, r, soon); };
stage.emit = (i, n) => effects.emit(i, n); stage.unemit = (i) => effects.clear(i);
window.__lite = { loose, outlines, effects, dark, get connection() { return connection; }, get scripts() { return scripts; }, get gui() { return gui; }, get core() { return core; }, get input() { return input; }, stage, links, rigOf, room, finish, shadows, lamps, heavens, light: U, lighting, get way() { return way; }, get sun() { return sunAt; }, world, parts, walker, controls, colliders, terrain, renderer, scene, camera, rigs, frames, stats, matrixOf, get me() { return me; }, get playing() { return playing; }, set view(v) { view = v; lighting(); } };
start().catch((error) => stop(String(error.message ?? error)));
