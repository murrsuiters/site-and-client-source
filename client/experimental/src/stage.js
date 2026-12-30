// The game around the scripts: what they can ask of the picture, the player's
// character, the camera, the chat; and what they hear of it.
import { Grips } from "./handles.js";
import * as THREE from "three";
import { Val } from "./api.js";
import { descendants, under } from "./world.js";
import { matrixOf } from "./scene.js";
import { Writer } from "./wire.js";
import { touch } from "./controls.js";
import { low, phone } from "./quality.js";
import { urlOf } from "./assets.js";
import * as m from "./maths.js";
import { placeOf, boxOf } from "./computed.js";
import { Space, meets } from "./space.js";
import { Animations } from "./animate.js";

export const cframeOf = (k) => { const e = k.elements; return [e[12], e[13], e[14], e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]]; };
const STATE = { Jumping: 3, Swimming: 4, Freefall: 5, Landed: 7, Running: 8, Climbing: 12, Seated: 13, PlatformStanding: 14, Dead: 15, Physics: 16 };
const STATE_EVENT = { 3: "Jumping", 5: "FreeFalling", 0: "FallingDown", 1: "Ragdoll", 2: "GettingUp", 14: "PlatformStanding", 4: "Swimming" };

export class Stage {
  /** g: what main.js made: world, api, parts, rigs, rigOf, links, colliders, walker, controls, three (the camera), moved(part), connection(), placeId */
  constructor(g) {
    Object.assign(this, g);
    this.touch = touch; this.platform = /iPhone|iPad/.test(navigator.userAgent) ? 2 : /Android/.test(navigator.userAgent) ? 3 : /Mac/.test(navigator.userAgent) ? 1 : 0;
    this.mouse = { x: innerWidth / 2, y: innerHeight / 2 }; this.me = null; this.ready = false;
    this.camera = { cf: [...m.ONE], focus: [...m.ONE], fov: 70, aim: (c) => { this.camera.cf = [...c]; this.camera.aimed = true; this.told(this.cameraInstance(), "CFrame"); }, glide: (to, time) => { this.camera.way = { from: this.camera.cf, to, time, at: 0 }; } };
    this.state = STATE.Running; this.timers = []; this.touches = new Map(); this.watch = new Set(); // parts whose Touched a script listens to
    this.goal = null; // Humanoid:MoveTo
    this.grips = new Grips(this);
    this.options = { volume: 0.6, sensitivity: 1, view: phone && !low ? 900 : 2500, viewLow: 500, shadows: true, lampShadows: true, glow: true, shiftLock: true, ...JSON.parse(localStorage.getItem("lite-options") ?? "{}") };
    if (!this.options.v) { this.options.glow = true; this.options.v = 1; } // (it was off for everyone at first, by mistake, and is kept with the other settings)
    this.clockGap = 0; this.loud = /[?&]log/.test(location.search);
  }
  get three() { return this.view3; }
  get jobId() { return this.job ?? ""; }
  send(packet) { this.connection()?.game(packet); }
  sendRaw(i, className, name, bytes) {
    const event = this.scripts.schema.eventId.get(`${className}.${name}`);
    if (event && i && !i.own && !i.gone) this.send(new Writer(64).u8(0xf1, 0x19, 1).u32(i.id).u16(event.id).u8(...bytes, 0).done());
  }
  /** The one parent a client may set: a tool's of its own (its property number comes after all the others). */
  sendParent(i, to) { if (i.own || to.own) return; this.send(new Writer(20).u8(0xf1, 0x93, 1).u32(i.id).u16(this.scripts.schema.properties.length).u8(0, 1).u32(to.id).u8(0).done()); }
  mouseBehaviour(v) { this.controls.scriptLock = v; this.controls.holdMouse(); }
  moveVector() { const [x, z] = this.controls.wanted(), l = Math.max(1, Math.hypot(x, z)); return [x / l, 0, z / l]; }
  /** Once the scripts exist. */
  meet(scripts, gui, core) {
    this.scripts = scripts; this.gui = gui; this.core = core;
    this.space = new Space(scripts, this.colliders, this.rigs, (part) => this.frame(part));
    this.animations = new Animations(scripts, {
      mine: (a) => a.parent?.parent === this.character() && this.character() !== null,
      rig: (a) => this.rigFor(a), send: (a, bytes) => this.sendRaw(a, "Animator", "OnCombinedUpdate", bytes),
    });
  }
  /** A script set a motor's angle: its character is posed anew. */
  turned(joint) { const part = this.world.byId.get(joint.p.Part1), rig = this.rigOf.get(part); if (rig) rig.stale = true; }
  told(i, name) { if (i?.listen) this.scripts.moved(i, name); }
  url(content) { return urlOf(content); }
  // ---- places ----
  frame(part) { const r = this.rigOf.get(part)?.frames.get(part); return r ? cframeOf(r) : part.p.CFrame ?? m.ONE; }
  /** Puts a part somewhere, with what hangs on it. */
  place(part, to) {
    if (this.loose.place(part, to)) { part.p.CFrame = to; this.told(part, "CFrame"); this.told(part, "Position"); return; }
    const rig = this.rigOf.get(part);
    if (rig) {
      const base = part === rig.root ? to : m.mul(to, m.mul(m.inverse(this.frame(part)), this.frame(rig.root)));
      if (rig.mine) { this.walker.teleport(base); } else { rig.set(matrixOf(base)); for (const o of rig.frames.keys()) this.parts.move(o); }
      this.told(part, "CFrame"); this.told(part, "Position");
      return;
    }
    const was = part.p.CFrame;
    if (was && m.length(m.sub(was, to)) < 1e-6 && was.every((v, i) => Math.abs(v - to[i]) < 1e-6)) return;
    const others = !this.links.of.has(part.id) ? null : part.p.Anchored ? this.links.hanging(part, (o) => this.rigOf.has(o)) : [...this.links.assembly(part)].filter((o) => o !== part && !this.rigOf.has(o)), way = others?.length && was ? m.mul(to, m.inverse(was)) : null;
    this.world.put(part, "CFrame", to);
    if (way) for (const o of others) this.world.put(o, "CFrame", m.mul(way, o.p.CFrame));
  }
  placeOf(i) { return i.p.size ? this.frame(i) : placeOf(this.scripts, i, true); }
  assembly(part) { return this.links.assembly(part); }
  joints(part) { return this.links.of.get(part.id) ?? []; }
  root(part) { const rig = this.rigOf.get(part); if (rig) return rig.root; if (!this.links.of.has(part.id)) return part; let best = part; for (const p of this.links.assembly(part)) if (p.p.Anchored || p.id < best.id) { best = p; if (p.p.Anchored) break; } return best; }
  velocity(i, key) { const own = this.loose.velocity(i, key); if (own) return own; const rig = this.rigOf.get(i); if (!rig || key !== "Velocity") return null; return rig.mine ? this.walker.v.toArray() : rig.goal?.v.toArray() ?? null; }
  push(i, key, v) { if (this.loose.fling(i, key, v)) return true; const rig = this.rigOf.get(i); if (!rig?.mine || key !== "Velocity") return false; this.walker.v.fromArray(v); if (v[1] > 1) { this.walker.ground = false; this.walker.sinceGround = 1; } return true; }
  ray(x, y) {
    const k = Math.tan((this.camera.fov * Math.PI) / 360) / (innerHeight / 2), way = m.unit(m.turn(this.camera.cf, [(x - innerWidth / 2) * k, -(y - innerHeight / 2) * k, -1]));
    return { from: this.camera.cf.slice(0, 3), way };
  }
  mouseHit(mouse) {
    const ignore = mouse.p.TargetFilter ? this.world.byId.get(mouse.p.TargetFilter) : null, key = `${this.frameNo}|${this.mouse.x}|${this.mouse.y}|${ignore?.id}`;
    if (this.hitKey === key) return this.hit;
    const { from, way } = this.ray(this.mouse.x, this.mouse.y), hit = this.space.cast(from, way, 10000, this.space.filter(false, [this.character(), ignore].filter(Boolean), false)), at = m.add(from, m.times(way, hit?.distance ?? 10000));
    this.hitKey = key;
    return (this.hit = { cf: m.lookAt(at, m.add(at, way)), part: hit?.part ?? null });
  }
  // ---- players ----
  player() { const id = this.me?.userId; for (const c of this.world.services.get("Players")?.children ?? []) if (c.className === "Player" && c.p.UserId === id) return c; return null; }
  players() { return [...(this.world.services.get("Players")?.children ?? [])].filter((c) => c.className === "Player"); }
  character() { return this.scripts.character(); }
  playerGui() { return this.scripts.childOf(this.scripts.player(), "PlayerGui"); }
  humanoid() { return this.me?.humanoid ?? null; }
  ping() { return this.connection()?.ping ?? 0; }
  epoch() { return Date.now() / 1000 + this.clockGap; }
  serverTime() { return performance.now() / 1000; }
  // ---- your character ----
  moving(h) { if (h === this.humanoid()) { const w = this.want; return [w?.x ?? 0, w?.y ?? 0, w?.z ?? 0]; } const rig = this.rigs.get(this.scripts.named(h.parent ?? h, "HumanoidRootPart")), v = rig?.goal?.v; return v && Math.hypot(v.x, v.z) > 0.5 ? m.unit([v.x, 0, v.z]) : [0, 0, 0]; }
  floor(h) { return h === this.humanoid() && this.walker.ground ? this.walker.on?.p?.Material ?? 256 : 1792; }
  seat(h) { const root = this.scripts.named(h.parent ?? h, "HumanoidRootPart"), held = this.rigs.get(root)?.held; return held && /^(Vehicle)?Seat$/.test(held.from.className) ? held.from : null; }
  jumping() { return this.state === STATE.Jumping; }
  jump(h) { if (h === this.humanoid()) this.controls.jumpTapped = true; }
  stand() { this.leaveSeat(); }
  /** Off the seat: the joint goes here at once; the server lets go when it hears of the jump. */
  leaveSeat() { const held = this.me?.rig?.held; if (held?.joint.p.Name !== "SeatWeld") return; this.walker.v.y = this.walker.stats.jump; this.world.drop(held.joint); this.jumped = performance.now(); }
  stateOf(h) { return h === this.humanoid() ? this.state : (h.p.Health_XML ?? 100) <= 0 ? STATE.Dead : this.seat(h) ? STATE.Seated : STATE.Running; }
  humanoidState(h, to) { if (h !== this.humanoid()) return; if (to === STATE.Jumping) this.controls.jumpTapped = true; else if (to === STATE.Dead) this.scripts.set(h, "Health", 0); else this.forced = to === STATE.Running || to === 2 || to === 18 ? null : to; }
  setState(to, speed) {
    const h = this.humanoid();
    if (!h) return;
    const s = this.scripts, e = (v) => s.api.enum("HumanoidStateType", v);
    if (to !== this.state) {
      const was = this.state; this.state = to;
      s.fire(h, "StateChanged", [e(was), e(to)]);
      if (STATE_EVENT[was]) s.fire(h, STATE_EVENT[was], [was === 4 ? 0 : false]);
      if (was === STATE.Seated) s.fire(h, "Seated", [false, null]);
      if (to === STATE.Seated) s.fire(h, "Seated", [true, this.seat(h)]); else if (to === STATE.Dead) s.fire(h, "Died", []); else if (STATE_EVENT[to]) s.fire(h, STATE_EVENT[to], [to === 4 ? speed : true]);
      this.runSpeed = -1; this.climbSpeed = undefined; this.swimSpeed = speed;
    }
    if (to === STATE.Running && Math.abs(speed - (this.runSpeed ?? -1)) > 0.5) { this.runSpeed = speed; s.fire(h, "Running", [speed]); }
    if (to === STATE.Swimming && Math.abs(speed - (this.swimSpeed ?? 0)) > 0.5) { this.swimSpeed = speed; s.fire(h, "Swimming", [speed]); }
    if (to === STATE.Climbing && Math.abs(speed - (this.climbSpeed ?? 1e9)) > 0.5) { this.climbSpeed = speed; s.fire(h, "Climbing", [speed]); }
  }
  /** Player:Move and Humanoid:Move. */
  walk(way, camera) { this.controls.pushed = m.length(way) > 1e-3 ? { way, camera } : null; this.goal = null; }
  walkTo(h, to, part) { if (h !== this.humanoid()) return; this.goal = { to, part: part?.className ? part : null, until: performance.now() + 8000 }; this.world.put(h, "WalkToPoint", to); }
  /** Where Humanoid:MoveTo wants to go, over what the player asks for. */
  steer(out) {
    const g = this.goal;
    if (!g) return;
    if (out.lengthSq() > 0.01) { this.goal = null; return; }
    const to = g.part ? m.point(this.frame(g.part), g.to) : g.to, dx = to[0] - this.walker.p.x, dz = to[2] - this.walker.p.z, l = Math.hypot(dx, dz), over = performance.now() > g.until;
    if (l < 1 || over) { this.goal = null; this.scripts.fire(this.humanoid(), "MoveToFinished", [!over]); return; }
    out.set(dx / l, 0, dz / l);
  }
  reset() { const h = this.humanoid(); if (h) this.scripts.set(h, "Health", 0); }
  tools() { return [...(this.character()?.children ?? [])].filter((c) => c.className === "Tool"); }
  /** Takes a tool in hand (null: puts it away). The server is told of its new parent. */
  equip(tool) {
    const body = this.character(), pack = this.scripts.childOf(this.scripts.player(), "Backpack");
    if (!body || !pack) return;
    for (const t of this.tools()) if (t !== tool) { this.scripts.fire(t, "Unequipped", []); this.reparent(t, pack); }
    if (tool && tool.parent !== body) { this.reparent(tool, body); this.scripts.fire(tool, "Equipped", [this.scripts.mouseOf()]); }
  }
  reparent(t, to) { this.world.move(t, to); if (!t.own) this.sendParent(t, to); }
  activate(tool) { this.scripts.fire(tool, "Activated", []); this.scripts.send(tool, "Tool", "Activated", []); }
  // ---- clicks on the world ----
  press(x, y) {
    const tool = this.tools()[0];
    if (tool && tool.p.Enabled !== false && !tool.p.ManualActivationOnly) { this.pressed = tool; this.activate(tool); return; }
    const d = this.detector(x, y);
    if (d) { this.scripts.fire(d, "MouseClick", [this.scripts.player()]); this.scripts.send(d, "ClickDetector", "MouseActionReplicated", [this.scripts.player(), 0]); }
  }
  release() { if (this.pressed && !this.pressed.gone) { this.scripts.fire(this.pressed, "Deactivated", []); this.scripts.send(this.pressed, "Tool", "Deactivated", []); } this.pressed = null; }
  detector(x, y) {
    const { from, way } = this.ray(x, y), hit = this.space.cast(from, way, 1000, this.space.filter(false, [this.character()].filter(Boolean), false));
    for (let e = hit?.part; e && e !== this.world.workspace; e = e.parent) { const d = this.scripts.childOf(e, "ClickDetector"); if (d) return m.length(m.sub(m.add(from, m.times(way, hit.distance)), this.walker.p.toArray())) <= (this.gui.v(d, "MaxActivationDistance") ?? 32) ? d : null; }
    return null;
  }
  /** The mouse rests here: what it is over in the world. */
  pointer(taker) {
    const now = performance.now();
    if (now - (this.pointedAt ?? 0) < 60) return;
    this.pointedAt = now;
    const d = taker || !this.ready ? null : this.detector(this.mouse.x, this.mouse.y), was = this.over, me = this.scripts.player();
    if (d !== was) { this.over = d; if (was && !was.gone) { this.scripts.fire(was, "MouseHoverLeave", [me]); this.scripts.send(was, "ClickDetector", "MouseActionReplicated", [me, 2]); } if (d) { this.scripts.fire(d, "MouseHoverEnter", [me]); this.scripts.send(d, "ClickDetector", "MouseActionReplicated", [me, 1]); } }
    this.cursor(taker);
  }
  cursor(taker = null) {
    const icon = this.scripts.mouse?.p.Icon, uis = this.world.services.get("UserInputService"), want = uis?.p.MouseIconEnabled === false ? "none" : (this.over && !taker) || (taker && this.gui.isButton(taker)) ? "pointer" : icon && urlOf(icon) ? `url("${urlOf(icon)}") 32 32, auto` : "";
    if (this.view.style.cursor !== want) this.view.style.cursor = want;
  }
  // ---- proximity prompts ----
  prompts(now) {
    if (now - (this.promptsAt ?? 0) > 250) {
      this.promptsAt = now;
      this.allPrompts ??= new Set([...descendants(this.world.workspace)].filter((i) => i.className === "ProximityPrompt"));
      const near = [];
      for (const i of this.allPrompts) {
        if (i.gone) { this.allPrompts.delete(i); continue; }
        if (i.p.Enabled === false || !i.parent || !under(i, this.world.workspace)) continue;
        const at = i.parent.p.size || i.parent.className === "Attachment" ? this.placeOf(i.parent) : [...m.at(boxOf(this.scripts, i.parent).centre)], d = m.length(m.sub(at, this.walker.p.toArray()));
        if (d <= (this.gui.v(i, "MaxActivationDistance") ?? 10)) near.push([d, i, at]);
      }
      near.sort((a, b) => a[0] - b[0]);
      const keys = new Set(), shown = [];
      for (const [, i, at] of near) { const alone = (this.gui.v(i, "Exclusivity") ?? 0) === 0, key = alone ? "one" : this.gui.v(i, "KeyboardKeyCode") ?? 101; if (keys.has(key)) continue; keys.add(key); shown.push([i, at]); }
      const was = this.promptList ?? [], s = this.scripts, type = s.api.enum("ProximityPromptInputType", touch ? 2 : 0), service = s.service("ProximityPromptService");
      for (const [i] of was) if (!shown.some(([o]) => o === i)) { if (i.holding) this.prompt(i, false); s.fire(i, "PromptHidden", []); s.fire(service, "PromptHidden", [i]); }
      for (const [i] of shown) if (!was.some(([o]) => o === i)) { s.fire(i, "PromptShown", [type]); s.fire(service, "PromptShown", [i, type]); }
      this.promptList = shown;
    }
    const list = [];
    for (const [i, at] of this.promptList ?? []) {
      if (i.holding) { const t = (now - i.holding) / 1000, need = this.gui.v(i, "HoldDuration") ?? 0; if (t >= need) this.trigger(i); }
      if ((this.gui.v(i, "Style") ?? 0) === 1) continue; // (the game draws its own)
      const p = m.point(m.inverse(this.camera.cf), at), k = innerHeight / 2 / Math.tan((this.camera.fov * Math.PI) / 360);
      if (p[2] > -0.3) continue;
      const o = this.gui.v(i, "UIOffset") ?? [0, 0];
      list.push({ i, x: innerWidth / 2 - (p[0] / p[2]) * k + o[0], y: innerHeight / 2 + (p[1] / p[2]) * k + o[1], held: i.holding ? Math.min(1, (now - i.holding) / 1000 / Math.max(0.01, this.gui.v(i, "HoldDuration") ?? 0)) : 0 });
    }
    this.core.prompts(list);
  }
  promptKey(key, down) { for (const [i] of this.promptList ?? []) if ((this.gui.v(i, "KeyboardKeyCode") ?? 101) === key || (this.gui.v(i, "GamepadKeyCode") ?? 1000) === key) this.prompt(i, down); }
  prompt(i, down) {
    const s = this.scripts, me = s.player(), tell = (local, event) => { s.fire(i, local, [me]); s.fire(s.service("ProximityPromptService"), /^Prompt/.test(local) ? local : `Prompt${local}`, [i, me]); s.send(i, "ProximityPrompt", event, [me]); };
    if (down && !i.holding && !i.triggered) { if ((this.gui.v(i, "HoldDuration") ?? 0) > 0) { i.holding = performance.now(); tell("PromptButtonHoldBegan", "ButtonHoldBeganActionReplicated"); } else this.trigger(i); }
    else if (!down) { if (i.holding) { i.holding = 0; tell("PromptButtonHoldEnded", "ButtonHoldEndedActionReplicated"); } if (i.triggered) { i.triggered = false; tell("TriggerEnded", "TriggerEndedActionReplicated"); } }
  }
  trigger(i) { const s = this.scripts, me = s.player(); if (i.holding) { i.holding = 0; s.fire(i, "PromptButtonHoldEnded", [me]); } i.triggered = true; s.fire(i, "Triggered", [me]); s.fire(s.service("ProximityPromptService"), "PromptTriggered", [i, me]); s.send(i, "ProximityPrompt", "TriggeredActionReplicated", [me]); }
  // ---- Touched, for the parts scripts here listen to ----
  listening(i, event, on) {
    if (event === "Touched" || event === "TouchEnded") { if (on) this.watch.add(i); else if (!i.listen?.has("Touched") && !i.listen?.has("TouchEnded")) this.watch.delete(i); }
    else if (event[0] === "~" || event === "Changed") this.gui.listening(i, event, on);
  }
  touching(now) {
    if (!this.watch.size || now - (this.touchedAt ?? 0) < 50) return;
    this.touchedAt = now;
    const mine = this.me?.rig ? [...this.me.rig.frames.keys()].filter((p) => p.p.size) : [], frames = new Map(), f = (p) => { let v = frames.get(p); if (!v) frames.set(p, (v = this.frame(p))); return v; };
    for (const i of this.watch) {
      if (i.gone || !i.listen) { this.watch.delete(i); this.touches.delete(i); continue; }
      let now2 = new Set();
      if (i.p.size && i.p.CanTouch !== false && under(i, this.world.workspace)) {
        if (this.me?.rig?.frames.has(i)) now2 = new Set(this.space.box(f(i), i.p.size.map((v) => v + 0.05), (o) => !this.me.rig.frames.has(o) && o.p.CanTouch !== false, 24));
        else if (mine.length && m.length(m.sub(f(i), f(mine[0]))) < m.length(i.p.size) / 2 + 12) for (const o of mine) if (meets(f(i), i.p.size.map((v) => v + 0.05), f(o), o.p.size)) now2.add(o);
      }
      const was = this.touches.get(i);
      if (was) for (const o of was) if (!now2.has(o)) this.scripts.fire(i, "TouchEnded", [o]);
      for (const o of now2) if (!was?.has(o)) this.scripts.fire(i, "Touched", [o]);
      if (now2.size) this.touches.set(i, now2); else this.touches.delete(i);
    }
  }
  // ---- animations ----
  loadAnimation(a, animation) { return this.animations.load(a, animation); }
  tracks(i) { return this.animations.tracks(i); }
  registerAnimation(s) { return this.animations.register(s); }
  async keyframes() { throw new Error("not available here"); }
  /** The rig an Animator moves: a character's, or one made for a model that isn't one. */
  rigFor(a) {
    const model = a.parent?.className === "Humanoid" || a.parent?.className === "AnimationController" ? a.parent.parent : a.parent;
    if (a.rig && !a.rig.root.gone && this.rigs.get(a.rig.root) === a.rig) return a.rig;
    if (!model || !under(model, this.world.workspace)) return null;
    let root = this.scripts.named(model, "HumanoidRootPart") ?? this.world.byId.get(model.p.PrimaryPart);
    root ??= [...this.scripts.parts(model)].find((p) => this.links.of.has(p.id));
    if (!root?.p.CFrame) return null;
    return (a.rig = this.rigOf.get(root) ?? this.addRig(root));
  }
  emote(name) { const s = this.character(), f = s && this.scripts.named(this.scripts.named(s, "Animate") ?? s, "PlayEmote"); if (f?.className === "BindableFunction") void this.scripts.callback(f, "OnInvoke", [name]); }
  // ---- sound (sound.js) ----
  sound(i, what) { this.sounds.act(i, what); }
  soundInfo(i) { return this.sounds.info(i); }
  // ---- chat ----
  source() { for (const c of this.core.channels()) for (const s of c.children ?? []) if (s.className === "TextSource" && s.p.UserIdReplicated === this.me.userId) return s; return null; }
  sendChat(channel, text, metadata) {
    const s = this.scripts, chat = this.world.services.get("TextChatService");
    if (!text.trim()) return null;
    const source = [...(channel?.children ?? [])].find((c) => c.className === "TextSource" && c.p.UserIdReplicated === this.me.userId) ?? this.source(), id = crypto.randomUUID();
    const message = this.message({ messageId: id, text, metadata, prefixText: `${this.player()?.p.DisplayName || this.player()?.p.Name}:`, textSource: source, textChannel: channel, status: 1 });
    s.fire(chat, "SendingMessage", [message]);
    s.send(chat, "TextChatService", "ClientToServerMessageReplicateSignalV2", [text, metadata, id, source, channel]);
    return message;
  }
  chat(text) { this.core.say(text); }
  message(d) { const i = this.world.create("TextChatMessage", "TextChatMessage"); Object.assign(i.p, { MessageId: d.messageId ?? "", Text: d.text ?? "", PrefixText: d.prefixText ?? "", Metadata: d.metadata ?? "", Translation: d.translation ?? "", TextSource: d.textSource?.id ?? 0, TextChannel: d.textChannel?.id ?? 0, Status: d.status instanceof Val ? d.status.v : d.status ?? 2 }); i.stamp = Date.now(); return i; }
  /** An event of the engine's own (not a RemoteEvent). True when it is dealt with here. */
  heard(i, name, args) {
    if (name === "ServerToClientMessageReplicateSignalV2") { this.said(args[0]); return true; }
    if (/^ServerToClient|Replicat/.test(name) || (/Friend/.test(name) && this.core.heard(name, args))) return true;
    return false;
  }
  async said(d) {
    const s = this.scripts, chat = this.world.services.get("TextChatService"), message = this.message(d), from = d.textSource?.p?.UserIdReplicated ?? 0, player = this.players().find((p) => p.p.UserId === from);
    if (from && this.core.muted.has(from)) return;
    message.busy = true;
    const dress = (r) => { if (r?.className === "TextChatMessageProperties") for (const k of ["Text", "PrefixText", "Translation"]) if (r.p[k]) message.p[k] = r.p[k]; };
    dress(await s.callback(chat, "OnIncomingMessage", [message])); if (d.textChannel) dress(await s.callback(d.textChannel, "OnIncomingMessage", [message]));
    s.fire(chat, "MessageReceived", [message]); if (d.textChannel) s.fire(d.textChannel, "MessageReceived", [message]);
    if (player) s.fire(player, "Chatted", [d.text ?? "", null]);
    const shown = message.p.Text;
    if (shown) { this.core.line({ from, name: player?.p.Name ?? "", prefix: message.p.PrefixText, text: shown }); if (player) this.bubble(this.world.byId.get(player.p.Character), shown); }
    message.busy = false; if (!(message.held > 0)) s.release(message);
  }
  systemMessage(text, channel) { const message = this.message({ text, textChannel: channel }); this.scripts.fire(channel, "MessageReceived", [message]); this.scripts.fire(this.world.services.get("TextChatService"), "MessageReceived", [message]); this.core.line({ text }); }
  bubble(on, text) {
    const head = on && (on.p.size ? on : this.scripts.named(on, "Head") ?? this.scripts.named(on, "HumanoidRootPart"));
    if (!head || !(text = text.replace(/<[^>]*>/g, "").trim())) return;
    const box = document.createElement("div"); box.className = "bubble"; box.textContent = text.length > 200 ? `${text.slice(0, 200)}…` : text;
    let l = this.bubbles.get(head); if (!l) { const e = document.createElement("div"); e.className = "bubbles"; this.core.root.prepend(e); this.bubbles.set(head, (l = { e, list: [] })); }
    l.e.append(box); l.list.push({ box, until: performance.now() + 15000 }); if (l.list.length > 3) l.list.shift().box.remove();
  }
  bubbles = new Map();
  drawBubbles(now) {
    const k = innerHeight / 2 / Math.tan((this.camera.fov * Math.PI) / 360), inv = this.bubbles.size ? m.inverse(this.camera.cf) : null;
    for (const [head, l] of this.bubbles) {
      while (l.list.length && (l.list[0].until < now)) l.list.shift().box.remove();
      if (!l.list.length || head.gone) { l.e.remove(); this.bubbles.delete(head); continue; }
      const f = this.frame(head), p = m.point(inv, [f[0], f[1] + 2.2, f[2]]), z = -p[2];
      if (z < 0.5 || z > 100) { l.e.style.display = "none"; continue; }
      l.e.style.display = ""; l.e.style.transform = `translate(${Math.round(innerWidth / 2 + (p[0] / z) * k)}px, ${Math.round(innerHeight / 2 - (p[1] / z) * k)}px) translate(-50%, -100%) scale(${Math.max(0.5, Math.min(1, 40 / z)).toFixed(2)})`;
    }
  }
  // ---- the rest ----
  later(seconds, f) { this.timers.push([performance.now() + seconds * 1000, f]); }
  option(name, v) { this.options[name] = v; localStorage.setItem("lite-options", JSON.stringify(this.options)); if (name === "volume") this.sounds.volume(v); this.apply(); }
  cameraInstance() {
    const w = this.world.workspace;
    if (!w) return null;
    if (this.cam && !this.cam.gone && this.cam.parent === w) return this.cam;
    this.cam = [...(w.children ?? [])].find((c) => c.className === "Camera") ?? null;
    if (!this.cam) { this.cam = this.world.create("Camera"); this.world.move(this.cam, w); }
    this.cam.p.CameraType = 5; delete this.cam.p.FieldOfView;
    return this.cam;
  }
  /** Where the camera's subject is: your head, unless a script chose something else. */
  subject(head) {
    const s = this.world.byId.get(this.cam?.p.CameraSubject), h = this.humanoid();
    if (!s || s === h) { const o = h?.p.CameraOffset; if (o) head.add(new THREE.Vector3(...m.turn(this.me?.rig ? this.frame(this.me.rig.root) : m.ONE, o))); return; }
    const part = s.className === "Humanoid" ? this.scripts.named(s.parent ?? s, "HumanoidRootPart") : s.p.size ? s : this.world.byId.get(s.p?.PrimaryPart);
    if (part && under(part, this.world.workspace)) { const f = this.frame(part); head.set(f[0], f[1] + (s.className === "Humanoid" ? 1.5 : 0), f[2]); }
  }
  /** Once a frame. */
  tick(now) {
    this.frameNo = (this.frameNo ?? 0) + 1; this.space.turn++;
    if (this.timers.length) { const due = this.timers.filter(([t]) => t <= now); if (due.length) { this.timers = this.timers.filter(([t]) => t > now); for (const [, f] of due) f(); } }
    this.touching(now);
    if (this.frameNo % 15 === 0) { this.core.list(); this.core.backpack(); }
    this.core.health(this.humanoid());
    this.prompts(now); this.drawBubbles(now); this.grips.draw();
    // What moved without a kept property: told to those who listen, a few times a second.
    if (this.frameNo % 6 === 0 && this.me?.rig) { const h = this.humanoid(), v = this.moving(h).join(); if (v !== this.saidMove) { this.saidMove = v; this.told(h, "MoveDirection"); } }
  }
}
