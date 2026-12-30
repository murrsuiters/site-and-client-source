// The methods scripts can call, by the class that has them. "this" is the
// Scripts object (script.js), i the instance. ASYNC's answer later.
// (Those that wait or take functions are in client/experimental/luau/prelude.luau.)
import { T, Val, vec2, vec3, typeOf } from "./api.js";
import { descendants } from "./world.js";
import * as m from "./maths.js";
import { pivotOf, boxOf } from "./computed.js";
import { ease } from "./tweens.js";

const cf = (v) => new Val(T.CFRAME, v);
const raw = (v, t) => { if (v instanceof Val && v.t === t) return v.v; throw new Error(`invalid argument (${["", "", "", "", "", "Instance", "Vector3", "CFrame", "Color3"][t] ?? "value"} expected, got ${typeOf(v)})`); };
const nameOf = (i) => i.p.Name ?? i.className;
const list = (v) => (Array.isArray(v) ? v : v ? Object.values(v) : []);
const refuse = (what) => function () { throw new Error(`${what} can only be called from the server`); };
const nothing = () => undefined;
/** The number of an enum item given as one, by its name, or as its number. */
const en = (s, type, v) => { if (v instanceof Val) return v.v; if (typeof v === "number") return v; const n = s.api.enums.get(type).byName.get(v); if (n === undefined) throw new Error(`Unable to cast ${typeOf(v)} to token`); return n; };

function placeModel(s, i, to) {
  const from = pivotOf(s, i), way = m.mul(to, m.inverse(from));
  if (s.isA(i, "BasePart")) { s.stage.place(i, m.mul(way, s.stage.frame(i))); return; }
  const all = [...s.parts(i)].map((p) => [p, m.mul(way, s.stage.frame(p))]);
  for (const [p, c] of all) s.stage.place(p, c);
  if (!i.p.PrimaryPart) i.pivot = to;
}
function project(s, v, inset) {
  const c = s.stage.camera.cf, p = m.point(m.inverse(c), v), k = innerHeight / 2 / Math.tan((s.stage.camera.fov * Math.PI) / 360), z = -p[2];
  const d = Math.abs(z) < 1e-4 ? 1e-4 : z, x = innerWidth / 2 + (p[0] / d) * k, y = innerHeight / 2 - (p[1] / d) * k;
  return s.many(vec3(x, y - (inset ? s.stage.gui.inset : 0), z), z > 0 && x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight);
}

const turnTo = { SetDesiredAngle(i, angle) { (i.turning ??= { at: 0, to: 0 }).to = Number(angle) || 0; } };
export const METHODS = {
  Motor: turnTo, Motor6D: turnTo,
  Instance: {
    FindFirstChild(i, name, deep) {
      if (typeof name === "number") name = String(name);
      if (typeof name !== "string") throw new Error("Argument 1 missing or nil");
      if (!deep) return this.named(i, name);
      for (const d of descendants(i)) if (nameOf(d) === name) return d;
      return null;
    },
    FindFirstChildOfClass(i, name) { return this.childOf(i, name); },
    FindFirstChildWhichIsA(i, name, deep) { for (const c of deep ? descendants(i) : i.children ?? []) if (this.isA(c, name)) return c; return null; },
    FindFirstDescendant(i, name) { for (const d of descendants(i)) if (nameOf(d) === name) return d; return null; },
    FindFirstAncestor(i, name) { for (let e = i.parent; e; e = e.parent) if (nameOf(e) === name) return e; return null; },
    FindFirstAncestorOfClass(i, name) { for (let e = i.parent; e; e = e.parent) if (e.className === name) return e; return null; },
    FindFirstAncestorWhichIsA(i, name) { for (let e = i.parent; e; e = e.parent) if (this.isA(e, name)) return e; return null; },
    GetChildren(i) { return i.children ? [...i.children] : []; },
    GetDescendants(i) { return [...descendants(i)]; },
    QueryDescendants(i, q) { const [, kind, name] = /^([.#]?)(.+)$/.exec(q.trim()) ?? []; return [...descendants(i)].filter((d) => (kind === "#" ? nameOf(d) === name : kind === "." ? this.tags(d).has(name) : this.isA(d, name))); },
    IsA(i, name) { return this.isA(i, name); },
    IsDescendantOf(i, a) { if (!a) return i.parent === null; for (let e = i.parent; e; e = e.parent) if (e === a) return true; return false; },
    IsAncestorOf(i, d) { for (let e = d?.parent; e; e = e.parent) if (e === i) return true; return false; },
    GetFullName(i) { return this.nameOf(i); },
    GetDebugId(i) { return `0_${i.id}`; },
    Destroy(i) { if (i === this.world.game || this.class(i).service) throw new Error(`Cannot destroy ${nameOf(i)}`); if (!i.gone) { if (i.held > 0) this.graves.set(i.id, i); this.world.drop(i); for (const d of this.world.removed) if (d.held > 0) this.graves.set(d.id, d); if (this.world.removed.length > 4000) this.world.removed.length = 0; } },
    Remove(i) { this.set(i, "Parent", null); },
    ClearAllChildren(i) { for (const c of [...(i.children ?? [])]) METHODS.Instance.Destroy.call(this, c); },
    Clone(i) { return this.clone(i); },
    GetAttribute(i, name) { return this.attributes(i).get(name) ?? null; },
    GetAttributes(i) { return this.attributes(i); },
    SetAttribute(i, name, value) { this.attribute(i, name, value); },
    HasTag(i, tag) { return this.tags(i).has(tag); },
    GetTags(i) { return [...this.tags(i)]; },
    AddTag(i, tag) { const s = this.tags(i); if (!s.has(tag)) { s.add(tag); this.allTags(); if (this.world.inGame(i)) this.tag(i, tag, true, true); } },
    RemoveTag(i, tag) { if (this.tags(i).delete(tag)) { this.allTags(); this.tag(i, tag, false, true); } },
    IsPropertyModified() { return false; }, ResetPropertyToDefault(i, name) { const p = this.prop(i, name); if (p) this.put(i, p.key, p.def); },
    GetStyled(i, name) { return this.get(i, name); }, GetActor() { return null; }, SetNetworkOwner: nothing,
  },
  ServiceProvider: {
    GetService(i, name) { const s = this.service(name); if (!s) throw new Error(`'${name}' is not a valid Service name`); return s; },
    FindService(i, name) { return this.api.of(name).service ? this.service(name) : null; },
  },
  DataModel: { IsLoaded() { return Boolean(this.begun); }, GetObjects() { return []; }, HttpGet: refuse("HttpGet") },
  CollectionService: {
    GetTagged(i, tag) { return [...(this.allTags().get(tag) ?? [])]; }, GetAllTags() { return [...this.allTags()].filter(([, s]) => s.size).map(([t]) => t); },
    HasTag(i, o, tag) { return this.tags(o).has(tag); }, GetTags(i, o) { return [...this.tags(o)]; }, AddTag(i, o, tag) { METHODS.Instance.AddTag.call(this, o, tag); }, RemoveTag(i, o, tag) { METHODS.Instance.RemoveTag.call(this, o, tag); },
  },
  // ---- space ----
  PVInstance: { GetPivot(i) { return cf(pivotOf(this, i)); }, PivotTo(i, to) { placeModel(this, i, raw(to, T.CFRAME)); } },
  Model: {
    GetBoundingBox(i) { const b = boxOf(this, i); return this.many(cf(m.at(b.centre)), vec3(...b.size)); }, GetExtentsSize(i) { return vec3(...boxOf(this, i).size); },
    SetPrimaryPartCFrame(i, to) { const main = this.world.byId.get(i.p.PrimaryPart); if (!main) throw new Error("Model:SetPrimaryPartCFrame() failed because no PrimaryPart has been set, or the PrimaryPart no longer exists. Please set Model.PrimaryPart before using this."); const way = m.mul(raw(to, T.CFRAME), m.inverse(this.stage.frame(main))); for (const [p, c] of [...this.parts(i)].map((p) => [p, m.mul(way, this.stage.frame(p))])) this.stage.place(p, c); },
    GetPrimaryPartCFrame(i) { const main = this.world.byId.get(i.p.PrimaryPart); if (!main) throw new Error("Model has no PrimaryPart"); return cf(this.stage.frame(main)); },
    MoveTo(i, to) { const c = pivotOf(this, i); placeModel(this, i, m.moved(c, raw(to, T.VECTOR))); }, TranslateBy(i, by) { const c = pivotOf(this, i); placeModel(this, i, m.moved(c, m.add(c, raw(by, T.VECTOR)))); },
    GetScale(i) { return i.scale ?? 1; },
    ScaleTo(i, k) {
      const by = k / (i.scale ?? 1), c = pivotOf(this, i); i.scale = k;
      for (const p of [...this.parts(i)]) { const f = this.stage.frame(p), l = m.mul(m.inverse(c), f); this.put(p, "size", m.times(p.p.size ?? [1, 1, 1], by)); this.stage.place(p, m.mul(c, m.moved(l, m.times(l, by)))); }
      for (const d of descendants(i)) for (const n of ["C0", "C1"]) if (d.p[n]) this.put(d, n, m.moved(d.p[n], m.times(d.p[n], by)));
      for (const d of descendants(i)) { if (d.className === "Attachment" || d.className === "Bone") this.put(d, "CFrame", m.moved(d.p.CFrame ?? m.ONE, m.times(d.p.CFrame ?? m.ONE, by))); else if (d.className === "SpecialMesh") this.put(d, "Scale", m.times(d.p.Scale ?? [1, 1, 1], by)); }
    },
    BreakJoints(i) { for (const d of [...descendants(i)]) if (this.isA(d, "JointInstance")) METHODS.Instance.Destroy.call(this, d); }, MakeJoints: nothing,
  },
  BasePart: {
    GetMass(i) { return this.get(i, "Mass"); }, GetRootPart(i) { return this.stage.root(i); }, IsGrounded(i) { return i.p.Anchored === true; }, GetConnectedParts(i) { return [...this.stage.assembly(i)]; }, GetJoints(i) { return [...this.stage.joints(i)]; }, BreakJoints(i) { for (const j of this.stage.joints(i)) METHODS.Instance.Destroy.call(this, j); }, MakeJoints: nothing,
    GetVelocityAtPosition(i) { return this.get(i, "Velocity"); }, ApplyImpulse(i, v, at = null) { if (this.stage.loose.impulse(i, raw(v, T.VECTOR), at)) return; const k = this.get(i, "AssemblyMass") || 1; this.set(i, "AssemblyLinearVelocity", vec3(...m.add(this.get(i, "AssemblyLinearVelocity").v, m.times(raw(v, T.VECTOR), 1 / k)))); }, ApplyAngularImpulse(i, v) { this.stage.loose.impulse(i, raw(v, T.VECTOR), null, true); }, ApplyImpulseAtPosition(i, v, at) { METHODS.BasePart.ApplyImpulse.call(this, i, v, raw(at, T.VECTOR)); },
    GetTouchingParts(i) { return this.stage.space.touching(i); }, CanCollideWith(i, o) { return i.p.CanCollide !== false && o?.p.CanCollide !== false; }, GetNoCollisionConstraints() { return []; }, GetNetworkOwner() { return null; }, CanSetNetworkOwnership() { return false; },
    GetClosestPointOnSurface(i, v) { const f = this.stage.frame(i), l = m.point(m.inverse(f), raw(v, T.VECTOR)); return vec3(...m.point(f, l.map((c, a) => Math.max(-i.p.size[a] / 2, Math.min(i.p.size[a] / 2, c))))); },
    Resize() { return false; },
  },
  Attachment: { GetConstraints() { return []; } },
  Camera: {
    WorldToViewportPoint(i, v) { return project(this, raw(v, T.VECTOR), false); }, WorldToScreenPoint(i, v) { return project(this, raw(v, T.VECTOR), true); }, GetRenderCFrame(i) { return this.get(i, "CFrame"); },
    Interpolate(i, to, focus, time) { this.stage.camera.glide(raw(to, T.CFRAME), time); }, GetPartsObscuringTarget() { return []; }, ZoomToExtents: nothing, GetRoll() { return 0; }, SetRoll: nothing, SetCameraPanMode: nothing,
  },
  Terrain: { WorldToCell(i, v) { return vec3(...raw(v, T.VECTOR).map((c) => Math.floor(c / 4))); }, CellCenterToWorld(i, x, y, z) { return vec3(x * 4 + 2, y * 4 + 2, z * 4 + 2); }, GetMaterialColor() { return new Val(T.COLOR, [0.5, 0.5, 0.5]); } },
  Workspace: { GetServerTimeNow() { return this.stage.epoch(); }, GetRealPhysicsFPS() { return 60; }, GetNumAwakeParts() { return 0; }, PGSIsEnabled() { return true; } },
  WorldRoot: { ArePartsTouchingOthers(i, parts) { return parts.some((p) => this.stage.space.touching(p).length > 0); }, BulkMoveTo(i, parts, to) { list(parts).forEach((p, n) => this.stage.place(p, raw(to[n], T.CFRAME))); } },
  PhysicsService: { CollisionGroupsAreCollidable() { return true; }, IsCollisionGroupRegistered() { return true; }, GetRegisteredCollisionGroups() { return []; }, RegisterCollisionGroup: nothing, CollisionGroupSetCollidable: nothing, SetPartCollisionGroup(i, p, name) { this.set(p, "CollisionGroup", name); }, GetMaxCollisionGroups() { return 32; } },
  // ---- players and characters ----
  Players: {
    GetPlayers(i) { return [...(i.children ?? [])].filter((c) => c.className === "Player"); },
    GetPlayerByUserId(i, id) { for (const c of i.children ?? []) if (c.className === "Player" && c.p.UserId === id) return c; return null; },
    GetPlayerFromCharacter(i, model) { if (model) for (const c of i.children ?? []) if (c.className === "Player" && c.p.Character === model.id) return c; return null; },
    Chat(i, text) { this.stage.chat?.(String(text)); }, SetChatStyle: nothing, CreateLocalPlayer: nothing,
  },
  Player: {
    GetMouse(i) { if (!this.mouse) { this.mouse = this.world.create("PlayerMouse", "Instance"); this.mouse.busy = true; } return this.mouse; },
    DistanceFromCharacter(i, v) { const root = this.named(this.world.byId.get(i.p.Character) ?? i, "Head"); return root ? m.length(m.sub(this.stage.frame(root), raw(v, T.VECTOR))) : 0; }, GetNetworkPing() { return this.stage.ping() / 1000; }, HasAppearanceLoaded() { return true; }, GetJoinData() { return {}; }, IsVerified() { return false; },
    Kick(i, why) { this.stage.kicked(why === undefined || why === null ? "You were kicked from this experience" : String(why)); }, Move(i, way, camera) { this.stage.walk(raw(way, T.VECTOR), camera === true); }, ClearCharacterAppearance: nothing, SetSuperSafeChat: nothing, LoadCharacter: refuse("LoadCharacter"), GetTeleportData() { return null; }, RequestStreamAroundAsync: nothing, GetPlayerMode() { return null; },
  },
  Humanoid: {
    TakeDamage(i, n) { if (!this.childOf(i.parent, "ForceField")) this.set(i, "Health", Math.max(0, (i.p.Health_XML ?? 100) - n)); },
    ChangeState(i, state) { this.stage.humanoidState(i, en(this, "HumanoidStateType", state ?? 18)); }, GetState(i) { return this.api.enum("HumanoidStateType", this.stage.stateOf(i)); }, SetStateEnabled(i, state, on) { (i.off ??= new Set())[on ? "delete" : "add"](en(this, "HumanoidStateType", state)); }, GetStateEnabled(i, state) { return !i.off?.has(en(this, "HumanoidStateType", state)); },
    MoveTo(i, to, part) { this.stage.walkTo(i, raw(to, T.VECTOR), part); }, Move(i, way, camera) { this.stage.walk(raw(way, T.VECTOR), camera === true); }, GetMoveVelocity(i) { return vec3(...m.times(this.get(i, "MoveDirection").v, i.p.WalkSpeed ?? 16)); },
    EquipTool(i, tool) { this.stage.equip(tool); }, UnequipTools() { this.stage.equip(null); }, GetAccessories(i) { return [...(i.parent?.children ?? [])].filter((c) => this.isA(c, "Accoutrement")); }, RemoveAccessories(i) { for (const c of METHODS.Humanoid.GetAccessories.call(this, i)) METHODS.Instance.Destroy.call(this, c); },
    GetLimb(i, part) { const at = ["Head", "Torso", "Left Arm", "Right Arm", "Left Leg", "Right Leg"].indexOf(nameOf(part)); return this.api.enum("Limb", at < 0 ? 6 : at); }, GetBodyPartR15() { return this.api.enum("BodyPartR15", 17); }, BuildRigFromAttachments: nothing, SetClickToWalkEnabled: nothing, GetPlayingAnimationTracks(i) { return this.stage.tracks(i); }, LoadAnimation(i, animation) { return this.stage.loadAnimation(this.childOf(i, "Animator") ?? i, animation); },
  },
  Animator: { LoadAnimation(i, animation) { return this.stage.loadAnimation(i, animation); }, GetPlayingAnimationTracks(i) { return this.stage.tracks(i); }, StepAnimations: nothing, RegisterEvaluationParallelCallback: nothing },
  AnimationController: { LoadAnimation(i, animation) { return this.stage.loadAnimation(this.childOf(i, "Animator") ?? i, animation); }, GetPlayingAnimationTracks(i) { return this.stage.tracks(i); } },
  AnimationTrack: {
    Play(i, fade, weight, speed) { i.track?.play(fade ?? 0.1, weight ?? 1, speed ?? 1); }, Stop(i, fade) { i.track?.stop(fade ?? 0.1); }, AdjustSpeed(i, v) { i.track?.adjust(v ?? 1); }, AdjustWeight(i, v, fade) { i.track?.weigh(v ?? 1, fade ?? 0.1); },
    GetTimeOfKeyframe(i, name) { return i.track?.timeOf(name) ?? 0; }, GetMarkerReachedSignal() { return undefined; }, GetParameterDefaults() { return {}; }, SetParameter: nothing, GetParameter() { return null; }, GetTargetNames() { return []; }, SetTargetInstance: nothing, GetTargetInstance() { return null; },
  },
  // ---- the network ----
  RemoteEvent: { FireServer(i, ...args) { if (!this.send(i, "RemoteEvent", "OnRemoteServerEvent", [args])) this.lack(`FireServer on ${this.nameOf(i)}, which the server doesn't know`); }, FireClient: refuse("FireClient"), FireAllClients: refuse("FireAllClients") },
  UnreliableRemoteEvent: { FireServer(i, ...args) { this.send(i, "UnreliableRemoteEvent", "OnRemoteServerEvent", [args]) || this.send(i, "RemoteEvent", "OnRemoteServerEvent", [args]); }, FireClient: refuse("FireClient"), FireAllClients: refuse("FireAllClients") },
  RemoteFunction: { InvokeClient: refuse("InvokeClient") },
  // ---- services ----
  TweenService: { Create(i, target, info, goals) { return this.tweens.create(target, info, goals); }, GetValue(i, t, style, direction) { return ease(t, en(this, "EasingStyle", style), en(this, "EasingDirection", direction)); }, SmoothDamp(i, from) { return this.many(from, from); } },
  TweenBase: { Play(i) { this.tweens.play(i); }, Pause(i) { this.tweens.pause(i); }, Cancel(i) { this.tweens.end(i, 5); } },
  RunService: { IsClient() { return true; }, IsServer() { return false; }, IsStudio() { return false; }, IsRunning() { return true; }, IsRunMode() { return false; }, IsEdit() { return false; }, GetRobloxVersion() { return "0.748.0.7481526"; }, Set3dRenderingEnabled: nothing, SetRobloxGuiFocused: nothing },
  Debris: { AddItem(i, o, time) { if (o) this.stage.later(typeof time === "number" ? time : 10, () => { if (!o.gone) METHODS.Instance.Destroy.call(this, o); }); }, SetLegacyMaxItems: nothing, addItem(i, o, time) { METHODS.Debris.AddItem.call(this, i, o, time); } },
  HttpService: {
    JSONEncode(i, v) { return JSON.stringify(plain(v)); },
    JSONDecode(i, text) { try { return JSON.parse(text); } catch { throw new Error("Can't parse JSON"); } },
    GenerateGUID(i, braces) { const id = crypto.randomUUID().toUpperCase(); return braces === false ? id : `{${id}}`; }, UrlEncode(i, s) { return encodeURIComponent(s).replace(/[!'()*~._-]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`); }, GetSecret: refuse("GetSecret"),
  },
  UserInputService: {
    IsKeyDown(i, key) { return this.stage.input.keys.has(en(this, "KeyCode", key)); }, IsMouseButtonPressed(i, b) { return this.stage.input.buttons.has(en(this, "UserInputType", b)); }, GetKeysPressed() { return [...this.stage.input.keys].map((k) => this.stage.input.object(8, k, 0)); }, GetMouseButtonsPressed() { return [...this.stage.input.buttons].map((b) => this.stage.input.object(b, 0, 0)); },
    GetMouseLocation() { return vec2(this.stage.mouse.x, this.stage.mouse.y); }, GetMouseDelta() { return vec2(...this.stage.input.delta); }, GetLastInputType() { return this.api.enum("UserInputType", this.stage.input.lastType); }, GetFocusedTextBox() { return this.stage.gui.typing; }, GetStringForKeyCode(i, key) { return this.stage.input.letter(en(this, "KeyCode", key)); }, GetImageForKeyCode() { return ""; },
    GetPlatform() { return this.api.enum("Platform", this.stage.platform); }, GetConnectedGamepads() { return this.stage.input.pads().map(() => this.api.enum("UserInputType", 12)); }, GetNavigationGamepads() { return []; }, GetGamepadConnected() { return this.stage.input.pads().length > 0; }, GetGamepadState() { return this.stage.input.padState(); }, GamepadSupports() { return true; }, IsGamepadButtonDown(i, pad, key) { return this.stage.input.keys.has(key.v); }, GetSupportedGamepadKeyCodes() { return []; }, IsNavigationGamepad() { return false; }, RecenterUserHeadCFrame: nothing,
  },
  ContextActionService: { GetButton() { return null; }, SetTitle(i, name, text) { this.stage.input.button(name, { title: text }); }, SetImage(i, name, image) { this.stage.input.button(name, { image }); }, SetPosition(i, name, at) { this.stage.input.button(name, { at: at.v }); }, SetDescription: nothing, UnbindAllActions() { this.actions.clear(); this.stage.actions?.(this.actions); }, GetAllBoundActionInfo() { return {}; }, GetBoundActionInfo() { return {}; }, GetCurrentLocalToolIcon() { return ""; }, BindActivate: nothing, UnbindActivate: nothing },
  GuiService: { GetGuiInset() { return this.many(vec2(0, this.stage.gui.inset), vec2(0, 0)); }, GetInsetArea() { return new Val(T.RECT, [0, 0, innerWidth, innerHeight - this.stage.gui.inset]); }, IsTenFootInterface() { return false; }, GetScreenResolution() { return vec2(innerWidth, innerHeight); }, AddSelectionParent: nothing, AddSelectionTuple: nothing, RemoveSelectionGroup: nothing, Select: nothing, CloseInspectMenu: nothing, DismissNotification: nothing, SetGameplayPausedNotificationEnabled: nothing, InspectPlayerFromUserId: nothing, OpenBrowserWindow: nothing, SetInspectMenuEnabled: nothing, GetInspectMenuEnabled() { return false; }, SetEmotesMenuOpen: nothing, GetEmotesMenuOpen() { return false; } },
  GamepadService: { EnableGamepadCursor: nothing, DisableGamepadCursor: nothing },
  HapticService: { IsVibrationSupported() { return false; }, IsMotorSupported() { return false; }, SetMotor: nothing, GetMotor() { return 0; } },
  VRService: { GetUserCFrame() { return cf(m.ONE); }, GetUserCFrameEnabled() { return false; } },
  StarterGui: {
    SetCoreGuiEnabled(i, type, on) { this.stage.core.enable(en(this, "CoreGuiType", type), on === true); }, GetCoreGuiEnabled(i, type) { return this.stage.core.enabled(en(this, "CoreGuiType", type)); }, SetCore(i, name, value) { this.stage.core.set(name, value); }, GetCore(i, name) { return this.stage.core.get(name); }, RegisterSetCore: nothing, RegisterGetCore: nothing,
  },
  GuiObject: { IsKeyDown: nothing, GetNavigationSelection: nothing },
  GuiButton: { Activate: nothing },
  ScrollingFrame: { ClearInertiaScrolling: nothing, ScrollToTop(i) { this.stage.gui.scroll(i, [i.p.CanvasPosition?.[0] ?? 0, 0]); } },
  TextBox: { CaptureFocus(i) { this.stage.gui.focus(i); }, ReleaseFocus(i, entered) { this.stage.gui.blur(i, entered === true); }, IsFocused(i) { return this.stage.gui.typing === i; }, SetTextFromInput(i, text) { this.set(i, "Text", text); } },
  UIPageLayout: { Next(i) { this.stage.gui.page(i, 1); }, Previous(i) { this.stage.gui.page(i, -1); }, JumpTo(i, page) { this.stage.gui.page(i, page); }, JumpToIndex(i, n) { this.stage.gui.page(i, { index: n }); }, ApplyLayout: nothing }, UIGridStyleLayout: { ApplyLayout: nothing, SetCustomSortFunction: nothing },
  LayerCollector: { GetLayoutNodeTree() { return {}; }, GetGuiObjectsAtPosition(i, x, y) { return this.stage.gui.at(x, y + this.stage.gui.inset); } }, BasePlayerGui: { GetGuiObjectsAtPosition(i, x, y) { return this.stage.gui.at(x, y + this.stage.gui.inset); }, GetGuiObjectsInCircle() { return []; } },
  PlayerGui: { SetTopbarTransparency: nothing, GetTopbarTransparency() { return 0.5; } },
  Sound: { Play(i) { this.stage.sound(i, "Play"); this.put(i, "PlayingReplicator", true, false); }, Stop(i) { this.stage.sound(i, "Stop"); this.put(i, "PlayingReplicator", false, false); }, Pause(i) { this.stage.sound(i, "Pause"); this.put(i, "PlayingReplicator", false, false); }, Resume(i) { this.stage.sound(i, "Resume"); this.put(i, "PlayingReplicator", true, false); } },
  SoundService: { PlayLocalSound(i, s) { this.stage.sound(s, "PlayLocal"); }, SetListener: nothing, GetListener() { return this.many(this.api.enum("ListenerType", 0), null); } },
  ParticleEmitter: { Emit(i, n) { this.stage.emit?.(i, n ?? 16); }, Clear(i) { this.stage.unemit?.(i); }, FastForward: nothing },
  ContentProvider: { Preload: nothing, GetAssetFetchStatus() { return this.api.enum("AssetFetchStatus", 0); }, GetAssetFetchStatusChangedSignal: nothing },
  Lighting: { GetMinutesAfterMidnight(i) { return this.get(i, "ClockTime") * 60; }, SetMinutesAfterMidnight(i, n) { this.set(i, "ClockTime", n / 60); }, GetSunDirection() { return vec3(...this.stage.sun()); }, GetMoonDirection() { return vec3(...m.times(this.stage.sun(), -1)); }, GetMoonPhase() { return 0.75; } },
  Teams: { GetTeams(i) { return [...(i.children ?? [])]; } }, Team: { GetPlayers(i) { return METHODS.Players.GetPlayers.call(this, this.service("Players")).filter((p) => p.p.Neutral === false && p.p.TeamColor === i.p.TeamColor); } },
  Stats: { GetTotalMemoryUsageMb() { return Math.round((performance.memory?.usedJSHeapSize ?? 3e8) / 1048576); }, GetMemoryUsageMbForTag() { return 0; } },
  MarketplaceService: { PromptPurchase: nothing, PromptGamePassPurchase: nothing, PromptProductPurchase: nothing, PromptPremiumPurchase: nothing, PromptBundlePurchase: nothing, PromptSubscriptionPurchase: nothing },
  LocalizationService: { GetTranslatorForPlayer() { return this.world.create("Translator"); } }, Translator: { Translate(i, o, text) { return text; }, FormatByKey(i, key) { return key; } }, LocalizationTable: { GetEntries() { return []; } },
  TextService: { GetTextSize(i, text, size, font, box) { return vec2(...this.stage.gui.measure(String(text), size, font, box?.v)); } }, SocialService: { PromptGameInvite: nothing, HideSelfView: nothing, ShowSelfView: nothing }, VoiceChatService: {}, TeleportService: { GetLocalPlayerTeleportData() { return null; }, SetTeleportGui: nothing, GetArrivingTeleportGui() { return null; }, SetTeleportSetting: nothing, GetTeleportSetting() { return null; } },
  LogService: { GetLogHistory() { return this.lines.map(([level, message]) => ({ message, timestamp: 0, messageType: this.api.enum("MessageType", level === "error" ? 3 : level === "warn" ? 2 : 0) })); } },
  TextChatService: { DisplayBubble(i, on, text) { this.stage.bubble?.(on, String(text)); } }, Chat: { Chat(i, on, text) { this.stage.bubble?.(on, String(text)); }, GetShouldUseLuaChat() { return false; }, InvokeChatCallback: nothing, RegisterChatCallback: nothing }, TextChannel: { DisplaySystemMessage(i, text) { this.stage.systemMessage?.(String(text), i); }, SetDirectChatRequester: nothing },
  ClickDetector: {}, ProximityPrompt: { InputHoldBegin(i) { this.stage.prompt?.(i, true); }, InputHoldEnd(i) { this.stage.prompt?.(i, false); } }, Tool: { Activate(i) { this.stage.activate?.(i); } },
  KeyframeSequenceProvider: { RegisterKeyframeSequence(i, s) { return this.stage.registerAnimation?.(s) ?? ""; } }, KeyframeSequence: { GetKeyframes(i) { return [...(i.children ?? [])].filter((c) => c.className === "Keyframe"); } }, Keyframe: { GetPoses(i) { return [...(i.children ?? [])]; } }, Pose: { GetSubPoses(i) { return [...(i.children ?? [])]; } },
  HumanoidDescription: { GetAccessories() { return []; }, GetEmotes() { return {}; }, GetEquippedEmotes() { return []; } }, StarterPlayer: {}, AvatarEditorService: {}, BadgeService: {}, UserGameSettings: { InFullScreen() { return Boolean(document.fullscreenElement); }, InStudioMode() { return false; }, GetOnboardingCompleted() { return true; }, SetOnboardingCompleted: nothing },
  Path: {}, Path2D: { GetControlPoints(i) { return i.points ?? []; }, SetControlPoints(i, p) { i.points = p; } }, ViewportFrame: {}, VideoFrame: { Play: nothing, Pause: nothing }, HttpRbxApiService: {}, ScriptContext: { SetTimeout: nothing }, Beam: { SetTextureOffset: nothing }, Trail: { Clear(i) { this.stage.unemit?.(i); } }, Seat: { Sit(i, humanoid) { this.stage.sit?.(i, humanoid); } }, VehicleSeat: { Sit(i, humanoid) { this.stage.sit?.(i, humanoid); } },
  Fire: {}, Explosion: {}, Accoutrement: {}, ControllerService: {}, FriendService: {}, GroupService: {}, AnalyticsService: { FireCustomEvent: nothing, FireEvent: nothing },
};

/** Roblox's types become null in JSON; the rest is as it is. */
function plain(v) { if (v instanceof Val || v?.className) return null; if (Array.isArray(v)) return v.map(plain); if (v && typeof v === "object") { const e = Object.entries(v); return e.length ? Object.fromEntries(e.map(([k, x]) => [k, plain(x)])) : []; } return v; }

const site = async (path, options) => { const r = await fetch(path, { credentials: "same-origin", ...options }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
/** Whether two players are friends on the site. */
const friends = async (a, b) => { const { data } = await site(`/v1/users/${Number(a)}/friends/statuses?userIds=${Number(b)}`); return data?.[0]?.status === "Friends"; };
export const ASYNC = {
  async GetTextBoundsAsync(i, params) { return vec2(...this.stage.gui.measure(params.p.Text ?? "", params.p.Size ?? 14, null, [params.p.Width || Infinity, Infinity], params.p.Font)); },
  async GetNameFromUserIdAsync(i, id) { const p = METHODS.Players.GetPlayerByUserId.call(this, this.service("Players"), id); return p ? p.p.Name : (await site(`/v1/users/${id}`)).name; },
  async GetUserIdFromNameAsync(i, name) { for (const p of METHODS.Players.GetPlayers.call(this, this.service("Players"))) if (p.p.Name === name) return p.p.UserId; const { data } = await site("/v1/usernames/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ usernames: [name] }) }); if (!data?.[0]) throw new Error("Unknown user"); return data[0].id; },
  async GetUserThumbnailAsync(i, id, type, size) { const px = [48, 180, 420, 60, 100, 150, 352][size?.v ?? 2] ?? 420; return this.many(`rbxthumb://type=${["AvatarHeadShot", "AvatarBust", "Avatar"][type?.v === 2 ? 1 : type?.v === 1 ? 2 : 0]}&id=${id}&w=${px}&h=${px}`, true); },
  async GetProductInfo(i, id, type) { return site(`/lite/product/${Number(id)}?type=${type?.v ?? 0}`).then((v) => v, () => ({ Name: "", Description: "", AssetId: id, PriceInRobux: 0, IsForSale: false, Creator: { Name: "", Id: 0, CreatorTargetId: 0, CreatorType: "User" } })); },
  async GetProductInfoAsync(i, id, type) { return ASYNC.GetProductInfo.call(this, i, id, type); },
  async UserOwnsGamePassAsync() { return false; }, async PlayerOwnsAsset() { return false; }, async PlayerOwnsAssetAsync() { return false; }, async IsInGroup() { return false; }, async IsInGroupAsync() { return false; }, async GetRankInGroup() { return 0; }, async GetRankInGroupAsync() { return 0; }, async GetRoleInGroup() { return "Guest"; }, async GetRoleInGroupAsync() { return "Guest"; }, async IsFriendsWith(i, id) { return friends(i.p.UserId, id); }, async IsFriendsWithAsync(i, id) { return friends(i.p.UserId, id); }, async GetFriendsAsync() { throw new Error("not available"); }, async UserHasBadgeAsync() { return false; },
  async CanSendGameInviteAsync() { return false; }, async CanSendGameInviteToUserAsync() { return false; }, async GetFriendsOnline() { return []; }, async GetFriendsOnlineAsync() { return []; }, async GetTranslatorForPlayerAsync() { return this.world.create("Translator"); }, async GetTranslatorForLocaleAsync() { return this.world.create("Translator"); }, async GetCountryRegionForPlayerAsync() { return "US"; }, async IsVoiceEnabledForUserIdAsync() { return false; }, async GetPolicyInfoForPlayerAsync() { return { ArePaidRandomItemsRestricted: true, AllowedExternalLinkReferences: [], IsPaidItemTradingAllowed: false, IsSubjectToChinaPolicies: false }; },
  async CanUserChatAsync() { return true; }, async CanUsersChatAsync() { return true; }, async CanUsersDirectChatAsync() { return []; }, async FilterStringForBroadcast(i, text) { return text; }, async FilterStringAsync(i, text) { return text; },
  async SendAsync(i, text, metadata) { return this.stage.sendChat(i, String(text), String(metadata ?? "")); }, async GetKeyframeSequenceAsync(i, id) { return this.stage.keyframes(id); }, async GetHumanoidDescriptionFromUserId() { return this.world.create("HumanoidDescription"); }, async GetHumanoidDescriptionFromUserIdAsync() { return this.world.create("HumanoidDescription"); }, async GetCharacterAppearanceInfoAsync() { return { assets: [], bodyColors: {}, playerAvatarType: "R6" }; },
  async ComputeAsync() { throw new Error("no path"); }, async GetGroupsAsync() { return []; }, async RequestStreamAroundAsync() {}, async LoadAsset() { throw new Error("LoadAsset can only be called from the server"); }, async GetExtendedDescription() { return ""; },
};
