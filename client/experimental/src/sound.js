// Sounds, as Roblox plays them: the Sounds of the game (played by scripts here
// or switched on by the server), heard from the camera, and what every
// player's character makes (footsteps, jumps: Roblox's RbxCharacterSounds).
//
// Every playing Sound has a voice, which keeps its own time; only voices that
// can be heard hold a node of the browser's audio. Browsers stay silent until
// the first touch or key: voices run on meanwhile and are heard from then.
import { under } from "./world.js";
import { urlOf } from "./assets.js";
import { touch as handheld } from "./controls.js";
import { phone } from "./quality.js";

const ROOM = (phone ? 48 : 256) * 1048576, MOST = phone ? 20 : 64; // bytes of decoded sound kept, voices heard at once
const LONG = 20; // seconds: from here on kept at 24 kHz in one channel (music would fill a phone's memory)
const HEARD = 0.0015;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** How much is left of a sound at a distance (Enum.RollOffMode: Inverse, Linear, LinearSquare, InverseTapered). */
function rollOff(mode, d, min, max) {
  if (d <= min) return 1;
  if (d >= max) return 0;
  const line = (max - d) / Math.max(1e-3, max - min), inverse = min / d;
  return mode === 1 ? line : mode === 2 ? line * line : mode === 3 ? Math.min(inverse, line * line) : inverse;
}

// ---- files ------------------------------------------------------------------------------
class Files {
  constructor() { this.all = new Map(); this.bytes = 0; this.busy = 0; this.queue = []; }
  /** { buffer, length, failed, wait } of a url, asked for the first time it is needed. */
  get(url) {
    let f = this.all.get(url);
    if (!f) {
      f = { url, buffer: null, length: 0, failed: false, used: performance.now() };
      this.all.set(url, f);
      f.wait = new Promise((done) => this.queue.push([f, done]));
      this.next();
    }
    return f;
  }
  next() {
    while (this.busy < 3 && this.queue.length) {
      const [f, done] = this.queue.shift();
      this.busy++;
      this.load(f).catch((error) => { f.failed = true; console.warn(`sound ${f.url}: ${error?.message ?? error}`); }).finally(() => { this.busy--; done(f); this.next(); });
    }
  }
  async load(f) {
    const r = await fetch(f.url);
    if (!r.ok) throw new Error(r.status);
    const data = await r.arrayBuffer(), long = data.byteLength > 250000, rate = long ? 24000 : 44100;
    // (an offline context decodes before the first touch too, and at the rate asked for)
    const context = new OfflineAudioContext(1, 1, rate);
    let b;
    try { b = await new Promise((yes, no) => { const p = context.decodeAudioData(data.slice(0), yes, no); p?.catch(no); }); }
    catch (error) { // Ogg Vorbis, which iPhones only learned with iOS 18.4
      if (new Uint32Array(data.slice(0, 4))[0] !== 0x5367674f) throw error ?? new Error("cannot be decoded");
      const { decode } = await import("/lite/vorbis.js"), o = await decode(new Uint8Array(data));
      if (!o.samplesDecoded) throw new Error("cannot be decoded");
      const slim = long && o.sampleRate > 30000 ? 2 : 1, n = Math.floor(o.samplesDecoded / slim), channels = long ? 1 : Math.min(2, o.channelData.length);
      b = context.createBuffer(channels, n, o.sampleRate / slim);
      for (let c = 0; c < channels; c++) {
        const to = b.getChannelData(c), from = o.channelData[c], other = long ? o.channelData[1] ?? from : from;
        for (let i = 0; i < n; i++) { const k = i * slim, l = slim === 2 ? k + 1 : k; to[i] = (from[k] + from[l] + other[k] + other[l]) / 4; }
      }
    }
    if (b.duration > LONG && b.numberOfChannels > 1) {
      const one = context.createBuffer(1, b.length, b.sampleRate), to = one.getChannelData(0), l = b.getChannelData(0), r2 = b.getChannelData(1);
      for (let i = 0; i < to.length; i++) to[i] = (l[i] + r2[i]) / 2;
      b = one;
    }
    f.buffer = b; f.length = b.duration; f.size = b.length * b.numberOfChannels * 4;
    this.bytes += f.size;
  }
  /** Lets go of what was not heard for longest; its length stays known. */
  trim(inUse) {
    if (this.bytes <= ROOM) return;
    for (const f of [...this.all.values()].filter((e) => e.buffer && !inUse.has(e)).sort((a, b) => a.used - b.used)) {
      this.bytes -= f.size; this.all.delete(f.url);
      if (this.bytes <= ROOM * 0.75) return;
    }
  }
}

// ---- the game's Sounds --------------------------------------------------------------------
export class Sounds {
  constructor(stage) {
    this.stage = stage; this.world = stage.world;
    this.files = new Files();
    this.voices = new Map(); // Sound -> its voice
    this.steps = new Map(); // player -> what their character's sounds do
    this.context = null; this.next = 0; this.last = performance.now();
    const wake = () => this.wake();
    for (const e of ["pointerup", "touchend", "keydown", "click"]) addEventListener(e, wake, { capture: true, passive: true });
    // A phone's locked or left browser goes quiet; a computer's other tab plays on, as Roblox does.
    document.addEventListener("visibilitychange", () => { if (!this.context || !handheld) return; if (document.hidden) void this.context.suspend().catch(() => {}); else void this.context.resume().catch(() => {}); });
  }
  get awake() { return this.context?.state === "running"; }
  wake() {
    if (!this.context) {
      // (an iPhone's ring switch would mute the page's sound otherwise)
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch { /* older */ }
      try { this.context = new (window.AudioContext ?? window.webkitAudioContext)({ latencyHint: "interactive" }); } catch { return; }
      this.out = this.context.createGain(); this.out.gain.value = this.stage.options.volume;
      this.out.connect(this.context.destination);
    }
    if (this.context.state !== "running") void this.context.resume().catch(() => {});
  }
  volume(v) { if (this.out) this.out.gain.setTargetAtTime(v, this.context.currentTime, 0.02); }

  /** Sound:Play and the others. */
  act(i, what) {
    const v = this.voices.get(i);
    if (what === "Play" || what === "PlayLocal") { this.start(i, i.p.TimePositionReplicator ?? 0, true); this.tell(i, "Played"); }
    else if (what === "Resume") { if (!v) { this.start(i, i.paused ?? 0, true); this.tell(i, "Resumed"); } i.paused = 0; }
    else if (what === "Pause") { if (v) { i.paused = v.at; this.end(i); this.tell(i, "Paused"); } }
    else if (what === "Stop") { i.paused = 0; if (v) { this.end(i); this.tell(i, "Stopped"); } }
    else if (what === "Seek") { const at = i.p.TimePositionReplicator ?? 0; if (v) { v.at = at; this.quiet(v); } else i.paused = at; }
  }
  tell(i, event) { this.stage.scripts?.fire(i, event, [i.p.AudioContent ?? ""]); }
  start(i, at, asked = false) {
    this.end(i);
    const url = urlOf(i.p.AudioContent);
    if (!url) return;
    this.voices.set(i, { i, url, file: this.files.all.get(url) ?? null, at, asked, node: null, loud: 0 });
    this.next = 0;
  }
  end(i) { const v = this.voices.get(i); if (v) { this.quiet(v); this.voices.delete(i); } }
  /** Off the browser's audio; the voice's own time goes on. */
  quiet(v) {
    if (!v.node) return;
    const { node, gain } = v, now = this.context.currentTime;
    v.node = v.gain = v.pan = v.meter = null;
    gain.gain.cancelScheduledValues(now); gain.gain.setTargetAtTime(0, now, 0.008); // (cut off at once it would click)
    try { node.stop(now + 0.05); } catch { /* over */ }
    node.onended = () => { node.disconnect(); gain.disconnect(); };
  }
  /** A Sound came, or a kept property of one changed (main.js). */
  changed(i, name = null) {
    const on = i.p.PlayingReplicator === true, v = this.voices.get(i);
    if (name === null || name === "PlayingReplicator") {
      if (on && !v && this.placed(i)) this.start(i, i.paused || (i.p.TimePositionReplicator ?? 0));
      else if (!on && v && name) { i.paused = v.at; this.end(i); }
    } else if (name === "AudioContent") { i.paused = 0; if (v && urlOf(i.p.AudioContent) !== v.url) { this.end(i); if (on) this.start(i, 0, v.asked); } }
    else if (name === "TimePositionReplicator" && v && !i.own && Math.abs(i.p.TimePositionReplicator - v.at) > 0.5) this.act(i, "Seek");
    else if (name === "Looped" && v) { if (v.node) v.node.loop = Boolean(i.p.Looped); }
  }
  /** Whether a Sound switched on by the place or the server is somewhere that is heard (not a template in storage). */
  placed(i) { const { services } = this.world; for (const s of ["Workspace", "SoundService", "Players"]) if (under(i, services.get(s))) return true; return false; }
  removed(i) { const v = this.voices.get(i); if (v) this.end(i); }

  /** What scripts read: TimePosition, TimeLength, IsLoaded, PlaybackLoudness. */
  info(i) {
    const v = this.voices.get(i), url = urlOf(i.p.AudioContent), f = url ? this.files.get(url) : null;
    return { at: v ? v.at : i.paused || (i.p.TimePositionReplicator ?? 0), length: f?.length ?? 0, loaded: Boolean(f && f.length), loudness: v ? this.loudness(v) : 0 };
  }
  loudness(v) {
    if (!v.node) return 0;
    if (!v.meter) { v.meter = this.context.createAnalyser(); v.meter.fftSize = 1024; v.meter.data = new Uint8Array(1024); v.node.connect(v.meter); }
    v.meter.getByteTimeDomainData(v.meter.data);
    let sum = 0;
    for (const s of v.meter.data) sum += ((s - 128) / 128) ** 2;
    return Math.min(1000, Math.sqrt(sum / 1024) * 1000);
  }

  // ---- every frame ------------------------------------------------------------------------
  step(now) {
    const dt = Math.min(5, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.feet(dt, now);
    for (const v of [...this.voices.values()]) this.run(v, dt);
    if (now < this.next) return;
    this.next = now + 50;
    this.mix(now);
  }
  run(v, dt) {
    const { i } = v, f = v.file, rate = (i.p.Pitch ?? 1) * (v.pitch ?? 1);
    if (i.gone || !i.parent && !v.asked) { this.end(i); return; }
    if (!f?.length) { if (f?.failed) this.end(i); return; }
    if (!v.told) { v.told = true; this.tell(i, "Loaded"); }
    v.at += dt * rate;
    const region = v.region, from = region?.[0] ?? 0, to = Math.min(f.length, region?.[1] ?? f.length);
    if (v.at < to) return;
    if (i.p.Looped) { v.at = from + (v.at - from) % Math.max(0.01, to - from); v.times = (v.times ?? 0) + 1; this.stage.scripts?.fire(i, "DidLoop", [i.p.AudioContent ?? "", v.times]); return; }
    // (the browser may run a little behind this clock: the last bit is let ring out)
    v.node = v.gain = v.pan = v.meter = null;
    this.voices.delete(i); i.paused = 0;
    this.stage.scripts?.put(i, "PlayingReplicator", false, false);
    this.tell(i, "Ended");
  }
  /** Who is heard, how loud, and from which side. */
  mix(now) {
    const c = this.stage.camera.cf, list = [];
    for (const v of this.voices.values()) {
      const { p } = v.i;
      let gain = clamp(p.Volume ?? 0.5, 0, 10) * (v.level ?? 1), side = 0;
      for (let g = this.world.byId.get(p.SoundGroup), n = 0; g && n < 8; g = g.parent, n++) if (g.className === "SoundGroup") gain *= clamp(g.p.Volume ?? 0.5, 0, 10);
      const at = this.at(v.i.parent);
      if (at) {
        const x = at[0] - c[0], y = at[1] - c[1], z = at[2] - c[2], d = Math.hypot(x, y, z);
        gain *= rollOff(p.RollOffMode ?? 0, d, v.i.p.RollOffMinDistance ?? p.EmitterSize ?? p.MinDistance ?? 10, p.RollOffMaxDistance ?? p.xmlRead_MaxDistance_3 ?? p.MaxDistance ?? 10000);
        if (d > 0.5) side = (x * c[3] + y * c[6] + z * c[9]) / d * Math.min(1, d / 8) * 0.8;
      }
      v.loud = gain; v.side = side;
      if (!v.file && (gain > HEARD || !p.Looped)) v.file = this.files.get(v.url); // (far loops are not even fetched)
      if (v.file) v.file.used = now;
      if (gain > HEARD && v.file?.buffer && this.awake) list.push(v); else if (v.node) this.quiet(v);
    }
    if (list.length > MOST) { list.sort((a, b) => b.loud - a.loud); for (const v of list.splice(MOST)) this.quiet(v); }
    for (const v of list) this.sound(v);
    if (this.files.bytes > ROOM) this.files.trim(new Set([...this.voices.values()].map((v) => v.file)));
  }
  sound(v) {
    const { context: a } = this, { p } = v.i, t = a.currentTime, rate = clamp((p.Pitch ?? 1) * (v.pitch ?? 1), 0.0001, 20);
    if (!v.node) {
      if (p.Pitch === 0) return;
      const node = a.createBufferSource(); node.buffer = v.file.buffer; node.loop = Boolean(p.Looped);
      if (v.region) { node.loopStart = v.region[0]; node.loopEnd = Math.min(v.region[1], v.file.length); }
      node.playbackRate.value = rate;
      v.gain = a.createGain(); v.gain.gain.value = v.loud;
      v.pan = a.createStereoPanner?.() ?? null;
      if (v.pan) { v.pan.pan.value = v.side; node.connect(v.gain); v.gain.connect(v.pan); v.pan.connect(this.out); } else { node.connect(v.gain); v.gain.connect(this.out); }
      node.start(0, clamp(v.at, 0, Math.max(0, v.file.length - 0.001)));
      v.node = node; v.rate = rate;
      return;
    }
    if (rate !== v.rate) { v.node.playbackRate.setTargetAtTime(rate, t, 0.02); v.rate = rate; }
    v.gain.gain.setTargetAtTime(v.loud, t, 0.03);
    v.pan?.pan.setTargetAtTime(v.side, t, 0.03);
  }
  /** Where a Sound's parent is: a part or an attachment on one; null: heard everywhere the same. */
  at(e) {
    let off = null;
    if (e?.className === "Attachment" || e?.className === "Bone") { off = e.p.CFrame; e = e.parent; while (e?.className === "Bone") e = e.parent; }
    if (!e?.p.CFrame || !e.p.size) return null;
    const c = this.stage.frame(e);
    if (!off) return c;
    return [c[0] + c[3] * off[0] + c[4] * off[1] + c[5] * off[2], c[1] + c[6] * off[0] + c[7] * off[1] + c[8] * off[2], c[2] + c[9] * off[0] + c[10] * off[1] + c[11] * off[2]];
  }

  // ---- characters (Roblox's RbxCharacterSounds) ------------------------------------------------
  feet(dt, now) {
    if (now > (this.look ?? 0)) { // who is near enough, twice a second
      this.look = now + 500;
      const { byId } = this.world, c = this.stage.camera.cf, seen = new Set();
      for (const player of this.world.services.get("Players")?.children ?? []) {
        const model = player.className === "Player" ? byId.get(player.p.Character) : null;
        if (!model?.children || !under(model, this.world.workspace)) continue;
        let root = null, humanoid = null;
        for (const e of model.children) if (e.p.Name === "HumanoidRootPart") root = e; else if (e.className === "Humanoid") humanoid = e;
        if (!root?.p.CFrame || !humanoid) continue;
        const f = this.stage.frame(root);
        if (Math.hypot(f[0] - c[0], f[1] - c[1], f[2] - c[2]) > 170) continue;
        seen.add(player);
        const s = this.steps.get(player);
        if (s?.root === root && s.humanoid === humanoid) continue;
        this.steps.set(player, { root, humanoid, sounds: {}, state: 8, y: f[1], at: now, vy: 0 });
      }
      for (const [player, s] of this.steps) if (!seen.has(player)) { this.steps.delete(player); for (const i of Object.values(s.sounds)) if (!i.gone) this.end(i); }
    }
    for (const s of this.steps.values()) this.walk(s, dt);
  }
  walk(s, dt) {
    const { stage } = this, { root, humanoid } = s;
    if (root.gone || humanoid.gone) return;
    const mine = humanoid === stage.humanoid(), rig = stage.rigs.get(root), y = stage.frame(root)[1];
    if (dt > 0) s.vy += ((y - s.y) / dt - s.vy) * Math.min(1, dt * 12);
    s.y = y;
    const vy = mine ? stage.walker.v.y : s.vy, flat = mine ? Math.hypot(stage.walker.v.x, stage.walker.v.z) : rig?.speed ?? 0;
    let to = stage.stateOf(humanoid);
    if (!mine && to === 8) to = vy > 12 ? 3 : vy < -12 || (s.state === 3 || s.state === 5) && Math.abs(vy) > 4 ? 5 : 8;
    if (to !== s.state) {
      const was = s.state; s.state = to;
      for (const n of ["Running", "FreeFalling", "Climbing", "Swimming"]) if (s.sounds[n]) this.hold(s, n, false);
      if (to === 3) this.once(s, "Jumping");
      else if (to === 15) this.once(s, "Died");
      else if (to === 2) this.once(s, "GettingUp");
      else if (to === 5) s.fall = 0;
      else if (to === 4 && Math.abs(s.fell ?? 0) > 0.1) this.once(s, "Splash", clamp(0.28 + (Math.abs(s.fell) - 100) / 250 * 0.72, 0, 1));
      else if (to === 8 && (was === 5 || was === 7) && s.fell < -75) this.once(s, "Landing", clamp((-s.fell - 50) / 50, 0, 1));
    }
    s.fell = vy;
    if (to === 8) this.hold(s, "Running", flat > 0.5);
    else if (to === 12) this.hold(s, "Climbing", Math.abs(vy) > 0.1);
    else if (to === 4) this.hold(s, "Swimming", true);
    else if (to === 5) {
      s.fall = Math.hypot(flat, vy) > 75 ? clamp(s.fall + 0.9 * dt, 0, 1) : 0;
      if (s.fall > 0 || s.sounds.FreeFalling) { this.hold(s, "FreeFalling", s.fall > 0); s.sounds.FreeFalling.p.Volume = s.fall; }
    }
  }
  /** The character's Sound of a name, in its root part, as Roblox's script makes them (games look for them there). */
  own(s, name) {
    let i = s.sounds[name];
    if (i && !i.gone) return i;
    i = [...(s.root.children ?? [])].find((e) => e.className === "Sound" && e.p.Name === name);
    if (!i) {
      const [file, looped, pitch] = CHARACTER[name];
      i = this.world.create("Sound", name);
      Object.assign(i.p, { AudioContent: `rbxasset://sounds/${file}`, Looped: looped, Pitch: pitch, Volume: 0.65, RollOffMinDistance: 5, EmitterSize: 5, RollOffMaxDistance: 150, xmlRead_MaxDistance_3: 150, Archivable: false });
      this.world.move(i, s.root);
    }
    return (s.sounds[name] = i);
  }
  hold(s, name, on) {
    const i = this.own(s, name), v = this.voices.get(i);
    if (on === Boolean(v)) return;
    if (!on) { i.paused = v.at; this.end(i); } else { this.start(i, i.paused ?? 0, true); if (name === "FreeFalling") this.voices.get(i).region = [2, 9]; }
    i.p.PlayingReplicator = on;
  }
  once(s, name, volume = 0.65) { const i = this.own(s, name); i.p.Volume = volume; this.start(i, 0, true); }
}
const STEPS = "action_footsteps_plastic.mp3";
const CHARACTER = { Climbing: [STEPS, true, 1], Died: ["ouch.ogg", false, 1], FreeFalling: ["action_falling.ogg", true, 1], GettingUp: ["action_get_up.mp3", false, 1], Jumping: ["action_jump.mp3", false, 1], Landing: ["action_jump_land.mp3", false, 1], Running: [STEPS, true, 1.85], Splash: ["impact_water.mp3", false, 1], Swimming: ["action_swim.mp3", true, 1.6] };
