// Handles and ArcHandles: arrows (or balls) on a part's faces and rings around it that scripts let the player drag.
// Drawn over the scene and under the menus, as Roblox draws them on top of everything.
import * as m from "./maths.js";

// By Enum.NormalId: its name and outwards (the first three are also the axes X, Y, Z).
const NORMALS = [["Right", [1, 0, 0]], ["Top", [0, 1, 0]], ["Back", [0, 0, 1]], ["Left", [-1, 0, 0]], ["Bottom", [0, -1, 0]], ["Front", [0, 0, -1]]];
const AXES = ["X", "Y", "Z"], ROUND = 48, NEAR = 0.3;
const svg = (name) => document.createElementNS("http://www.w3.org/2000/svg", name);
export const isHandles = (i) => i.className === "Handles" || i.className === "ArcHandles";
/** Is this one of its faces (or axes) switched on? (Faces.new() arrives as { Top: true, ... }; never set: all of them.) */
const has = (set, name) => !set || typeof set !== "object" || set[name] === true;
/** How far a point is from the line between two others (pixels). */
function away([x, y], a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
}

export class Grips {
  constructor(stage) { this.stage = stage; this.all = new Set(); this.shown = []; this.paths = []; this.held = this.over = null; this.root = null; }
  /** On screen: [x, y, how far in front], or null behind the camera. */
  spot(p) { const q = m.point(this.inv, p), z = -q[2]; return z < NEAR ? null : [innerWidth / 2 + (q[0] / z) * this.k, innerHeight / 2 - (q[1] / z) * this.k, z]; }
  look() { const c = this.stage.camera; this.k = innerHeight / 2 / Math.tan((c.fov * Math.PI) / 360); this.inv = m.inverse(c.cf); }

  /** Once a frame: where they are now. */
  draw() {
    this.shown.length = 0;
    const { world, scripts } = this.stage;
    if (this.held && (this.held.i.gone || !world.byId.get(this.held.i.p.Adornee))) this.up();
    if (this.all.size) this.look();
    for (const i of this.all) {
      if (i.gone) { this.all.delete(i); continue; }
      const part = world.byId.get(i.p.Adornee);
      if (!part?.p.size || part.gone || i.p.Visible === false || !world.inGame(i) || !world.inGame(part)) continue;
      const f = this.stage.frame(part), size = part.p.size, colour = `rgb(${(i.p.Color3 ?? scripts.api.of(i.className).props.get("Color3")?.def ?? [0.05, 0.41, 0.67]).map((v) => Math.round(v * 255)).join()})`;
      if (i.className === "Handles") {
        const move = i.p.Style === 1; // Enum.HandlesStyle: Resize, Movement
        NORMALS.forEach(([name, n], face) => {
          if (!has(i.p.Faces, name)) return;
          const way = m.turn(f, n), from = m.add(f, m.times(way, Math.abs(m.dot(n, size)) / 2)), a = this.spot(from);
          if (!a) return;
          const tip = this.spot(m.add(from, m.times(way, ((move ? 62 : 18) * a[2]) / this.k))); // (as long on screen however far away)
          if (tip) this.shown.push({ i, face, from, way, colour, z: tip[2], points: [a, tip], move });
        });
      } else {
        const radius = Math.hypot(...size) / 2;
        AXES.forEach((name, axis) => {
          if (!has(i.p.Axes, name)) return;
          const u = m.turn(f, NORMALS[(axis + 1) % 3][1]), v = m.turn(f, NORMALS[(axis + 2) % 3][1]), points = [];
          for (let k = 0; k <= ROUND; k++) { const t = (k / ROUND) * 2 * Math.PI; points.push(this.spot(m.add(f, m.add(m.times(u, Math.cos(t) * radius), m.times(v, Math.sin(t) * radius))))); }
          this.shown.push({ i, axis, from: f.slice(0, 3), way: m.turn(f, NORMALS[axis][1]), u, v, radius, colour, z: Infinity, points });
        });
      }
    }
    this.paint();
  }
  paint() {
    if (!this.shown.length && !this.root) return;
    if (!this.root) { this.root = svg("svg"); this.root.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden"; this.stage.view.after(this.root); }
    this.shown.sort((a, b) => b.z - a.z);
    while (this.paths.length < this.shown.length) { const e = svg("path"); e.setAttribute("stroke-linecap", "round"); e.setAttribute("stroke-linejoin", "round"); this.root.append(e); this.paths.push(e); }
    this.paths.forEach((e, n) => {
      const h = this.shown[n]; e.style.display = h ? "" : "none";
      if (!h) return;
      const at = (p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`, lit = this.same(this.held ?? this.over, h);
      let d = "";
      if (h.axis !== undefined) { let pen = false; for (const p of h.points) { if (p) d += `${pen ? "L" : "M"}${at(p)}`; pen = Boolean(p); } }
      else {
        const [a, b] = h.points, l = Math.hypot(b[0] - a[0], b[1] - a[1]), x = l > 0.01 ? (b[0] - a[0]) / l : 0, y = l > 0.01 ? (b[1] - a[1]) / l : 0, s = Math.min(16, l), c = [b[0] - x * s, b[1] - y * s];
        if (h.move && l > 6) d = `M${at(a)}L${at(c)}M${at([c[0] - y * 8, c[1] + x * 8])}L${at(b)}L${at([c[0] + y * 8, c[1] - x * 8])}Z`;
        else d = `M${at([b[0] - 7, b[1]])}a7 7 0 1 0 14 0a7 7 0 1 0 -14 0Z`; // (seen end on, or a Resize handle)
      }
      e.setAttribute("d", d); e.setAttribute("fill", h.axis === undefined ? h.colour : "none"); e.setAttribute("stroke", h.colour); e.setAttribute("stroke-width", lit ? 7 : 4);
      e.setAttribute("opacity", (1 - (h.i.p.Transparency ?? 0)) * (lit ? 1 : 0.85));
    });
  }
  same(a, b) { return Boolean(a && b && a.i === b.i && a.face === b.face && a.axis === b.axis); }

  /** What is under a point of the screen: arrows before rings, the nearest first. */
  at(x, y, reach) {
    let best = null, least = reach;
    for (const h of this.shown) {
      let d = Infinity;
      for (let k = 1; k < h.points.length; k++) { const a = h.points[k - 1], b = h.points[k]; if (a && b) d = Math.min(d, away([x, y], a, b)); }
      if (h.axis !== undefined && d < reach) d = Math.min(reach - 1e-3, d + reach / 2);
      if (d < least) { least = d; best = h; }
    }
    return best;
  }
  say(h, event, ...more) {
    const { scripts } = this.stage, { api } = scripts;
    scripts.fire(h.i, event, [h.axis === undefined ? api.enum("NormalId", h.face) : api.enum("Axis", h.axis), ...more]);
  }
  /** Where the pointer is on what is held: studs along the arrow, or [angle, distance from the middle]; null: it can't be told from here. */
  along(h, x, y) {
    const { from, way } = this.stage.ray(x, y), to = m.sub(h.from, from), b = m.dot(h.way, way);
    if (h.axis === undefined) { const flat = 1 - b * b; return flat < 1e-3 ? null : (b * m.dot(way, to) - m.dot(h.way, to)) / flat; }
    if (Math.abs(b) < 0.02) return null; // the ring seen from its edge
    const t = m.dot(to, h.way) / b;
    if (t <= 0) return null;
    const p = m.sub(m.add(from, m.times(way, t)), h.from);
    return [Math.atan2(m.dot(p, h.v), m.dot(p, h.u)), m.length(p)];
  }
  /** True when the pointer took hold of one. */
  down(x, y, touch) {
    if (this.held) return false;
    const h = this.at(x, y, touch ? 26 : 12);
    if (!h) return false;
    // Everything is measured from where it was when it was taken: scripts move the part while it is dragged.
    this.held = { ...h, start: this.along(h, x, y), angle: 0 };
    this.say(h, "MouseButton1Down");
    return true;
  }
  drag(x, y) {
    const h = this.held;
    if (!h) return;
    const now = this.along(h, x, y);
    if (now === null) return;
    if (h.start === null) { h.start = now; return; }
    if (h.axis === undefined) { const far = now - h.start; if (Math.abs(far) < 1000) this.say(h, "MouseDrag", far); return; }
    let step = now[0] - h.start[0] - h.angle; // (more than half a turn goes on counting)
    step -= Math.round(step / (2 * Math.PI)) * 2 * Math.PI;
    h.angle += step;
    this.say(h, "MouseDrag", h.angle, now[1] - h.start[1]);
  }
  up() { const h = this.held; this.held = null; if (h && !h.i.gone) this.say(h, "MouseButton1Up"); }
  /** The mouse over the screen; blocked: a menu is under it. */
  hover(x, y, blocked) {
    const h = blocked || !this.shown.length ? null : this.at(x, y, 12);
    if (this.held || this.same(h, this.over) || h === this.over) return;
    if (this.over && !this.over.i.gone) this.say(this.over, "MouseLeave");
    this.over = h;
    if (h) this.say(h, "MouseEnter");
  }
}
