// Name tags over players' heads (games with tags on): display name, and age, gender and the like from their site profile. As the server's
// PlayerTags script draws them for Roblox's own client (server/tools/client-scripts/player-tags), but without a script working at it every frame:
// each tag is an element of its own that only slides over the page. luau/tags.luau stands in for that script and has the button.
import * as THREE from "three";
import * as m from "./maths.js";
import { face } from "./text.js";

const W = 260, H = 48, FAR = 150, OVER = 2.4; // pixels up close; studs: no tag further off, and its middle above the head's
const NEAR = 14, LEAST = 0.45; // full size up to there, then as things in the world shrink, but no smaller than that
const LOOK = 150, COLS = 10, ROWS = 4; // ms between looks at what is in front of it
const BOLD = { family: "rbxasset://fonts/families/GothamSSm.json", weight: 700, style: 0 }, MEDIUM = { ...BOLD, weight: 500 };
const EYE = new THREE.Vector3(), WAY = new THREE.Vector3();
/** What hides a tag: walls and ground, and not what one can walk through or see through. */
const hides = ({ key }) => !key.p || (key.p.CanCollide !== false && key.p.CanQuery !== false && (key.p.Transparency ?? 0) < 0.9);

export class Tags {
  constructor(stage) { this.stage = stage; this.on = false; this.all = new Map(); this.root = null; this.holder = null; } // (on: script.js, when the script is there)
  /** The second line. */
  about(player) {
    const a = this.stage.scripts.attributes(player), age = a.get("ReggieAge"), out = [];
    if (typeof age === "number" && age >= 16) out.push(String(Math.floor(age)));
    for (const k of ["ReggieGender", "ReggiePreference"]) { const v = a.get(k); if (typeof v === "string" && v) out.push(v); }
    if (a.get("ReggieFreeUse") === true) out.push("Free use");
    return out.join(" · ");
  }
  make() {
    const line = (color) => { const e = document.createElement("div"); e.style.cssText = `left:0;width:100%;display:flex;justify-content:center;align-items:center;white-space:pre;pointer-events:none;color:${color};-webkit-text-stroke:2px rgba(0,0,0,0.65);paint-order:stroke fill;`; return e; };
    const e = document.createElement("div"), name = line("#fff"), info = line("rgb(255,128,196)");
    e.style.cssText = "left:0;top:0;overflow:hidden;pointer-events:none;will-change:transform;display:none;"; e.append(name, info); this.root.append(e);
    return { e, name, info, head: null, model: null, says: "", size: 0, at: "", cut: "", off: true, look: 0, box: null };
  }
  /** The part of a tag nothing stands in front of, in its own pixels: the box around those of its spots that are free. Null: none of it. */
  open(cf, x, y, scale, z, k) {
    const free = (u, v) => {
      const way = m.turn(cf, [((x + (u - 0.5) * W * scale - innerWidth / 2) / k) * z, ((innerHeight / 2 - y - (v - 0.5) * H * scale) / k) * z, -z]), long = m.length(way);
      return !this.stage.colliders.ray(EYE.set(cf[0], cf[1], cf[2]), WAY.set(way[0] / long, way[1] / long, way[2] / long), long, hides);
    };
    // Most are all to be seen, or all hidden: five spots tell.
    let n = 0; for (const [u, v] of [[0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98], [0.5, 0.5]]) if (free(u, v)) n++;
    if (n === 5) return [0, 0, W, H];
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let i = 0; i < COLS; i++) for (let j = 0; j < ROWS; j++) if (free((i + 0.5) / COLS, (j + 0.5) / ROWS)) { x0 = Math.min(x0, i); y0 = Math.min(y0, j); x1 = Math.max(x1, i + 1); y1 = Math.max(y1, j + 1); }
    return x1 < 0 ? null : [(x0 / COLS) * W, (y0 / ROWS) * H, (x1 / COLS) * W, (y1 / ROWS) * H];
  }
  hide(t) { if (!t.off) { t.off = true; t.e.style.display = "none"; } }
  drop(player, t) { t.e.remove(); this.all.delete(player); }
  draw(now) {
    if (!this.on) return;
    const { stage } = this, { scripts, world, gui } = stage, mine = stage.playerGui();
    if (!this.holder || this.holder.gone || this.holder.parent !== mine) this.holder = mine ? scripts.named(mine, "ReggieTags") ?? null : null;
    const shown = this.holder && this.holder.p.Enabled !== false && !gui.asleep;
    if (!this.root) { this.root = document.createElement("div"); this.root.className = "g"; this.root.style.zIndex = 1e6 + 4; gui.element.append(this.root); } // (as a ScreenGui of DisplayOrder 4)
    if (this.root.hidden !== !shown) this.root.hidden = !shown;
    if (!shown) return;
    const cf = stage.camera.cf, inv = m.inverse(cf), k = innerHeight / 2 / Math.tan((stage.camera.fov * Math.PI) / 360), players = world.services.get("Players")?.children ?? [];
    this.turn = (this.turn ?? 0) + 1;
    for (const [player, t] of this.all) if (player.gone || !player.parent) this.drop(player, t);
    for (const player of players) {
      if (player.className !== "Player") continue;
      let t = this.all.get(player);
      const model = world.byId.get(player.p.Character);
      if (!t) { if (!model) continue; this.all.set(player, (t = this.make())); }
      if (!t.head || t.head.gone || t.model !== model || t.head.parent !== model) { t.model = model; t.head = model && !model.gone ? scripts.named(model, "Head") ?? null : null; }
      if (!t.head || !t.head.p.size) { this.hide(t); continue; }
      const f = stage.frame(t.head), p = m.point(inv, [f[0], f[1] + OVER, f[2]]), z = -p[2], away = Math.hypot(f[0] - cf[0], f[1] - cf[1], f[2] - cf[2]);
      const px = innerWidth / 2 + (p[0] / z) * k, py = innerHeight / 2 - (p[1] / z) * k;
      if (z <= 0 || away > FAR || px < 0 || py < 0 || px > innerWidth || py > innerHeight) { this.hide(t); continue; }
      // (in steps of a fortieth: the letters are drawn anew only when that changes)
      const scale = Math.round(Math.min(1, Math.max(LEAST, NEAR / Math.max(away, 0.1))) * 40) / 40, x = Math.round(px), y = Math.round(py);
      if (now - t.look >= LOOK) { t.look = now - Math.random() * 30; t.box = this.open(cf, x, y, scale, z, k); }
      if (!t.box) { this.hide(t); continue; }
      if (t.off || (this.turn + player.id) % 12 === 0) {
        const name = String(player.p.DisplayName || player.p.Name || ""), info = this.about(player), says = `${name}\n${info}`;
        if (t.says !== says) { t.says = says; t.name.textContent = name; t.info.textContent = info; }
        const a = face(BOLD).em ?? 0.8, b = face(MEDIUM).em ?? 0.8, size = `${scale}|${a}|${b}`;
        if (t.size !== size) this.fit(t, scale, size, a, b);
      } else if (t.scale !== scale) this.fit(t, scale, `${scale}|${t.a}|${t.b}`, t.a, t.b);
      const at = `translate(${x - Math.round((W / 2) * scale)}px,${y - Math.round((H / 2) * scale)}px)`, [x0, y0, x1, y1] = t.box;
      if (t.at !== at) t.e.style.transform = t.at = at;
      const cut = x0 === 0 && y0 === 0 && x1 === W && y1 === H ? "" : `inset(${(y0 * scale).toFixed(1)}px ${((W - x1) * scale).toFixed(1)}px ${((H - y1) * scale).toFixed(1)}px ${(x0 * scale).toFixed(1)}px)`;
      if (t.cut !== cut) t.e.style.clipPath = t.cut = cut;
      if (t.off) { t.off = false; t.e.style.display = ""; }
    }
  }
  /** Its size on the page. a, b: how big an em of each of the two fonts is for a TextSize of 1. */
  fit(t, scale, size, a, b) {
    Object.assign(t, { size, scale, a, b });
    const px = (n) => `${Math.round(n * 100) / 100}px`;
    Object.assign(t.e.style, { width: px(W * scale), height: px(H * scale) });
    Object.assign(t.name.style, { top: "0", height: px(24 * scale), lineHeight: px(24 * scale), fontFamily: face(BOLD).css, fontSize: px(20 * scale * a) });
    Object.assign(t.info.style, { top: px(24 * scale), height: px(20 * scale), lineHeight: px(20 * scale), fontFamily: face(MEDIUM).css, fontSize: px(16 * scale * b) });
  }
}
