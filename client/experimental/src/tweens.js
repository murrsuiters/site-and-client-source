// TweenService: moves properties from where they are to a goal, by Roblox's curves.
import { T, Val } from "./api.js";
import { lerp as between } from "./maths.js";

const back = (t) => t * t * (2.70158 * t - 1.70158);
const bounce = (t) => { const n = 7.5625, d = 2.75, u = 1 - t; let v; if (u < 1 / d) v = n * u * u; else if (u < 2 / d) v = n * (u - 1.5 / d) ** 2 + 0.75; else if (u < 2.5 / d) v = n * (u - 2.25 / d) ** 2 + 0.9375; else v = n * (u - 2.625 / d) ** 2 + 0.984375; return 1 - v; };
// Enum.EasingStyle: Linear Sine Back Quad Quart Quint Bounce Elastic Exponential Circular Cubic
const IN = [(t) => t, (t) => 1 - Math.cos(t * Math.PI / 2), back, (t) => t * t, (t) => t ** 4, (t) => t ** 5, bounce, (t) => (t === 0 || t === 1 ? t : -(2 ** (10 * (t - 1))) * Math.sin((t - 1.075) * 2 * Math.PI / 0.3)),
  (t) => (t === 0 ? 0 : 2 ** (10 * (t - 1)) - 0.001 * (1 - t)), (t) => 1 - Math.sqrt(1 - t * t), (t) => t ** 3];
export function ease(t, style = 3, direction = 1) {
  const f = IN[style] ?? IN[3];
  return direction === 0 ? f(t) : direction === 1 ? 1 - f(1 - t) : t < 0.5 ? f(t * 2) / 2 : 1 - f((1 - t) * 2) / 2;
}
export function mix(t, a, b, k) {
  if (t === T.CFRAME) return between(a, b, k);
  if (typeof a === "number") return a + (b - a) * k;
  if (Array.isArray(a)) return a.map((v, i) => mix(0, v, b[i] ?? v, k));
  return k >= 0.5 ? b : a;
}
const STATE = { Begin: 0, Delayed: 1, Playing: 2, Paused: 3, Completed: 4, Cancelled: 5 };
const number = (v, other) => (v instanceof Val ? v.v : typeof v === "number" ? v : other);

export class Tweens {
  constructor(scripts) { this.scripts = scripts; this.active = new Set(); this.on = new Map(); /* instance -> property -> the tween that moves it */ }
  create(instance, info, goals) {
    const { scripts: s } = this;
    if (!instance?.className) throw new Error("Argument 1 missing or nil");
    const i = s.world.create("Tween");
    i.tween = { instance, info, time: number(info.Time, 1), style: number(info.EasingStyle, 3), direction: number(info.EasingDirection, 1), repeats: number(info.RepeatCount, 0), reverses: info.Reverses === true, delay: number(info.DelayTime, 0), at: 0, from: null, goals: [] };
    for (const [name, value] of Object.entries(goals)) {
      const p = s.prop(instance, name);
      if (!p) throw new Error(`TweenService:Create no property named '${name}' for object '${instance.p.Name}'`);
      const goal = p.t === T.NUMBER ? value : p.t === T.YES || p.t === T.STRING ? value : value instanceof Val ? value.v : undefined;
      if (goal === undefined || (p.t === T.NUMBER) !== (typeof goal === "number")) throw new Error(`TweenService:Create property named '${name}' cannot be tweened due to type mismatch`);
      i.tween.goals.push({ name, p, goal });
    }
    return i;
  }
  value(i, name) { const v = this.scripts.get(i, name); return v instanceof Val ? v.v : v; }
  play(i) {
    const w = i.tween;
    if (w.state === STATE.Playing) return;
    if (w.state !== STATE.Paused) { w.at = -w.delay; w.from = null; w.round = 0; }
    w.state = STATE.Playing; i.busy = true;
    let mine = this.on.get(w.instance);
    if (!mine) this.on.set(w.instance, (mine = new Map()));
    for (const g of w.goals) { const other = mine.get(g.name); if (other && other !== i) this.end(other, STATE.Cancelled); mine.set(g.name, i); }
    this.active.add(i);
    this.scripts.moved(i, "PlaybackState");
  }
  pause(i) { const w = i.tween; if (w.state !== STATE.Playing) return; w.state = STATE.Paused; this.active.delete(i); i.busy = false; this.scripts.moved(i, "PlaybackState"); }
  end(i, state) {
    const w = i.tween;
    if (w.state !== STATE.Playing && w.state !== STATE.Paused) { if (state === STATE.Cancelled) w.state = state; return; }
    w.state = state;
    this.active.delete(i);
    const mine = this.on.get(w.instance);
    if (mine) { for (const g of w.goals) if (mine.get(g.name) === i) mine.delete(g.name); if (!mine.size) this.on.delete(w.instance); }
    const { scripts: s } = this;
    s.moved(i, "PlaybackState");
    s.fire(i, "Completed", [s.api.enum("PlaybackState", state)]);
    i.busy = false;
    if (i.own && !i.parent && !(i.held > 0)) s.release(i);
  }
  step(dt) {
    for (const i of [...this.active]) {
      const w = i.tween;
      if (w.state !== STATE.Playing) continue;
      if (w.instance.gone) { this.end(i, STATE.Cancelled); continue; }
      w.at += dt;
      if (w.at < 0) continue;
      w.from ??= w.goals.map((g) => this.value(w.instance, g.name));
      const t = w.time > 0 ? Math.min(1, w.at / w.time) : 1, k = ease(w.back ? 1 - t : t, w.style, w.direction);
      try { w.goals.forEach((g, n) => this.write(w.instance, g, t >= 1 ? (w.back ? w.from[n] : g.goal) : mix(g.p.t, w.from[n], g.goal, k))); }
      catch (error) { this.scripts.report("error", `Tween: ${error.message}`, ""); this.end(i, STATE.Cancelled); continue; }
      if (t < 1) continue;
      if (w.reverses && !w.back) { w.back = true; w.at = 0; continue; }
      w.back = false;
      if (w.repeats < 0 || w.round < w.repeats) { w.round++; w.at = -w.delay; continue; }
      this.end(i, STATE.Completed);
    }
  }
  write(i, { name, p }, raw) {
    const { scripts: s } = this;
    if (p.computed?.set) s.set(i, name, p.t === T.NUMBER || p.t === T.YES || p.t === T.STRING ? raw : new Val(p.t, raw));
    else s.put(i, p.key, p.to ? p.to(raw) : p.type === "int" ? Math.round(raw) : raw, p.def);
  }
  /** GuiObject:TweenSize and TweenPosition. */
  gui(i, name, goal, direction, style, time, override) {
    if (!override && this.on.get(i)?.has(name)) return false;
    const w = this.create(i, { Time: time, EasingStyle: style ?? 3, EasingDirection: direction ?? 1 }, { [name]: goal });
    this.play(w);
    return this.scripts.many(true, w);
  }
}
