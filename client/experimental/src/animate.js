// Animations: Roblox's keyframe files, the tracks scripts play on an
// Animator, and the joints' places blended from them. What the player's own
// character plays goes to the server, which passes it on (Animator.OnCombinedUpdate).
import * as THREE from "three";
import { Writer } from "./wire.js";
import { readModel } from "./model-file.js";
import { urlOf } from "./assets.js";
import { matrixOf } from "./scene.js";

const assets = new Map(); // id -> { data, wait }
const P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
const PRIORITY = { 1000: -1 }; // Enum.AnimationPriority: Core is 1000 but the lowest

/** A KeyframeSequence as { length, loop, priority, poses: part name -> [{ t, p, q, style, direction, weight }], names: [[t, name]], markers }. */
export function sequence(root) {
  const out = { length: 0, loop: root.p.Loop === true, priority: root.p.Priority ?? 2, poses: new Map(), names: [], markers: [] };
  const frames = [...(root.children ?? [])].filter((c) => c.className === "Keyframe").sort((a, b) => (a.p.Time ?? 0) - (b.p.Time ?? 0));
  for (const f of frames) {
    const t = f.p.Time ?? 0;
    out.length = Math.max(out.length, t);
    if (f.p.Name && f.p.Name !== "Keyframe") out.names.push([t, f.p.Name]);
    const walk = (list) => {
      for (const c of list ?? []) {
        if (c.className === "KeyframeMarker") out.markers.push([t, c.p.Name, c.p.Value ?? ""]);
        if (c.className !== "Pose") continue;
        if ((c.p.Weight ?? 1) > 0) {
          const k = { t, p: new THREE.Vector3(), q: new THREE.Quaternion(), style: c.p.EasingStyle ?? 0, direction: c.p.EasingDirection ?? 0 };
          matrixOf(c.p.CFrame ?? [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]).decompose(k.p, k.q, S);
          const l = out.poses.get(c.p.Name); if (l) l.push(k); else out.poses.set(c.p.Name, [k]);
        }
        walk(c.children);
      }
    };
    walk(f.children);
  }
  return out;
}
// Roblox's own R6 animations, for a character's basic one that the site doesn't have (by the names its Animate script gives them).
const USUAL = { Animation1: 180435571, WalkAnim: 180426354, RunAnim: 180426354, JumpAnim: 125750702, FallAnim: 180436148, ClimbAnim: 180436334, SitAnim: 178130996 };
export function load(content, name = null) {
  const url = urlOf(content), key = url ?? String(content);
  let a = assets.get(key);
  if (!a) {
    a = { data: null, wait: null, id: Number(/(\d+)\D*$/.exec(key)?.[1] ?? 0) };
    assets.set(key, a);
    a.wait = !url ? Promise.resolve() : fetch(url).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const find = (list) => { for (const i of list) { if (i.className === "KeyframeSequence") return i; const c = find(i.children); if (c) return c; } return null; }, root = find(readModel(new Uint8Array(await r.arrayBuffer())));
      if (!root) throw new Error("no KeyframeSequence in it");
      a.data = sequence(root);
    }).catch(async (error) => {
      const usual = name && load(`rbxassetid://${USUAL[name]}`);
      if (usual && usual !== a) { await usual.wait; if (usual.data) { a.data = usual.data; a.id = usual.id; return; } } // (its id: the others in the server are told that one)
      a.failed = true; console.warn(`animation ${key}: ${error.message}`);
    });
  }
  return a;
}
const curve = (t, style, direction) => {
  if (style === 1) return 0; // Constant
  if (style === 3 || style === 5) return direction === 1 ? 1 - (1 - t) ** 3 : direction === 2 ? (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2) : t ** 3;
  return t;
};
function sample(keys, t, p, q) {
  let lo = 0, hi = keys.length - 1;
  if (t <= keys[0].t || hi === 0) { p.copy(keys[0].p); q.copy(keys[0].q); return; }
  if (t >= keys[hi].t) { p.copy(keys[hi].p); q.copy(keys[hi].q); return; }
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (keys[mid].t <= t) lo = mid; else hi = mid; }
  const a = keys[lo], b = keys[hi], k = curve((t - a.t) / Math.max(1e-6, b.t - a.t), a.style, a.direction);
  p.lerpVectors(a.p, b.p, k); q.slerpQuaternions(a.q, b.q, k);
}

class Track {
  constructor(all, instance, animator, animation, asset) {
    this.all = all; this.instance = instance; this.animator = animator; this.animation = animation; this.asset = asset;
    this.playing = false; this.at = 0; this.speed = 1; this.weight = 0; this.goal = 1; this.fade = 0; this.queued = null;
  }
  get data() { return this.asset.data; }
  get priority() { const v = this.instance.p.Priority ?? this.data?.priority ?? 2; return PRIORITY[v] ?? v; }
  get loop() { return this.instance.p.Looped ?? this.data?.loop ?? false; }
  play(fade, weight, speed) {
    this.playing = true; this.at = 0; this.speed = speed; this.goal = weight; this.fade = fade; this.from = -1;
    if (fade <= 0) this.weight = weight;
    this.instance.busy = true;
    this.all.start(this);
    this.tell(true);
  }
  stop(fade) {
    if (!this.playing) return;
    this.playing = false; this.goal = 0; this.fade = fade;
    if (fade <= 0) this.weight = 0;
    this.tell(false);
    this.all.scripts.fire(this.instance, "Stopped", []);
  }
  adjust(v) { if (v === this.speed) return; this.speed = v; if (this.playing) this.tell(true); }
  weigh(v, fade) { if (v === this.goal && this.playing) return; this.goal = v; this.fade = fade; if (fade <= 0) this.weight = v; if (this.playing) this.tell(true); }
  timeOf(name) { const k = this.data?.names.find(([, n]) => n === name); if (!k) throw new Error(`Could not find a keyframe by that name!`); return k[0]; }
  tell(on) { this.all.tell(this, on); }
}

export class Animations {
  /** stage: { mine(animator), rig(animator), send(instance, bytes) } */
  constructor(scripts, stage) { this.scripts = scripts; this.stage = stage; this.active = new Map(); /* animator -> Set of tracks */ this.heard = new Map(); }
  /** Animator:LoadAnimation. */
  load(animator, animation) {
    if (animation?.className !== "Animation") throw new Error("Argument 1 missing or nil");
    const s = this.scripts, i = s.world.create("AnimationTrack", animation.p.Name ?? "Animation"), content = s.get(animation, "AnimationId");
    i.track = new Track(this, i, animator, animation, this.own?.get(content) ?? load(content, USUAL[animation.p.Name] && animation.parent?.parent?.p.Name === "Animate" ? animation.p.Name : null));
    i.track.asset.wait?.then(() => { if (i.p.Looped === undefined && i.track.data) i.p.Looped = i.track.data.loop; if (i.p.Priority === undefined && i.track.data) i.p.Priority = i.track.data.priority; });
    return i;
  }
  /** KeyframeSequenceProvider:RegisterKeyframeSequence: an animation a script made. */
  register(root) { const id = `rbxasset://made/${root.id}`; (this.own ??= new Map()).set(id, { data: sequence(root), wait: Promise.resolve(), id: 0 }); return id; }
  start(track) { let s = this.active.get(track.animator); if (!s) this.active.set(track.animator, (s = new Set())); s.add(track); }
  tracks(i) { const out = []; for (const [animator, set] of this.active) if (animator === i || animator.parent === i) for (const t of set) if (t.playing) out.push(t.instance); return out; }
  /** Our own character's: to the server. */
  tell(t, on) {
    if (!t.asset.id || !this.stage.mine(t.animator)) return;
    const w = new Writer(48).u8(0x0b).zigzag(t.asset.id).u8(on ? 1 : 0).f32(t.fade, t.goal, t.speed, t.at).varint(t.instance.p.Priority ?? 2).u8(t.loop ? 1 : 0).zigzag(0);
    this.stage.send(t.animator, w.done());
  }
  /** Somebody else's, from the server. */
  hear(animator, r) {
    if (r.u8() !== 0x0b) throw new Error("an animation update of another shape");
    const id = r.zigzag(), on = r.u8() !== 0, fade = r.f32(), weight = r.f32(), speed = r.f32(), at = r.f32(), priority = r.varint(), loop = r.u8() !== 0;
    r.zigzag();
    if (!animator || this.stage.mine(animator)) return;
    const key = `${animator.id}:${id}`;
    let t = this.heard.get(key);
    if (!t) { t = new Track(this, { p: { Priority: priority }, className: "AnimationTrack" }, animator, null, load(`rbxassetid://${id}`)); t.silent = true; this.heard.set(key, t); }
    t.instance.p.Priority = priority; if (loop) t.instance.p.Looped = true;
    if (on) { const fresh = !t.playing; t.playing = true; t.speed = speed; t.goal = weight; t.fade = fade; if (fresh || Math.abs(t.at - at) > 0.3) t.at = at; if (fade <= 0) t.weight = weight; this.start(t); }
    else { t.playing = false; t.goal = 0; t.fade = fade; if (fade <= 0) t.weight = 0; }
  }
  step(dt) {
    const s = this.scripts;
    for (const [animator, set] of this.active) {
      if (animator.gone) { this.active.delete(animator); continue; }
      for (const t of set) {
        if (t.weight !== t.goal) { const by = t.fade > 0 ? dt / t.fade : 1; t.weight = t.weight < t.goal ? Math.min(t.goal, t.weight + by) : Math.max(t.goal, t.weight - by); }
        const d = t.data;
        if (!t.playing) { if (t.weight <= 0 || !d) { set.delete(t); this.over(t); } }
        if (t.asset.failed && t.playing) { t.playing = false; t.goal = 0; set.delete(t); if (!t.silent) s.fire(t.instance, "Stopped", []); this.over(t); }
        if (!d || !(t.playing || t.weight > 0)) continue;
        const was = t.at;
        t.at += dt * t.speed;
        this.passed(t, was, t.at);
        if (t.speed >= 0 ? t.at >= d.length : t.at < 0) {
          if (t.loop) { t.at = d.length > 0 ? ((t.at % d.length) + d.length) % d.length : 0; if (t.playing && !t.silent) s.fire(t.instance, "DidLoop", []); }
          else { t.at = Math.max(0, Math.min(d.length, t.at)); if (t.playing) t.stop(t.fade || 0.1); }
        }
      }
      if (!set.size) { this.active.delete(animator); const rig = this.stage.rig(animator); if (rig) { rig.transforms = null; rig.stale = true; } continue; }
      if (!this.stage.rig(animator)?.skip) this.pose(animator, set); // (Low Graphics: somebody far away moves every few frames; main.js, other)
    }
  }
  over(t) { if (t.silent) return; this.scripts.fire(t.instance, "Ended", []); t.instance.busy = false; if (!t.instance.parent && !(t.instance.held > 0)) this.scripts.release(t.instance); }
  passed(t, a, b) {
    if (t.silent || !t.instance.listen) return;
    for (const [at, name] of t.data.names) if (at > a && at <= b) this.scripts.fire(t.instance, "KeyframeReached", [name]);
    for (const [at, name, value] of t.data.markers) if (at > a && at <= b) this.scripts.fire(t.instance, `marker:${name}`, [value]);
  }
  /** The joints' transforms, the highest priority first, what is left over to the ones below. */
  pose(animator, set) {
    const rig = this.stage.rig(animator);
    if (!rig) return;
    const list = [...set].filter((t) => t.data && t.weight > 0).sort((a, b) => b.priority - a.priority);
    if (!list.length) return;
    rig.transforms ??= new Map();
    rig.stale = true;
    for (const o of rig.order) {
      if (!o.motor) continue;
      const name = (o.back ? o.from : o.to).p.Name;
      let left = 1, any = false;
      const p = new THREE.Vector3(), q = new THREE.Quaternion(0, 0, 0, 0);
      for (let n = 0; n < list.length && left > 0.001;) {
        const level = list[n].priority, group = [];
        let sum = 0;
        for (; n < list.length && list[n].priority === level; n++) { const keys = list[n].data.poses.get(name); if (keys) { group.push([keys, list[n]]); sum += list[n].weight; } }
        if (!sum) continue;
        const take = Math.min(1, sum) * left;
        for (const [keys, t] of group) { sample(keys, t.at, P, Q); const k = (t.weight / sum) * take, sign = any && q.dot(Q) < 0 ? -1 : 1; p.addScaledVector(P, k); q.set(q.x + Q.x * k * sign, q.y + Q.y * k * sign, q.z + Q.z * k * sign, q.w + Q.w * k * sign); any = true; }
        left -= take;
      }
      if (!any) { rig.transforms.delete(o.joint); continue; }
      q.w += (q.w < 0 ? -1 : 1) * left;
      let m = rig.transforms.get(o.joint);
      if (!m) rig.transforms.set(o.joint, (m = new THREE.Matrix4()));
      m.compose(p, q.normalize(), ONE);
    }
  }
}
