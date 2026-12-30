// Properties that aren't kept but worked out from others (Position is part of
// CFrame) or from what the page knows (AbsoluteSize, Mouse.Hit).
//   get(): what a script reads; set(value): what it writes; of: the kept
//   properties that change it, for GetPropertyChangedSignal.
// "this" is the Scripts object (script.js).
import { massOf } from "./stuff.js";
import { T, Val, vec2, vec3 } from "./api.js";
import * as m from "./maths.js";
import { fontOf, enumOf } from "./fonts.js";

const need = (value, t, name) => { if (value instanceof Val && value.t === t) return value.v; throw new Error(`Unable to assign property ${name}. Wrong type of value`); };
const cf = (v) => new Val(T.CFRAME, v), colour = (v) => new Val(T.COLOR, v);
const refs = (get) => ({ get(i) { return get.call(this, i) ?? null; } });
const same = (key, extra = {}) => ({ of: [key], get(i) { return this.get(i, key); }, set(i, v) { this.set(i, key, v); }, ...extra });
const brickOf = (key, own) => ({ of: [key], get(i) { return new Val(T.BRICK, this.api.nearest(this.get(i, own).v)); }, set(i, v) { this.set(i, own, colour(this.api.brick(need(v, T.BRICK, own)))); } });

export const pivotOf = (s, i) => {
  if (s.isA(i, "BasePart")) return m.mul(s.stage.frame(i), i.p.PivotOffset ?? m.ONE);
  const main = i.p.PrimaryPart ? s.world.byId.get(i.p.PrimaryPart) : null;
  if (main) return m.mul(s.stage.frame(main), main.p.PivotOffset ?? m.ONE);
  if (i.pivot) return i.pivot;
  const box = boxOf(s, i);
  return m.at(box.centre);
};
/** The box around a model's parts, along the world's axes. */
export function boxOf(s, i) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const part of s.parts(i)) {
    const f = s.stage.frame(part), z = part.p.size ?? [0, 0, 0];
    for (let a = 0; a < 3; a++) { const r = (Math.abs(f[3 + a * 3]) * z[0] + Math.abs(f[4 + a * 3]) * z[1] + Math.abs(f[5 + a * 3]) * z[2]) / 2; lo[a] = Math.min(lo[a], f[a] - r); hi[a] = Math.max(hi[a], f[a] + r); }
  }
  if (lo[0] === Infinity) return { centre: [0, 0, 0], size: [0, 0, 0] };
  return { centre: m.times(m.add(lo, hi), 0.5), size: m.sub(hi, lo) };
}
/** Where an attachment (or a bone) is in the world. posed: with what animations do to bones (their Transform), which Roblox leaves out of WorldCFrame and WorldPosition. */
export function placeOf(s, i, posed = false) {
  let own = i.p.CFrame ?? m.ONE;
  if (posed && i.className === "Bone" && i.p.Transform) own = m.mul(own, i.p.Transform);
  const { parent } = i;
  if (!parent) return own;
  if (parent.className === "Bone" || parent.className === "Attachment") return m.mul(placeOf(s, parent, posed), own);
  return s.isA(parent, "BasePart") ? m.mul(s.stage.frame(parent), own) : own;
}
const partCFrame = { of: ["CFrame"], get(i) { return cf(this.stage.frame(i)); }, set(i, v) { this.stage.place(i, need(v, T.CFRAME, "CFrame")); } };
const speed = (key) => ({ of: [key], get(i) { return vec3(...(this.stage.velocity?.(i, key) ?? i.p[key] ?? [0, 0, 0])); }, set(i, v) { const raw = need(v, T.VECTOR, key); if (!this.stage.push?.(i, key, raw)) this.put(i, key, raw); } });

export const COMPUTED = {
  "Instance.Parent": { of: ["Parent"], get(i) { return i.parent; }, set(i, v) {
    if (v !== null && !v?.className) throw new Error("invalid argument #3 (Instance expected)");
    if (i.gone) { if (v) throw new Error(`The Parent property of ${i.p.Name} is locked, current parent: NULL, new parent ${v.p.Name}`); return; }
    if (v?.gone) throw new Error("Parent is destroyed");
    if (v) for (let e = v; e; e = e.parent) if (!e.parent && !this.world.byId.has(e.id)) this.world.byId.set(e.id, e);
    this.world.move(i, v);
    if (!v && i.own) this.release(i);
    this.stage.reparented?.(i, v);
  } },
  "Object.ClassName": { get(i) { return i.className; } }, "Object.className": { get(i) { return i.className; } }, "Instance.ClassName": { get(i) { return i.className; } },
  // ---- parts ----
  "BasePart.CFrame": partCFrame,
  "BasePart.Position": { of: ["CFrame"], get(i) { return vec3(...this.stage.frame(i).slice(0, 3)); }, set(i, v) { this.stage.place(i, m.moved(this.stage.frame(i), need(v, T.VECTOR, "Position"))); } },
  "BasePart.Orientation": { of: ["CFrame"], get(i) { return vec3(...m.orientation(this.stage.frame(i))); }, set(i, v) { this.stage.place(i, m.moved(m.fromOrientation(need(v, T.VECTOR, "Orientation")), this.stage.frame(i))); } },
  "BasePart.Rotation": { of: ["CFrame"], get(i) { return vec3(...m.orientation(this.stage.frame(i))); }, set(i, v) { this.stage.place(i, m.moved(m.fromOrientation(need(v, T.VECTOR, "Rotation")), this.stage.frame(i))); } },
  "BasePart.BrickColor": { of: ["Color3uint8"], get(i) { return new Val(T.BRICK, this.api.nearest((i.p.Color3uint8 ?? [163, 162, 165]).map((c) => c / 255))); }, set(i, v) { this.set(i, "Color", colour(this.api.brick(need(v, T.BRICK, "BrickColor")))); } },
  "BasePart.brickColor": { of: ["Color3uint8"], get(i) { return this.get(i, "BrickColor"); }, set(i, v) { this.set(i, "BrickColor", v); } },
  "BasePart.AssemblyLinearVelocity": speed("Velocity"), "BasePart.Velocity": speed("Velocity"), "BasePart.AssemblyAngularVelocity": speed("RotVelocity"), "BasePart.RotVelocity": speed("RotVelocity"),
  "BasePart.Mass": { of: ["size"], get: massOf }, "BasePart.AssemblyMass": { get(i) { let n = 0; for (const p of this.stage.assembly(i)) n += massOf(p); return n; } },
  "BasePart.AssemblyRootPart": refs(function (i) { return this.stage.root(i); }), "BasePart.AssemblyCenterOfMass": { get(i) { return vec3(...this.stage.frame(i).slice(0, 3)); } }, "BasePart.CenterOfMass": { get() { return vec3(0, 0, 0); } },
  "BasePart.ExtentsCFrame": partCFrame, "BasePart.ExtentsSize": { of: ["size"], get(i) { return vec3(...(i.p.size ?? [0, 0, 0])); } }, "BasePart.ReceiveAge": { get() { return 0; } }, "BasePart.ResizeIncrement": { get() { return 1; } },
  "Attachment.WorldCFrame": { of: ["CFrame"], get(i) { return cf(placeOf(this, i)); }, set(i, v) { const base = i.parent ? placeOf(this, { p: {}, parent: i.parent }) : m.ONE; this.put(i, "CFrame", m.mul(m.inverse(base), need(v, T.CFRAME, "WorldCFrame"))); } },
  "Attachment.WorldPosition": { of: ["CFrame"], get(i) { return vec3(...placeOf(this, i).slice(0, 3)); }, set(i, v) { this.set(i, "WorldCFrame", cf(m.moved(placeOf(this, i), need(v, T.VECTOR, "WorldPosition")))); } },
  "Attachment.WorldOrientation": { of: ["CFrame"], get(i) { return vec3(...m.orientation(placeOf(this, i))); } }, "Attachment.WorldAxis": { of: ["CFrame"], get(i) { const f = placeOf(this, i); return vec3(f[3], f[6], f[9]); } }, "Attachment.WorldSecondaryAxis": { of: ["CFrame"], get(i) { const f = placeOf(this, i); return vec3(f[4], f[7], f[10]); } },
  "Attachment.Position": { of: ["CFrame"], get(i) { return vec3(...(i.p.CFrame ?? m.ONE).slice(0, 3)); }, set(i, v) { this.put(i, "CFrame", m.moved(i.p.CFrame ?? m.ONE, need(v, T.VECTOR, "Position"))); } },
  "Attachment.Orientation": { of: ["CFrame"], get(i) { return vec3(...m.orientation(i.p.CFrame ?? m.ONE)); }, set(i, v) { this.put(i, "CFrame", m.moved(m.fromOrientation(need(v, T.VECTOR, "Orientation")), i.p.CFrame ?? m.ONE)); } },
  "Attachment.Rotation": { of: ["CFrame"], get(i) { return this.get(i, "Orientation"); }, set(i, v) { this.set(i, "Orientation", v); } },
  "Attachment.Axis": { of: ["CFrame"], get(i) { const f = i.p.CFrame ?? m.ONE; return vec3(f[3], f[6], f[9]); } }, "Attachment.SecondaryAxis": { of: ["CFrame"], get(i) { const f = i.p.CFrame ?? m.ONE; return vec3(f[4], f[7], f[10]); } },
  "Bone.TransformedCFrame": { of: ["CFrame", "Transform"], get(i) { return cf(m.mul(i.p.CFrame ?? m.ONE, i.p.Transform ?? m.ONE)); } }, "Bone.TransformedWorldCFrame": { of: ["CFrame", "Transform"], get(i) { return cf(placeOf(this, i, true)); } },
  "Model.WorldPivot": { of: ["CFrame"], get(i) { return cf(pivotOf(this, i)); }, set(i, v) { i.pivot = need(v, T.CFRAME, "WorldPivot"); } },
  // ---- joints ----
  "JointInstance.Active": { get(i) { return Boolean(i.p.Part0 && i.p.Part1); } }, "JointInstance.part1": same("Part1"),
  "Motor.CurrentAngle": { get(i) { return i.turning?.at ?? 0; }, set(i, v) { (i.turning ??= { at: 0, to: 0 }).at = Number(v) || 0; this.stage.turned(i); } },
  "Motor.DesiredAngle": { get(i) { return i.turning?.to ?? i.p.DesiredAngle ?? 0; }, set(i, v) { (i.turning ??= { at: 0, to: 0 }).to = Number(v) || 0; } },
  // ---- characters and players ----
  "Humanoid.MoveDirection": { get(i) { return vec3(...(this.stage.moving(i) ?? [0, 0, 0])); } }, "Humanoid.FloorMaterial": { get(i) { return this.api.enum("Material", this.stage.floor?.(i) ?? 1792); } },
  "Humanoid.RootPart": refs(function (i) { return this.named(i.parent ?? i, "HumanoidRootPart"); }), "Humanoid.Torso": refs(function (i) { return this.named(i.parent ?? i, "HumanoidRootPart"); }), "Humanoid.SeatPart": refs(function (i) { return this.stage.seat?.(i); }),
  "Humanoid.Jump": { get(i) { return this.stage.jumping?.(i) ?? false; }, set(i, v) { if (v) this.stage.jump(i); } }, "Humanoid.maxHealth": same("MaxHealth"),
  "Humanoid.Sit": { of: ["Sit"], get(i) { return i.p.Sit === true || Boolean(this.stage.seat?.(i)); }, set(i, v) { this.put(i, "Sit", v === true, false); if (v === false) this.stage.stand?.(i); } },
  "Players.LocalPlayer": refs(function () { return this.player(); }), "Players.localPlayer": refs(function () { return this.player(); }), "Players.NumPlayers": { get(i) { let n = 0; for (const c of i.children ?? []) if (c.className === "Player") n++; return n; } }, "Players.numPlayers": { get(i) { return this.get(i, "NumPlayers"); } },
  "Players.MaxPlayers": { get(i) { return i.p.MaxPlayers ?? i.p.MaxPlayersInternal ?? 12; } },
  "Player.Team": { of: ["TeamColor", "Neutral"], get(i) { if (i.p.Neutral !== false) return null; for (const t of this.world.services.get("Teams")?.children ?? []) if (t.p.TeamColor === i.p.TeamColor) return t; return null; }, set() {} },
  "Player.LocaleId": { get() { return navigator.language.toLowerCase(); } }, "Player.DisplayName": { of: ["DisplayName"], get(i) { return i.p.DisplayName || i.p.Name; }, set(i, v) { this.put(i, "DisplayName", String(v), ""); } },
  // ---- the game ----
  "DataModel.PlaceId": { get() { return this.stage.placeId; } }, "DataModel.GameId": { get() { return this.stage.placeId; } }, "DataModel.JobId": { get() { return this.stage.jobId ?? "00000000-0000-0000-0000-000000000001"; } }, "DataModel.PlaceVersion": { get() { return 1; } }, "DataModel.CreatorId": { get() { return 1; } },
  "DataModel.Workspace": refs(function () { return this.world.workspace; }), "DataModel.workspace": refs(function () { return this.world.workspace; }), "DataModel.lighting": refs(function () { return this.service("Lighting"); }), "DataModel.RunService": refs(function () { return this.service("RunService"); }), "DataModel.PrivateServerId": { get() { return ""; } }, "DataModel.PrivateServerOwnerId": { get() { return 0; } },
  "Workspace.CurrentCamera": { of: ["CurrentCamera"], get() { return this.stage.cameraInstance(); }, set() {} }, "Workspace.Terrain": refs(function (i) { return this.childOf(i, "Terrain"); }), "Workspace.DistributedGameTime": { get() { return this.stage.serverTime(); } },
  // (Only the workspace's own camera is the player's view; others are for ViewportFrames, or for nothing.)
  "Camera.CFrame": { of: ["CFrame"], get(i) { return cf(i === this.stage.cameraInstance() ? this.stage.camera.cf : i.p.CFrame ?? m.ONE); }, set(i, v) { const c = need(v, T.CFRAME, "CFrame"); if (i === this.stage.cameraInstance()) this.stage.camera.aim(c); else this.put(i, "CFrame", [...c]); } }, "Camera.CoordinateFrame": { of: ["CFrame"], get(i) { return this.get(i, "CFrame"); }, set(i, v) { this.set(i, "CFrame", v); } },
  "Camera.FieldOfView": { of: ["FieldOfView"], get(i) { return i === this.stage.cameraInstance() ? this.stage.camera.fov : i.p.FieldOfView ?? 70; },
    set(i, v) { const n = Number(v); if (!Number.isFinite(n)) return; const f = Math.max(1, Math.min(120, n)); if (i !== this.stage.cameraInstance()) this.put(i, "FieldOfView", f); else if (this.stage.camera.fov !== f) { this.stage.camera.fov = f; this.stage.told(i, "FieldOfView"); } } },
  "Camera.Focus": { of: ["Focus"], get(i) { return cf(i === this.stage.cameraInstance() ? this.stage.camera.focus : i.p.Focus ?? m.ONE); }, set(i, v) { const c = need(v, T.CFRAME, "Focus"); if (i === this.stage.cameraInstance()) this.stage.camera.focus = c; else this.put(i, "Focus", [...c]); } }, "Camera.ViewportSize": { of: ["ViewportSize"], get() { return vec2(innerWidth, innerHeight); } }, "Camera.NearPlaneZ": { get() { return -0.5; } },
  "Lighting.ClockTime": { of: ["TimeOfDay"], get(i) { const [h, n, s] = String(i.p.TimeOfDay ?? "14:00:00").split(":").map(Number); return h + (n || 0) / 60 + (s || 0) / 3600; }, set(i, v) { const all = Math.round((((Number(v) % 24) + 24) % 24) * 3600), two = (n) => String(n).padStart(2, "0"); this.put(i, "TimeOfDay", `${two(Math.floor(all / 3600))}:${two(Math.floor(all / 60) % 60)}:${two(all % 60)}`); } },
  // ---- menus ----
  "GuiBase2d.AbsolutePosition": { get(i) { const b = this.stage.gui.box(i); return vec2(b.x, b.y); } }, "GuiBase2d.AbsoluteSize": { get(i) { const b = this.stage.gui.box(i); return vec2(b.w, b.h); } }, "GuiBase2d.AbsoluteRotation": { get(i) { return this.stage.gui.box(i).r ?? 0; } },
  "ScrollingFrame.AbsoluteCanvasSize": { get(i) { const b = this.stage.gui.canvas(i); return vec2(b.w, b.h); } }, "ScrollingFrame.AbsoluteWindowSize": { get(i) { const b = this.stage.gui.canvas(i); return vec2(b.ww, b.wh); } }, "ScrollingFrame.MaxCanvasPosition": { get(i) { return vec2(...this.stage.gui.most(i)); } }, "ScrollingFrame.CanvasPosition": { of: ["CanvasPosition"], get(i) { return vec2(...(i.p.CanvasPosition ?? [0, 0])); }, set(i, v) { this.stage.gui.scroll(i, need(v, T.VECTOR2, "CanvasPosition")); } },
  "UIGridStyleLayout.AbsoluteContentSize": { get(i) { return vec2(...this.stage.gui.content(i)); } }, "UIGridLayout.AbsoluteCellCount": { get(i) { return vec2(...this.stage.gui.cells(i)); } }, "UIGridLayout.AbsoluteCellSize": { get(i) { return vec2(...this.stage.gui.cell(i)); } },
  "GuiObject.BackgroundColor": brickOf("BackgroundColor3", "BackgroundColor3"), "GuiObject.BorderColor": brickOf("BorderColor3", "BorderColor3"), "GuiObject.GuiState": { get(i) { return this.api.enum("GuiState", this.stage.gui.state(i)); } },
  "GuiObject.Transparency": { of: ["BackgroundTransparency"], get(i) { return i.p.BackgroundTransparency ?? 0; }, set(i, v) { for (const n of ["BackgroundTransparency", "TextTransparency", "ImageTransparency"]) if (this.prop(i, n)) this.set(i, n, v); } },
  "ScreenGui.IgnoreGuiInset": { of: ["ScreenInsets"], get(i) { return (i.p.ScreenInsets ?? 2) !== 2; }, set(i, v) { this.put(i, "ScreenInsets", v ? 1 : 2, 2); } },
  ...Object.fromEntries(["TextLabel", "TextButton", "TextBox"].flatMap((c) => [
    [`${c}.Font`, { of: ["FontFace"], get(i, p) { return this.api.enum("Font", enumOf(this.get(i, "FontFace").v)); }, set(i, v, p) { this.put(i, "FontFace", fontOf(p.in(v, this.api))); } }],
    [`${c}.FontSize`, { of: ["TextSize"], get(i) { return this.api.enum("FontSize", 0); }, set(i, v) { const n = [8, 9, 10, 11, 12, 14, 18, 24, 36, 48, 28, 32, 42, 60, 96][v?.v]; if (n) this.put(i, "TextSize", n); } }],
    [`${c}.TextColor`, brickOf("TextColor3", "TextColor3")], [`${c}.TextWrap`, same("TextWrapped")],
    [`${c}.TextBounds`, { get(i) { return vec2(...this.stage.gui.textSize(i)); } }], [`${c}.TextFits`, { get(i) { return this.stage.gui.textFits(i); } }], [`${c}.ContentText`, { of: ["Text"], get(i) { const t = i.p.Text ?? ""; return i.p.RichText ? t.replace(/<[^>]*>/g, "") : t; } }], [`${c}.LocalizedText`, { of: ["Text"], get(i) { return i.p.Text ?? ""; } }],
  ])),
  // ---- sound ----
  "Sound.IsPlaying": { of: ["PlayingReplicator"], get(i) { return i.p.PlayingReplicator === true; } }, "Sound.isPlaying": { of: ["PlayingReplicator"], get(i) { return i.p.PlayingReplicator === true; } }, "Sound.Playing": { of: ["PlayingReplicator"], get(i) { return i.p.PlayingReplicator === true; }, set(i, v) { this.stage.sound?.(i, v ? "Resume" : "Pause"); this.put(i, "PlayingReplicator", v === true, false); } },
  "Sound.PlaybackSpeed": { of: ["Pitch"], get(i) { return i.p.Pitch ?? 1; }, set(i, v) { this.put(i, "Pitch", Number(v) || 0, 1); } }, "Sound.IsLoaded": { get(i) { return this.stage.soundInfo(i).loaded; } }, "Sound.TimeLength": { get(i) { return this.stage.soundInfo?.(i)?.length ?? 0; } }, "Sound.PlaybackLoudness": { get(i) { return this.stage.soundInfo?.(i)?.loudness ?? 0; } },
  "Sound.TimePosition": { get(i) { return this.stage.soundInfo?.(i)?.at ?? i.p.TimePositionReplicator ?? 0; }, set(i, v) { this.put(i, "TimePositionReplicator", Number(v) || 0, 0); this.stage.sound?.(i, "Seek"); } }, "Sound.IsPaused": { get(i) { return !i.p.PlayingReplicator; } },
  // ---- animation ----
  "AnimationTrack.IsPlaying": { get(i) { return i.track?.playing ?? false; } }, "AnimationTrack.Length": { get(i) { return i.track?.data?.length ?? 0; } }, "AnimationTrack.Speed": { get(i) { return i.track?.speed ?? 1; } }, "AnimationTrack.WeightCurrent": { get(i) { return i.track?.weight ?? 0; } }, "AnimationTrack.WeightTarget": { get(i) { return i.track?.goal ?? 0; } },
  "AnimationTrack.TimePosition": { get(i) { return i.track?.at ?? 0; }, set(i, v) { if (i.track) i.track.at = Number(v) || 0; } }, "AnimationTrack.Animation": refs((i) => i.track?.animation),
  // ---- input ----
  ...Object.fromEntries(Object.entries({ X: (s) => s.mouse.x, Y: (s) => s.mouse.y - s.gui.inset, ViewSizeX: () => innerWidth, ViewSizeY: (s) => innerHeight - s.gui.inset }).map(([n, f]) => [`Mouse.${n}`, { get() { return f(this.stage); } }])),
  "Mouse.Hit": { get(i) { return cf(this.stage.mouseHit(i).cf); } }, "Mouse.hit": { get(i) { return cf(this.stage.mouseHit(i).cf); } }, "Mouse.Target": refs(function (i) { return this.stage.mouseHit(i).part; }), "Mouse.target": refs(function (i) { return this.stage.mouseHit(i).part; }), "Mouse.TargetSurface": { get() { return this.api.enum("NormalId", 1); } },
  "Mouse.Origin": { get() { return cf(this.stage.camera.cf); } }, "Mouse.UnitRay": { get() { return null; } }, "Mouse.TargetFilter": { of: ["TargetFilter"], get(i) { return i.p.TargetFilter ? this.world.byId.get(i.p.TargetFilter) ?? null : null; }, set(i, v) { i.p.TargetFilter = v?.id ?? 0; } }, "Mouse.Icon": { of: ["Icon"], get(i) { return i.p.Icon ?? ""; }, set(i, v) { this.put(i, "Icon", String(v ?? ""), ""); this.stage.cursor?.(); } },
  "UserInputService.TouchEnabled": { get() { return this.stage.touch; } }, "UserInputService.KeyboardEnabled": { get() { return !this.stage.touch; } }, "UserInputService.MouseEnabled": { get() { return !this.stage.touch; } }, "UserInputService.GamepadEnabled": { get() { return this.stage.gamepad?.() ?? false; } }, "UserInputService.PreferredInput": { get() { return this.api.enum("PreferredInput", this.stage.touch ? 2 : 0); } },
  "UserInputService.MouseBehavior": { of: ["MouseBehavior"], get(i) { return this.api.enum("MouseBehavior", i.p.MouseBehavior ?? 0); }, set(i, v, p) { this.put(i, "MouseBehavior", p.in(v, this.api), 0); this.stage.mouseBehaviour?.(i.p.MouseBehavior); } }, "UserInputService.MouseIconEnabled": { of: ["MouseIconEnabled"], get(i) { return i.p.MouseIconEnabled ?? true; }, set(i, v) { this.put(i, "MouseIconEnabled", v === true, true); this.stage.cursor?.(); } },
  "UserInputService.OnScreenKeyboardVisible": { get() { return this.stage.touch && this.stage.gui.typing !== null; } }, "UserInputService.OnScreenKeyboardSize": { get() { return vec2(innerWidth, this.stage.touch && visualViewport ? innerHeight - visualViewport.height : 0); } }, "UserInputService.OnScreenKeyboardPosition": { get() { return vec2(0, visualViewport?.height ?? innerHeight); } },
  "GuiService.MenuIsOpen": { get() { return false; } }, "GuiService.TopbarInset": { get() { return new Val(T.RECT, this.stage.gui.topbar()); } }, "GuiService.ViewportDisplaySize": { get() { return this.api.enum("DisplaySize", this.stage.touch ? 0 : 1); } },
};
