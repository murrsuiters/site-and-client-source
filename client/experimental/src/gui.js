// The games' menus: ScreenGuis (and the ones in the world: billboards and
// surfaces). Where everything goes is worked out here by Roblox's rules, so
// scripts read the same AbsolutePosition and AbsoluteSize as in Roblox; what
// is on screen is drawn with elements of the page, placed exactly there.
//   box(i): an object's place, worked out when somebody asks for it.
import * as THREE from "three";
import { urlOf } from "./assets.js";
import { face, rich, lines, extent, scaled } from "./text.js";
import { onFont, fontOf } from "./fonts.js";
import { mix, ease } from "./tweens.js";
import { matrixOf } from "./scene.js";
import { Val } from "./api.js";

export const INSET = 36; // the top bar, as GuiService:GetGuiInset() says in the full client
const rgb = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const px = (n) => `${Math.round(n * 100) / 100}px`;
const div = (className) => { const e = document.createElement("div"); e.className = className; return e; };
// What a change asks for: nothing at all, painting that object again, its text too, or (everything else) its layer laid out again.
const names = (s) => new Set(s.split(" "));
const NOTHING = names("Tags Archivable Active Selectable Selected Interactable SelectionOrder SelectionGroup Draggable InputSink ClearTextOnFocus TextEditable MultiLine CursorPosition SelectionStart ScrollingEnabled ScrollingDirection ElasticBehavior AutoLocalize ShowNativeInput ResetOnSpawn Localize RootLocalizationTable");
const PAINT = names("BackgroundColor3 BackgroundTransparency BorderColor3 BorderSizePixel BorderMode ZIndex Rotation AutoButtonColor Modal GroupTransparency GroupColor3 TextColor3 TextTransparency TextStrokeColor3 TextStrokeTransparency TextXAlignment TextYAlignment MaxVisibleGraphemes PlaceholderColor3 ImageColor3 ImageTransparency Image ImageContent HoverImage HoverImageContent PressedImage PressedImageContent ScaleType TileSize SliceCenter SliceScale ImageRectOffset ImageRectSize ResampleMode ScrollBarImageColor3 ScrollBarImageTransparency TopImage MidImage BottomImage TopImageContent MidImageContent BottomImageContent Ambient LightColor LightDirection CurrentCamera");
const WORDS = names("Text TextSize FontFace RichText TextScaled TextWrapped LineHeight PlaceholderText TextTruncate OpenTypeFeatures");
const FULL = { t: 0, r: 0, b: 0, l: 0 };
const PLACE = names("Position AnchorPoint"), SHAPE = names("Size SizeConstraint");

// ---- pictures ---------------------------------------------------------------------------
const pictures = new Map();
let loaded = () => {};
function picture(content) {
  let url = urlOf(content);
  if (!url && /^rbxthumb:/.test(content)) { const q = new URLSearchParams(content.slice(content.indexOf("//") + 2)); url = `/lite/thumb?type=${q.get("type")}&id=${q.get("id")}`; }
  if (!url) return null;
  let p = pictures.get(url);
  if (!p) {
    p = { url, w: 0, h: 0, ok: false, img: new Image() };
    pictures.set(url, p);
    p.img.onload = () => { p.w = p.img.naturalWidth; p.h = p.img.naturalHeight; p.ok = true; loaded(p); };
    p.img.onerror = () => { p.failed = true; };
    p.img.src = url;
  }
  return p;
}
/** A copy of a picture in a colour (for what CSS can't colour), or a piece of it. */
function tinted(p, c, rect) {
  const key = `${c.map((v) => Math.round(v * 31)).join()}|${rect ?? ""}`;
  let url = (p.tints ??= new Map()).get(key);
  if (!url) {
    const [x, y, w, h] = rect ?? [0, 0, p.w, p.h], can = document.createElement("canvas");
    can.width = Math.max(1, w); can.height = Math.max(1, h);
    const g = can.getContext("2d");
    g.drawImage(p.img, x, y, w, h, 0, 0, w, h);
    g.globalCompositeOperation = "multiply"; g.fillStyle = rgb(c); g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = "destination-in"; g.drawImage(p.img, x, y, w, h, 0, 0, w, h);
    if (p.tints.size > 24) p.tints.clear();
    p.tints.set(key, (url = can.toDataURL()));
  }
  return url;
}

export class Gui {
  /** stage: { playerGui(), camera, frame(part), space } */
  constructor(world, api, element, stage) {
    this.world = world; this.api = api; this.stage = stage; this.element = element;
    this.barEnd = 146; // (where the top bar's buttons end: core.js)
    this.layers = new Set(); // every LayerCollector in the game
    this.kinds = new Map(); this.defaults = new Map();
    this.typing = null;
    this.watched = new Set(); // instances whose worked-out size or place a script listens to
    this.asleep = true;
    this.hot = null;
    this.modals = new Set(); this.modal = false; // buttons that free the mouse while they show
    this.glides = new Map(); // ScrollingFrames that still move by themselves
    this.edge = element.parentNode.appendChild(div("")); this.edge.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
    this.fit();
    addEventListener("resize", () => { this.fit(); this.all(); });
    onFont(() => { this.all(); });
    loaded = (p) => { for (const i of p.wait ?? []) this.mark(i); p.wait = null; };
  }
  /** The screen's edges that a notch, round corners or the home bar take. */
  fit() { const c = getComputedStyle(this.edge), [t, r, b, l] = ["Top", "Right", "Bottom", "Left"].map((n) => parseFloat(c[`padding${n}`]) || 0); this.safe = { t, r, b, l, any: t + r + b + l > 0 }; this.inset = INSET + t; }
  /** What the top bar leaves free: [left, top, right, bottom]. */
  topbar() { const { t, r, l } = this.safe; return [this.barEnd + l, t, innerWidth - r, this.inset]; }
  all() { for (const l of this.layers) this.touch(l); }
  kind(i) {
    let k = this.kinds.get(i.className);
    if (k === undefined) { const { up } = this.api.of(i.className); k = up.has("LayerCollector") ? 1 : up.has("GuiObject") ? 2 : up.has("UIBase") || up.has("UIComponent") ? 3 : 0; this.kinds.set(i.className, k); }
    return k;
  }
  /** A kept property, or its default. */
  v(i, key) {
    const own = i.p[key];
    if (own !== undefined) return own;
    let d = this.defaults.get(i.className);
    if (!d) { d = {}; for (const p of this.api.of(i.className).props.values()) d[p.key] = p.def; this.defaults.set(i.className, d); }
    return d[key];
  }
  one(i, className) { if (i.children) for (const c of i.children) if (c.className === className) return c; return null; }

  // ---- changes ------------------------------------------------------------------------------
  layerOf(i) { for (let e = i; e; e = e.parent) if (this.kind(e) === 1) return e; return null; }
  touch(layer) { layer.dirty = true; layer.stamp = (layer.stamp ?? 0) + 1; }
  /** Paints one object again (deep: with its insides), without laying out its layer. */
  mark(i, deep = false) { const l = i.gone ? null : this.layerOf(i); if (l && !l.dirty) { l.marks ??= new Map(); l.marks.set(i, deep || l.marks.get(i) === true); } }
  changed(i, name) {
    if (NOTHING.has(name)) return;
    const k = this.kind(i);
    if (!k && i.parent?.className !== "Path2D") return;
    const l = this.layerOf(i);
    if (!l) return;
    if (k < 2) { if (name !== "Name") this.touch(l); return; }
    if (name === "Name") { const up = this.holder(i), layout = up && this.layout(up); if (layout && (this.v(layout, "SortOrder") ?? 2) === 0) this.touch(l); return; }
    if (k === 3) {
      const of = i.className === "UIGradient" && i.parent.className === "UIStroke" ? i.parent.parent : i.parent;
      if (/^UI(Gradient|Stroke|Corner|TextSizeConstraint)$/.test(i.className) && of && this.kind(of) === 2) this.mark(of); else this.touch(l);
      return;
    }
    if (PAINT.has(name) || (WORDS.has(name) && !this.v(i, "AutomaticSize"))) this.mark(i);
    else if (name === "ClipsDescendants") this.mark(i, true);
    else if (name === "CanvasPosition") this.slid(i);
    else if ((PLACE.has(name) || SHAPE.has(name)) && this.alone(i)) { this.lose(i); this.mark(i, SHAPE.has(name)); }
    else this.touch(l);
  }
  /** Where it is matters to nothing but its insides: no layout has it, and nothing around it adapts to it. */
  alone(i) {
    const up = this.holder(i);
    if (!up || this.layout(up)) return false;
    for (let e = up; e && this.kind(e) === 2; e = this.holder(e)) if (this.v(e, "AutomaticSize") || (e.className === "ScrollingFrame" && this.v(e, "AutomaticCanvasSize"))) return false;
    return true;
  }
  /** Its worked-out place and those of everything in it no longer hold. */
  lose(i) { i.atStamp = i.canvasStamp = -1; this.loseInside(i); }
  loseInside(i) { if (i.children) for (const c of i.children) { if (c.did !== undefined) c.did = -1; if (c.className === "Folder" || this.kind(c) === 2) this.lose(c); } }
  /** A ScrollingFrame's insides went along: they are drawn on one page, which moves. */
  slid(i) { this.loseInside(i); this.mark(i); }
  moved(i, was) {
    if (was) { const l = this.layerOf(was); if (l) this.touch(l); }
    const visit = (e) => { if (this.kind(e) === 1) { if (this.world.inGame(e)) { this.layers.add(e); this.touch(e); } else this.drop(e); } if (e.children) for (const c of e.children) visit(c); };
    if (i.gone) { const gone = (e) => { if (this.layers.has(e)) this.drop(e); if (e === this.typing) this.blur(e, false); }; gone(i); for (const l of [...this.layers]) if (l.gone) this.drop(l); return; }
    if (this.kind(i) >= 2) { const l = this.layerOf(i); if (l) this.touch(l); if (!i.children) return; }
    visit(i);
  }
  drop(layer) { this.layers.delete(layer); layer.el?.remove(); layer.el = null; }

  // ---- layout ---------------------------------------------------------------------------------
  layerBox(l) {
    if (l.className === "BillboardGui" || l.className === "SurfaceGui") { const [w, h] = l.canvasPx ?? this.canvasOf(l); return { x: 0, y: 0, w, h, s: this.scaleOf(l) }; }
    const insets = this.v(l, "ScreenInsets") ?? 2;
    if (insets === 3) { const [x, y, right, bottom] = this.topbar(); return { x, y, w: right - x, h: bottom - y, s: this.scaleOf(l) }; }
    const { t, r, b, l: left } = insets ? this.safe : FULL, top = insets === 2 ? this.inset : t;
    return { x: left, y: top, w: innerWidth - left - r, h: innerHeight - top - b, s: this.scaleOf(l) };
  }
  /** Something that fills a layer kept off the notch is drawn to the screen's very edges (Enum.SafeAreaCompatibility.FullscreenExtension). */
  grown(i, b) {
    const l = i.parent;
    if (!this.safe.any || l?.className !== "ScreenGui" || (this.v(l, "ScreenInsets") ?? 2) !== 1 || this.v(l, "SafeAreaCompatibility") === 0) return b;
    const a = this.place(l);
    return b.x <= a.x + 1 && b.y <= a.y + 1 && b.x + b.w >= a.x + a.w - 1 && b.y + b.h >= a.y + a.h - 1 ? { x: Math.min(0, b.x), y: Math.min(0, b.y), w: Math.max(innerWidth, b.w), h: Math.max(innerHeight, b.h), s: b.s } : b;
  }
  canvasOf(l) {
    if (l.className === "BillboardGui") { const [[sx, ox], [sy, oy]] = this.v(l, "Size") ?? [[0, 0], [0, 0]]; return [sx * 50 + ox, sy * 50 + oy]; }
    const part = this.adornee(l), size = part?.p.size ?? [1, 1, 1], f = this.v(l, "Face") ?? 5, [w, h] = f === 0 || f === 3 ? [size[2], size[1]] : f === 1 || f === 4 ? [size[0], size[2]] : [size[0], size[1]];
    if ((this.v(l, "SizingMode") ?? 0) === 1) { const k = this.v(l, "PixelsPerStud") ?? 50; return [w * k, h * k]; }
    return this.v(l, "CanvasSize") ?? [800, 600];
  }
  adornee(l) { const a = l.p.Adornee ? this.world.byId.get(l.p.Adornee) : l.parent; return a && this.api.isA(a.className, "Model") ? this.world.byId.get(a.p.PrimaryPart) ?? [...(a.children ?? [])].find((c) => c.p.size) ?? null : a; }
  scaleOf(i) { const u = this.one(i, "UIScale"); return u ? this.v(u, "Scale") ?? 1 : 1; }
  /** An object's place in its layer: { x, y, w, h, s: how much its insides' offsets are scaled }. In screen pixels for ScreenGuis. */
  place(i) {
    const kind = this.kind(i);
    if (kind === 1) { if (i.at !== undefined && i.atStamp === i.stamp) return i.at; i.atStamp = i.stamp; return (i.at = this.layerBox(i)); }
    const layer = this.layerOf(i);
    if (!layer) return { x: 0, y: 0, w: this.v(i, "Size")?.[0][1] ?? 0, h: this.v(i, "Size")?.[1][1] ?? 0, s: 1 };
    if (i.at && i.atStamp === layer.stamp) return i.at;
    const up = this.holder(i);
    if (!up) return { x: 0, y: 0, w: 0, h: 0, s: 1 };
    const inner = this.inside(up), layout = this.layout(up);
    if (layout) { this.arrange(up, layout, inner, layer.stamp); if (i.at && i.atStamp === layer.stamp) return i.at; }
    const [w, h] = this.size(i, inner), pos = this.v(i, "Position"), anchor = this.v(i, "AnchorPoint") ?? [0, 0];
    return this.keep(i, layer.stamp, inner.x + pos[0][0] * inner.w + pos[0][1] * inner.s - anchor[0] * w, inner.y + pos[1][0] * inner.h + pos[1][1] * inner.s - anchor[1] * h, w, h, inner.s);
  }
  keep(i, stamp, x, y, w, h, s) { i.atStamp = stamp; return (i.at = { x, y, w, h, s: s * this.scaleOf(i) }); }
  /** What it is placed in: the nearest object or layer above it (folders don't count). */
  holder(i) { for (let e = i.parent; e; e = e.parent) if (this.kind(e) === 1 || this.kind(e) === 2) return e; return null; }
  /** Where its insides go: its box without the padding; a ScrollingFrame's canvas. */
  inside(i) {
    const b = this.place(i);
    let { x, y, w, h } = b;
    if (i.className === "ScrollingFrame") { const c = this.canvas(i), at = this.scrolled(i, c); x += c.lead - at[0]; y -= at[1]; w = c.ow; h = c.oh; } // (scales count from the canvas before it grew around its content)
    const box = this.padded(i, x, y, w, h, b.s);
    if (i.className === "ScrollingFrame") box.scrolls = true;
    return box;
  }
  padded(i, x, y, w, h, s) {
    const p = this.one(i, "UIPadding");
    if (!p) return { x, y, w, h, s };
    const of = (n, size) => { const u = this.v(p, n) ?? [0, 0]; return u[0] * size + u[1] * s; }, l = of("PaddingLeft", w), r = of("PaddingRight", w), t = of("PaddingTop", h), o = of("PaddingBottom", h);
    return { x: x + l, y: y + t, w: Math.max(0, w - l - r), h: Math.max(0, h - t - o), s, px: l + r, py: t + o };
  }
  objects(i) { const out = []; const visit = (e) => { if (e.children) for (const c of e.children) { const k = this.kind(c); if (k === 2) out.push(c); else if (c.className === "Folder") visit(c); } }; visit(i); return out; }
  layout(i) { if (i.children) for (const c of i.children) if (c.className === "UIListLayout" || c.className === "UIGridLayout" || c.className === "UIPageLayout" || c.className === "UITableLayout") return c; return null; }
  size(i, inner) {
    const u = this.v(i, "Size"), by = this.v(i, "SizeConstraint") ?? 0, own = this.scaleOf(i);
    const W = by === 2 ? inner.h : inner.w, H = by === 1 ? inner.w : inner.h;
    let w = (u[0][0] * W + u[0][1] * inner.s) * own, h = (u[1][0] * H + u[1][1] * inner.s) * own;
    const auto = this.v(i, "AutomaticSize") ?? 0;
    if (auto) {
      const [cw, ch] = this.wanted(i, w, h, inner.s * own, auto);
      if (auto & 1) w = Math.max(w, cw);
      if (auto & 2) h = Math.max(h, ch);
    }
    return this.limited(i, w, h, inner);
  }
  limited(i, w, h, inner) {
    if (i.children) {
      const c = this.one(i, "UISizeConstraint");
      if (c) { const lo = this.v(c, "MinSize") ?? [0, 0], hi = this.v(c, "MaxSize") ?? [Infinity, Infinity]; w = Math.max(lo[0], Math.min(hi[0], w)); h = Math.max(lo[1], Math.min(hi[1], h)); }
      const a = this.one(i, "UIAspectRatioConstraint");
      if (a) {
        const k = this.v(a, "AspectRatio") || 1, byWidth = (this.v(a, "DominantAxis") ?? 0) === 0;
        if ((this.v(a, "AspectType") ?? 0) === 0) { if (w > h * k) w = h * k; else h = w / k; }
        else if (byWidth) { w = Math.min(w, inner.w, inner.h * k); h = w / k; } else { h = Math.min(h, inner.h, inner.w / k); w = h * k; }
      }
    }
    return [Math.max(0, w), Math.max(0, h)];
  }
  /** AutomaticSize: how much its text and its children need. */
  wanted(i, w, h, s, auto) {
    let cw = 0, ch = 0;
    const box = this.padded(i, 0, 0, w, h, s), pw = box.px ?? 0, ph = box.py ?? 0;
    if (this.v(i, "Text") !== undefined) { const t = this.textOf(i), list = lines(t.runs, t.font, t.size, this.v(i, "TextWrapped") && !(auto & 1 && w === 0) ? (auto & 1 ? Infinity : box.w) : Infinity); [cw, ch] = extent(list, this.v(i, "LineHeight") ?? 1); cw = Math.ceil(cw); }
    const kids = this.objects(i).filter((c) => this.v(c, "Visible") !== false), layout = this.layout(i);
    if (kids.length) {
      // Sizes that are a share of a side that adapts count from what it is without them.
      if (layout) { const [x, y] = this.flow(i, layout, box, kids).content; cw = Math.max(cw, x); ch = Math.max(ch, y); }
      else for (const c of kids) { const [x, y] = this.size(c, box), p = this.v(c, "Position"), a = this.v(c, "AnchorPoint") ?? [0, 0]; cw = Math.max(cw, p[0][0] * box.w + p[0][1] * s - a[0] * x + x); ch = Math.max(ch, p[1][0] * box.h + p[1][1] * s - a[1] * y + y); }
    }
    return [cw + pw, ch + ph];
  }
  sorted(layout, kids) {
    const by = this.v(layout, "SortOrder") ?? 2, list = kids.map((c, n) => [c, n]);
    if (by === 0) list.sort((a, b) => ((a[0].p.Name ?? a[0].className) < (b[0].p.Name ?? b[0].className) ? -1 : (a[0].p.Name ?? a[0].className) > (b[0].p.Name ?? b[0].className) ? 1 : a[1] - b[1]));
    else list.sort((a, b) => (a[0].p.LayoutOrder ?? 0) - (b[0].p.LayoutOrder ?? 0) || a[1] - b[1]);
    return list.map(([c]) => c);
  }
  /** A layout's work: { places: [[object, x, y, w, h]] from the corner of its box, content: [w, h] }. */
  flow(i, layout, box, kids = this.objects(i).filter((c) => this.v(c, "Visible") !== false)) {
    kids = this.sorted(layout, kids);
    const across = (this.v(layout, "FillDirection") ?? (layout.className === "UIListLayout" ? 1 : 0)) === 0, places = [];
    const ha = this.v(layout, "HorizontalAlignment") ?? 1, va = this.v(layout, "VerticalAlignment") ?? 1; // 0 centre, 1 start, 2 end
    const shift = (align, room, size) => (box.scrolls && size > room ? 0 : align === 0 ? (room - size) / 2 : align === 2 ? room - size : 0);
    if (layout.className === "UIGridLayout") {
      const cell = this.v(layout, "CellSize") ?? [[0, 100], [0, 100]], gap = this.v(layout, "CellPadding") ?? [[0, 5], [0, 5]];
      let w = cell[0][0] * box.w + cell[0][1] * box.s, h = cell[1][0] * box.h + cell[1][1] * box.s;
      [w, h] = this.limited(layout, w, h, box);
      const gx = gap[0][0] * box.w + gap[0][1] * box.s, gy = gap[1][0] * box.h + gap[1][1] * box.s, most = this.v(layout, "FillDirectionMaxCells") || Infinity;
      const room = across ? box.w : box.h, step = across ? w + gx : h + gy, line = Math.max(1, Math.min(most, Math.floor((room + (across ? gx : gy) + 0.01) / Math.max(1e-3, step))));
      const n = kids.length, a = Math.min(line, n), b = Math.ceil(n / line), cols = across ? a : b, rows = across ? b : a, W = n ? cols * w + (cols - 1) * gx : 0, H = n ? rows * h + (rows - 1) * gy : 0, corner = this.v(layout, "StartCorner") ?? 0;
      layout.cells = [cols, rows]; layout.cell = [w, h];
      kids.forEach((c, k) => {
        let x = across ? k % line : Math.floor(k / line), y = across ? Math.floor(k / line) : k % line;
        const inLine = across ? Math.min(line, n - y * line) : Math.min(line, n - x * line);
        const wide = across ? inLine * w + (inLine - 1) * gx : W, high = across ? H : inLine * h + (inLine - 1) * gy;
        if (corner & 1) x = (across ? inLine : cols) - 1 - x;
        if (corner & 2) y = (across ? rows : inLine) - 1 - y;
        places.push([c, shift(ha, box.w, wide) + x * (w + gx), shift(va, box.h, high) + y * (h + gy), w, h]);
      });
      return { places, content: [W, H] };
    }
    if (layout.className === "UIPageLayout") {
      const gap = this.v(layout, "Padding") ?? [0, 0], g = gap[0] * (across ? box.w : box.h) + gap[1] * box.s, now = layout.scroll ?? layout.index ?? 0;
      layout.pages = kids;
      kids.forEach((c, k) => { const [w, h] = this.size(c, box); places.push([c, shift(ha, box.w, w) + (across ? (k - now) * (box.w + g) : 0), shift(va, box.h, h) + (across ? 0 : (k - now) * (box.h + g)), w, h]); });
      return { places, content: [box.w, box.h] };
    }
    if (layout.className === "UITableLayout") {
      let y = 0, wide = 0; const gap = this.v(layout, "Padding") ?? [[0, 0], [0, 0]], g = gap[1]?.[1] ?? 0;
      for (const c of kids) { const [w, h] = this.size(c, box); places.push([c, 0, y, this.v(layout, "FillEmptySpaceColumns") ? box.w : w, h]); y += h + g; wide = Math.max(wide, w); }
      return { places, content: [wide, Math.max(0, y - g)] };
    }
    // A list: one after the other, in lines when it wraps.
    const pad = this.v(layout, "Padding") ?? [0, 0], main = across ? box.w : box.h, side = across ? box.h : box.w, gap = pad[0] * main + pad[1] * box.s;
    const flexMain = this.v(layout, across ? "HorizontalFlex" : "VerticalFlex") ?? 0, flexSide = this.v(layout, across ? "VerticalFlex" : "HorizontalFlex") ?? 0, wraps = this.v(layout, "Wraps") === true;
    const all = []; let line = { items: [], long: 0, deep: 0 };
    for (const c of kids) {
      const [w, h] = this.size(c, box), long = across ? w : h, deep = across ? h : w;
      if (wraps && line.items.length && line.long + gap + long > main + 0.01) { all.push(line); line = { items: [], long: 0, deep: 0 }; }
      line.long += (line.items.length ? gap : 0) + long; line.deep = Math.max(line.deep, deep); line.items.push({ c, long, deep });
    }
    if (line.items.length) all.push(line);
    const deepAll = all.reduce((n, l) => n + l.deep, 0) + Math.max(0, all.length - 1) * gap, longest = Math.max(0, ...all.map((l) => l.long));
    let at = shift(across ? va : ha, side, deepAll);
    for (const l of all) {
      let free = main - l.long, between = gap, start = 0;
      const flex = l.items.map(({ c }) => { const f = this.one(c, "UIFlexItem"), mode = f ? this.v(f, "FlexMode") ?? 0 : flexMain === 1 ? 3 : 0; return mode === 4 ? [this.v(f, "GrowRatio") ?? 0, this.v(f, "ShrinkRatio") ?? 0] : [mode & 1, mode >> 1]; });
      // (Enum.UIFlexMode: None, Grow, Shrink, Fill, Custom; [grow, shrink])
      const grow = flex.reduce((n, [g]) => n + g, 0), shrink = flex.reduce((n, [, s], k) => n + s * l.items[k].long, 0);
      if (free > 0 && grow > 0) { l.items.forEach((e, k) => { e.long += (free * flex[k][0]) / grow; }); free = 0; }
      else if (free < 0 && shrink > 0) { l.items.forEach((e, k) => { e.long = Math.max(0, e.long + (free * flex[k][1] * e.long) / shrink); }); free = 0; }
      if (free > 0 && flexMain >= 2) { const n = l.items.length; if (flexMain === 3) between += n > 1 ? free / (n - 1) : 0; else if (flexMain === 2) { between += free / n; start = free / n / 2; } else { between += free / (n + 1); start = free / (n + 1); } }
      else start = shift(across ? ha : va, main, l.items.reduce((n, e) => n + e.long, 0) + gap * (l.items.length - 1));
      const deepLine = flexSide === 1 && all.length === 1 ? side : l.deep;
      if (flexSide === 1 && all.length === 1) at = 0;
      for (const e of l.items) {
        const align = this.v(layout, "ItemLineAlignment") ?? 0, room = wraps || flexSide === 1 ? deepLine : side, deep = flexSide === 1 || align === 4 ? deepLine : e.deep;
        const off = wraps || flexSide === 1 ? at + (align === 2 ? (deepLine - deep) / 2 : align === 3 ? deepLine - deep : 0) : shift(across ? va : ha, room, deep);
        places.push(across ? [e.c, start, off, e.long, deep] : [e.c, off, start, deep, e.long]);
        start += e.long + between;
      }
      at += l.deep + gap;
    }
    return { places, content: across ? [longest, deepAll] : [deepAll, longest] };
  }
  arrange(i, layout, inner, stamp) {
    if (layout.did === stamp) return;
    layout.did = stamp;
    const { places, content } = this.flow(i, layout, inner);
    layout.content = content;
    for (const [c, x, y, w, h] of places) this.keep(c, stamp, inner.x + x, inner.y + y, w, h, inner.s);
  }
  // ---- what scripts ask ---------------------------------------------------------------------------
  /** AbsolutePosition and AbsoluteSize: from under the top bar, as Roblox counts. */
  box(i) { const b = this.place(i), l = this.layerOf(i), top = l?.className === "ScreenGui" ? this.inset : 0; let r = 0; for (let e = i; e && this.kind(e) === 2; e = e.parent) r += e.p.Rotation ?? 0; return { x: b.x, y: b.y - top, w: b.w, h: b.h, r }; }
  canvas(i) {
    const layer = this.layerOf(i), b = this.place(i);
    if (i.canvasStamp === layer?.stamp && i.canvasBox) return i.canvasBox;
    // Its size counts from what the frame itself is in, and is never less than the frame.
    const u = this.v(i, "CanvasSize") ?? [[0, 0], [2, 0]], up = this.holder(i), out = up ? this.inside(up) : b, own = this.scaleOf(i), thick = this.v(i, "ScrollBarThickness") ?? 12;
    const w = u[0][0] * out.w * own + u[0][1] * b.s, h = u[1][0] * out.h * own + u[1][1] * b.s, auto = this.v(i, "AutomaticCanvasSize") ?? 0, c = { lead: 0 };
    const fit = (ww, wh) => {
      c.ww = Math.max(0, ww); c.wh = Math.max(0, wh); c.ow = c.w = Math.max(c.ww, w); c.oh = c.h = Math.max(c.wh, h);
      if (auto) { const [x, y] = this.wanted(i, c.ow, c.oh, b.s, 0); if (auto & 1) c.w = Math.max(c.w, x); if (auto & 2) c.h = Math.max(c.h, y); }
    };
    fit(b.w, b.h);
    const bar = (name, over) => { const n = this.v(i, name) ?? 0; return n === 2 || (n === 1 && over) ? thick : 0; }, right = bar("VerticalScrollBarInset", c.h > c.wh + 0.5), low = bar("HorizontalScrollBarInset", c.w > c.ww + 0.5);
    if (right || low) { fit(b.w - right, b.h - low); if (this.v(i, "VerticalScrollBarPosition") === 1) c.lead = right; }
    i.canvasStamp = layer?.stamp; i.canvasBox = c;
    return c;
  }
  most(i) { const c = this.canvas(i); return [Math.max(0, c.w - c.ww), Math.max(0, c.h - c.wh)]; }
  /** How far it is scrolled, with what a finger pulled it past its end. */
  scrolled(i, c) { const at = i.p.CanvasPosition ?? [0, 0], more = i.stretch; return [clamp(at[0], 0, Math.max(0, c.w - c.ww)) + (more ? more[0] : 0), clamp(at[1], 0, Math.max(0, c.h - c.wh)) + (more ? more[1] : 0)]; }
  scroll(i, to) { const most = this.most(i), v = [clamp(to[0], 0, most[0]), clamp(to[1], 0, most[1])], was = i.p.CanvasPosition ?? [0, 0]; if (Math.abs(was[0] - v[0]) < 0.01 && Math.abs(was[1] - v[1]) < 0.01) return false; this.world.put(i, "CanvasPosition", v); return true; }

  // ---- scrolling by hand ------------------------------------------------------------------------
  /** What a finger or the wheel scrolls there, the innermost first: nothing below something that takes the input. */
  scrollers(list) {
    const on = (i) => i.className === "ScrollingFrame" && this.v(i, "ScrollingEnabled") !== false, first = list.find((i) => on(i) || this.isButton(i) || i.className === "TextBox" || this.v(i, "Active") === true), out = [];
    for (let e = first; e && this.kind(e) !== 1; e = e.parent) if (on(e)) out.push(e);
    return out;
  }
  /** It can go that way (0 sideways, 1 up and down). */
  rolls(i, side) { const way = this.v(i, "ScrollingDirection") ?? 4; return way !== (side ? 1 : 2) && (this.most(i)[side] > 0.5 || this.v(i, "ElasticBehavior") === 1); }
  /** A finger moved by dx, dy: past an end it follows half as far. */
  pull(i, dx, dy) {
    const most = this.most(i), at = i.p.CanvasPosition ?? [0, 0], was = i.stretch ?? [0, 0], to = [at[0], at[1]], past = [0, 0], springs = (this.v(i, "ElasticBehavior") ?? 0) !== 2;
    [dx, dy].forEach((d, k) => { if (!this.rolls(i, k)) return; const want = clamp(at[k], 0, most[k]) + was[k] * 2 - d; to[k] = clamp(want, 0, most[k]); if (springs) past[k] = (want - to[k]) / 2; });
    i.stretch = past[0] || past[1] ? past : null;
    if (!this.scroll(i, to) && (past[0] !== was[0] || past[1] !== was[1])) this.slid(i);
  }
  /** Lets it go on: at a speed (points a second, a finger's), or to a place (a wheel's step). */
  glide(i, speed, by) {
    const at = i.p.CanvasPosition ?? [0, 0];
    if (speed) { if (Math.hypot(...speed) > 30 || i.stretch) this.glides.set(i, { speed: speed.map((v, k) => (this.rolls(i, k) ? v : 0)), last: at }); return; }
    const most = this.most(i), g = this.glides.get(i), from = g?.to ?? at;
    this.glides.set(i, { to: [clamp(from[0] + by[0], 0, most[0]), clamp(from[1] + by[1], 0, most[1])], last: at });
  }
  still(i) { this.glides.delete(i); }
  /** Once a frame. */
  gliding(dt) {
    for (const [i, g] of this.glides) {
      const at = i.p.CanvasPosition ?? [0, 0];
      if (i.gone || at[0] !== g.last[0] || at[1] !== g.last[1]) { this.glides.delete(i); i.stretch = null; continue; } // (a script put it somewhere)
      if (g.to) { const k = 1 - Math.exp(-dt * 20), next = g.to.map((v, n) => (Math.abs(v - at[n]) < 0.5 ? v : at[n] + (v - at[n]) * k)); this.scroll(i, next); if (next[0] === g.to[0] && next[1] === g.to[1]) this.glides.delete(i); }
      else {
        const slow = Math.exp(-dt * 3);
        if (i.stretch) { const back = Math.exp(-dt * 14), s = i.stretch.map((v) => (Math.abs(v * back) < 0.4 ? 0 : v * back)); i.stretch = s[0] || s[1] ? s : null; this.slid(i); }
        g.speed = g.speed.map((v) => v * slow);
        const moved = this.scroll(i, [at[0] + g.speed[0] * dt, at[1] + g.speed[1] * dt]);
        if (!i.stretch && (!moved || Math.hypot(...g.speed) < 12)) this.glides.delete(i);
      }
      g.last = i.p.CanvasPosition ?? [0, 0];
    }
  }
  /** The scroll bar under a point, if any: { i, side, ... } for slide(). */
  barAt(x, y, list) {
    for (const i of this.scrollers(list)) for (const side of [1, 0]) {
      const e = i.layers?.[side ? "bar" : "bar2"], r = e?.getBoundingClientRect(), all = i.el?.getBoundingClientRect();
      if (!r || !(side ? x >= r.left && x <= r.right && y >= all.top && y <= all.bottom : y >= r.top && y <= r.bottom && x >= all.left && x <= all.right)) continue;
      const long = side ? r.height : r.width, from = side ? r.top : r.left, at = side ? y : x, room = (side ? all.height : all.width) - long, grab = { i, side, room, at, start: (i.p.CanvasPosition ?? [0, 0])[side] };
      if (at < from || at > from + long) { grab.start = clamp((at - long / 2 - (side ? all.top : all.left)) / Math.max(1, room), 0, 1) * this.most(i)[side]; this.slide(grab, x, y); }
      return grab;
    }
    return null;
  }
  slide(g, x, y) { const to = [...(g.i.p.CanvasPosition ?? [0, 0])]; to[g.side] = g.start + (((g.side ? y : x) - g.at) / Math.max(1, g.room)) * this.most(g.i)[g.side]; this.still(g.i); this.scroll(g.i, to); }

  content(layout) { const up = layout.parent; if (!up || this.kind(up) === 3 || !this.kind(up)) return [0, 0]; const l = this.layerOf(up); if (!l) return [0, 0]; this.arrange(up, layout, this.inside(up), l.stamp); return layout.content ?? [0, 0]; }
  cells(layout) { this.content(layout); return layout.cells ?? [0, 0]; }
  cell(layout) { this.content(layout); return layout.cell ?? [0, 0]; }
  state(i) { return i === this.hot ? (this.down === i ? 2 : 1) : 0; }
  measure(text, size, font, box, own) { const f = own ?? (font instanceof Val ? fontOf(font.v) : null) ?? { family: "SourceSansPro", weight: 400, style: 0 }; const list = lines([[text, {}]], f, size, box?.[0] || Infinity), [w, h] = extent(list); return [Math.ceil(w), Math.min(box?.[1] || Infinity, h)]; }
  textOf(i) {
    const text = String(i.className === "TextBox" && !(i.p.Text ?? "") && this.typing !== i ? this.v(i, "PlaceholderText") ?? "" : this.v(i, "Text") ?? ""), font = this.v(i, "FontFace");
    if (i.textKey !== text || i.textRich !== this.v(i, "RichText")) { i.textKey = text; i.textRich = this.v(i, "RichText"); i.runs = (i.textRich && rich(text)) || [[text, {}]]; }
    return { runs: i.runs, font, size: this.v(i, "TextSize") ?? 14 };
  }
  textSize(i) { const s = this.setText(i, this.place(i)); return [s.w, s.h]; }
  textFits(i) { const b = this.place(i), s = this.setText(i, b); return s.w <= b.w + 0.5 && s.h <= b.h + 0.5; }
  /** A text's lines and size in its box. */
  setText(i, b) {
    const t = this.textOf(i), wrap = this.v(i, "TextWrapped") === true, isScaled = this.v(i, "TextScaled") === true, high = this.v(i, "LineHeight") ?? 1, f = face(t.font);
    const p = this.padded(i, 0, 0, b.w, b.h, b.s), c = isScaled ? this.one(i, "UITextSizeConstraint") : null, least = c ? this.v(c, "MinTextSize") ?? 1 : 1, most = c ? this.v(c, "MaxTextSize") ?? 100 : 100;
    const cut = this.v(i, "TextTruncate") ?? 0, key = `${p.w}|${p.h}|${t.size}|${wrap}|${isScaled}|${high}|${f.em ?? 0}|${f.css}|${b.s}|${least}|${most}|${cut}`;
    if (i.setKey === key && i.setRuns === t.runs) return i.set;
    let size = t.size * b.s;
    if (isScaled) size = p.w > 0 && p.h > 0 ? scaled(t.runs, t.font, p.w, p.h, high, least, most) : 1;
    let list = lines(t.runs, t.font, size, wrap || isScaled ? Math.max(1, p.w) : Infinity);
    if (cut && list.some((l) => l.w > p.w + 0.5)) list = list.map((l) => (l.w <= p.w + 0.5 ? l : { ...l, cut: true }));
    if (cut && wrap && list.length * size * high > p.h && list.length > 1) { const n = Math.max(1, Math.floor(p.h / (size * high))); if (n < list.length) { list = list.slice(0, n); const last = list[n - 1]; last.parts = [...last.parts.map((q) => [...q]), ["…", last.parts.at(-1)?.[1] ?? {}]]; } }
    const [w, h] = extent(list, high);
    i.setKey = key; i.setRuns = t.runs;
    return (i.set = { size, list, w, h, font: t.font, high, pad: p });
  }

  // ---- drawing ----------------------------------------------------------------------------------------
  /** Draws what changed. Called once a frame. */
  draw() {
    const mine = this.stage.playerGui();
    const was = this.now ?? 0;
    this.now = performance.now();
    if (this.glides.size) this.gliding(Math.min(0.05, (this.now - was) / 1000));
    for (const l of this.layers) {
      if (l.gone) { this.drop(l); continue; }
      const inMine = mine && l.parent && this.under(l, mine);
      if (l.className === "ScreenGui" || l.className === "GuiMain") {
        const on = inMine && this.v(l, "Enabled") !== false && !this.asleep;
        if (!on) { if (l.el) { l.el.remove(); l.el = null; } l.dirty = true; continue; }
        this.fresh(l, this.v(l, "DisplayOrder") ?? 0);
      } else this.floating(l, inMine);
    }
    if (this.watched.size) for (const i of this.watched) this.watch(i);
    if (this.typing) this.fitInput();
    if (this.modals.size) { for (const i of this.modals) if (i.gone || this.v(i, "Modal") !== true) this.modals.delete(i); }
    const free = [...this.modals].some((i) => i.el?.isConnected);
    if (free !== this.modal) { this.modal = free; const c = this.stage.controls; if (c) { c.modal = free; c.holdMouse(); } }
  }
  /** Draws a layer as far as it changed. */
  fresh(l, order) {
    if (l.dirty || !l.el) { this.layer(l, order); return; }
    if (!l.marks?.size) return;
    const marks = [...l.marks];
    l.marks.clear();
    this.global = (this.v(l, "ZIndexBehavior") ?? 0) === 0;
    for (const [i, deep] of marks) {
      if (i.gone || !i.el?.isConnected) continue; // (not on screen: drawn when it comes back)
      const b = this.place(i);
      this.paint(i, this.from(this.holder(i)), b);
      if (deep && i.children) this.kids(i, this.hold(i, b), this.from(i));
    }
  }
  under(i, root) { for (let e = i; e; e = e.parent) if (e === root) return true; return false; }
  layer(l, order) {
    l.dirty = false; l.marks?.clear();
    if (!l.el) { l.el = document.createElement("div"); l.el.className = "g"; this.element.append(l.el); }
    const s = `z-index:${clamp(order, -1e6, 1e6) + 1e6}`;
    if (l.css !== s) l.el.style.cssText = l.css = s;
    this.global = (this.v(l, "ZIndexBehavior") ?? 0) === 0;
    this.kids(l, l.el, FROM);
  }
  /** Where the elements of something's insides count from: its corner; a ScrollingFrame's page. */
  from(i) {
    if (this.kind(i) === 1) return FROM;
    const b = this.grown(i, this.place(i));
    if (i.className !== "ScrollingFrame") return b;
    const c = this.canvas(i), at = this.scrolled(i, c);
    return { x: b.x + c.lead - at[0], y: b.y - at[1] };
  }
  /** The element its insides go in: its own, or what cuts them off at its sides (round corners only cut a CanvasGroup's). */
  hold(i, b) {
    const { el, layers } = i, scrolls = i.className === "ScrollingFrame", group = i.className === "CanvasGroup";
    if (!scrolls && !group && this.v(i, "ClipsDescendants") !== true) { if (layers.room) { el.append(...[...layers.room.children].filter((e) => e.of)); layers.room.remove(); layers.room = null; } return el; }
    if (!layers.room) {
      const inner = [...el.children].filter((e) => e.of), room = layers.room = div("r");
      if (scrolls) room.append((layers.page = div("r")));
      (layers.page ?? room).append(...inner); el.append(room);
    }
    let s = group ? `border-radius:${this.round(i, b).css};` : "";
    if (scrolls) {
      const c = this.canvas(i), at = this.scrolled(i, c), page = `inset:auto;overflow:visible;left:${px(c.lead - at[0])};top:${px(-at[1])};width:0;height:0;`;
      if (layers.page.css !== page) layers.page.style.cssText = layers.page.css = page;
      if (c.ww < b.w || c.wh < b.h) s = `inset:0 auto auto ${px(c.lead)};width:${px(c.ww)};height:${px(c.wh)};`;
    }
    if (layers.room.css !== s) layers.room.style.cssText = layers.room.css = s;
    return layers.page ?? layers.room;
  }
  /** Its rounded corners: how much, and as CSS (each corner can have its own). */
  round(i, b) {
    const c = this.one(i, "UICorner");
    if (!c) return SHARP;
    const all = this.v(c, "CornerRadius") ?? [0, 8], most = Math.min(b.w, b.h) / 2, of = (u) => clamp(u[0] * Math.min(b.w, b.h) + u[1] * b.s, 0, most), four = ["TopLeftRadius", "TopRightRadius", "BottomRightRadius", "BottomLeftRadius"].map((n) => of(c.p[n] ?? all));
    return { all: Math.max(...four), four, css: four.every((n) => n === four[0]) ? px(four[0]) : four.map(px).join(" ") };
  }
  kids(i, el, from) {
    const live = new Set();
    let before = null;
    for (const c of this.objects(i)) {
      if (this.v(c, "Visible") === false) continue;
      const at = this.place(c);
      this.object(c, el, from, at);
      live.add(c.el);
      if (before ? before.nextSibling !== c.el : c.el.parentNode !== el || c.el.previousSibling?.className === "g") { if (before) before.after(c.el); else { const first = [...el.children].find((e) => e.of); if (first !== c.el) el.insertBefore(c.el, first ?? null); } }
      before = c.el;
    }
    for (const e of [...el.children]) if (e.of && !live.has(e)) { this.forget(e.of); e.remove(); }
  }
  forget(i) { i.el = null; i.css = i.paintKey = null; if (i.children) for (const c of i.children) if (c.el) this.forget(c); else if (c.className === "Folder") this.forget(c); }
  object(i, parent, from, b) {
    if (!i.el) { i.el = document.createElement("div"); i.el.of = i; i.css = null; i.paintKey = null; i.layers = {}; }
    this.paint(i, from, b);
    if (i.el.parentNode !== parent) parent.append(i.el);
    if (i.children || i.layers.room) this.kids(i, this.hold(i, b), this.from(i));
  }
  /** Everything of an object but its insides. from: the corner its element counts from; place: its own. */
  paint(i, from, place) {
    const v = (k) => this.v(i, k), global = this.global, el = i.el, b = this.grown(i, place), slope = this.slope(i), round = this.round(i, b), strokes = this.strokes(i, b), edges = strokes.filter((s) => s.box);
    const group = i.className === "CanvasGroup" ? 1 - (v("GroupTransparency") ?? 0) : 1, turn = v("Rotation") ?? 0;
    let bg = v("BackgroundColor3") ?? [0.64, 0.64, 0.65]; const see = 1 - (v("BackgroundTransparency") ?? 0);
    if (this.hot === i && v("AutoButtonColor") && v("Active") !== false && see > 0) bg = bg.map((c) => c * (this.down === i ? 0.6 : 0.78));
    let css = `left:${px(b.x - from.x)};top:${px(b.y - from.y)};width:${px(b.w)};height:${px(b.h)};`;
    if (turn) css += `transform:rotate(${turn}deg);`;
    if (group < 1) css += `opacity:${group};`;
    const z = v("ZIndex") ?? 1;
    let paint = round.all ? `border-radius:${round.css};` : "";
    if (see > 0.001) paint += slope ? `background:${this.gradient(slope, bg, see, b)};` : `background:${rgb(bg, see)};`;
    // A plain outline is a shadow of the box; any other gets an element of its own.
    const edge = v("BorderSizePixel") ?? 1, only = edges.length === 1 ? edges[0] : null, plain = only && !only.slope && only.out === only.w && (round.all > 0 || only.join === 2 || only.w < 2.5);
    if (plain) paint += `box-shadow:0 0 0 ${px(only.w)} ${only.css};`;
    else if (edge > 0 && see > 0.001 && !round.all && !edges.length) paint += `box-shadow:${(v("BorderMode") ?? 0) === 2 ? "inset " : ""}0 0 0 ${edge}px ${rgb(v("BorderColor3") ?? [0.1, 0.16, 0.21], see)};`;
    if (global) { // every object of the layer in one order: the pictures are placed by ZIndex, not the holders
      let p = i.layers.paint;
      if (!p) { p = i.layers.paint = div("p"); el.prepend(p); }
      const s = `z-index:${z + 1000};${paint}`;
      if (p.css !== s) p.style.cssText = p.css = s;
    } else css += `z-index:${z + 1000};isolation:isolate;${paint}`;
    if (i.css !== css) el.style.cssText = i.css = css;
    const body = i.layers.paint ?? el;
    if (v("Image") !== undefined || i.p.ImageContent !== undefined) this.image(i, body, b, round, slope);
    this.edges(i, body, plain ? [] : edges, round, b);
    if (v("Text") !== undefined) this.text(i, body, b, strokes, slope);
    if (i.layers.room) this.hold(i, b);
    if (i.className === "ScrollingFrame") this.bars(i, el, b);
    if (i.className === "ViewportFrame") this.stage.viewports?.place(i, body);
    if (v("Modal") === true) this.modals.add(i);
  }
  /** The gradient on something, when it is on. */
  slope(i) { const g = this.one(i, "UIGradient"); return g && this.v(g, "Enabled") !== false ? g : null; }
  /** Its UIStrokes: { w: how thick, out: how far past its box, c, a, css, join, slope, box: around the box and not the text }. */
  strokes(i, b) {
    let out = NONE;
    if (i.children) for (const s of i.children) if (s.className === "UIStroke" && this.v(s, "Enabled") !== false) {
      const box = (this.v(s, "ApplyStrokeMode") ?? 0) === 1 || this.v(i, "Text") === undefined, a = 1 - (this.v(s, "Transparency") ?? 0);
      const least = Math.min(b.w, b.h), w = (this.v(s, "Thickness") ?? 1) * ((this.v(s, "StrokeSizingMode") ?? 0) === 1 ? (box ? least : i.set?.size ?? this.v(i, "TextSize") ?? 14) : b.s), off = this.v(s, "BorderOffset") ?? [0, 0], at = this.v(s, "BorderStrokePosition") ?? 0;
      if (a <= 0.001 || w <= 0) continue;
      const c = this.v(s, "Color") ?? [0, 0, 0];
      if (out === NONE) out = [];
      out.push({ s, w, c, a, box, css: rgb(c, a), join: this.v(s, "LineJoinMode") ?? 0, slope: this.slope(s), out: (at === 0 ? w : at === 1 ? w / 2 : 0) + off[0] * least + off[1] * b.s, z: this.v(s, "ZIndex") ?? 1 });
    }
    return out.length > 1 ? out.sort((x, y) => x.z - y.z) : out;
  }
  /** Outlines that a shadow can't be: in the middle of the edge or inside it, moved out, with a gradient, round at sharp corners. */
  edges(i, body, list, round, b) {
    const have = i.layers.edges ?? NONE;
    if (!list.length && !have.length) return;
    while (have.length > list.length) have.pop().remove();
    if (list.length && have === NONE) i.layers.edges = [];
    list.forEach((k, n) => {
      const e = i.layers.edges[n] ??= body.appendChild(div("p")), turn = round.all ? round.four.map((r) => px(Math.max(0, r + k.out))).join(" ") : k.join === 0 ? px(Math.max(0, k.out)) : "0";
      let s = `inset:${px(-k.out)};border-radius:${turn};border:${px(k.w)} solid `;
      s += k.slope ? `transparent;background:${this.gradient(k.slope, k.c, k.a, { w: b.w + k.out * 2, h: b.h + k.out * 2 })} border-box;-webkit-mask:linear-gradient(#000 0 0) padding-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;` : `${k.css};`;
      if (e.css !== s) e.style.cssText = e.css = s;
    });
  }
  /** A UIGradient over a box: along its Rotation, moved by its Offset (shares of the box). paint(colour, alpha) says what a stop looks like. */
  stops(g, b, paint) {
    const colours = this.v(g, "Color") ?? [[0, 1, 1, 1], [1, 1, 1, 1]], clear = this.v(g, "Transparency") ?? [[0, 0, 0], [1, 0, 0]], at = (list, t) => { for (let k = 1; k < list.length; k++) if (t <= list[k][0]) return mix(0, list[k - 1].slice(1), list[k].slice(1), clamp((t - list[k - 1][0]) / Math.max(1e-6, list[k][0] - list[k - 1][0]), 0, 1)); return list.at(-1).slice(1); };
    const angle = this.v(g, "Rotation") ?? 0, [dx, dy] = [Math.cos((angle * Math.PI) / 180) * b.w, Math.sin((angle * Math.PI) / 180) * b.h], move = this.v(g, "Offset") ?? [0, 0], offset = (move[0] * dx + move[1] * dy) / (Math.abs(dx) + Math.abs(dy) || 1);
    const stops = [...new Set([...colours, ...clear].map((k) => k[0]))].sort((x, y) => x - y);
    return `linear-gradient(${angle + 90}deg,${stops.map((t) => `${paint(at(colours, t), 1 - at(clear, t)[0])} ${Math.round((t + offset) * 1000) / 10}%`).join()})`;
  }
  gradient(g, bg, see, b) { return this.stops(g, b, (c, a) => rgb(bg.map((v, n) => v * c[n]), see * a)); }
  image(i, body, b, round, gradient) {
    const v = (k) => this.v(i, k), key = this.api.of(i.className).props.get("Image")?.key ?? "Image";
    let src = v(key);
    if (this.hot === i && i.className === "ImageButton") src = (this.down === i ? this.v(i, this.api.of("ImageButton").props.get("PressedImage").key) : null) || this.v(i, this.api.of("ImageButton").props.get("HoverImage").key) || src;
    const p = src ? picture(src) : null, alpha = 1 - (v("ImageTransparency") ?? 0);
    let e = i.layers.image;
    if (p && !p.ok && !p.failed) (p.wait ??= new Set()).add(i);
    if (!p?.ok || alpha <= 0.001) { if (e) { e.remove(); i.layers.image = null; } return; }
    if (!e) { e = i.layers.image = document.createElement("div"); e.className = "p"; body.prepend(e); }
    let c = v("ImageColor3") ?? [1, 1, 1];
    const sliced = (v("ScaleType") ?? 0) === 1;
    if (gradient && sliced) { const k = this.v(gradient, "Color"); if (k?.length) c = c.map((n, x) => n * (k[0][x + 1] + k.at(-1)[x + 1]) / 2); } // (a picture in nine pieces gets the middle of the colours)
    if (this.hot === i && v("AutoButtonColor") && i.className === "ImageButton") c = c.map((n) => n * (this.down === i ? 0.6 : 0.8));
    const white = c.every((n) => n > 0.985), type = v("ScaleType") ?? 0, off = v("ImageRectOffset") ?? [0, 0], rect = v("ImageRectSize") ?? [0, 0], part = rect[0] > 0 && rect[1] > 0;
    let s = `${round.all ? `border-radius:${round.css};` : ""}${alpha < 1 ? `opacity:${alpha};` : ""}${v("ResampleMode") === 1 ? "image-rendering:pixelated;" : ""}`;
    if (type === 1) {
      const [x0, y0, x1, y1] = v("SliceCenter") ?? [0, 0, 0, 0], k = (v("SliceScale") ?? 1) * b.s, W = part ? rect[0] : p.w, H = part ? rect[1] : p.h, cut = [y0, W - x1, H - y1, x0].map((n) => Math.max(0, n));
      const fit = Math.min(1, b.w / Math.max(1, (cut[1] + cut[3]) * k), b.h / Math.max(1, (cut[0] + cut[2]) * k));
      const url = white && !part ? p.url : tinted(p, c, part ? [...off, ...rect] : null);
      s += `box-sizing:border-box;border-style:solid;border-color:transparent;border-width:${cut.map((n) => px(n * k * fit)).join(" ")};border-image:url("${url}") ${cut.join(" ")} fill / ${cut.map((n) => px(n * k * fit)).join(" ")} stretch;`;
    } else {
      let size, at = "center", repeat = "no-repeat";
      if (part) {
        let kx = b.w / rect[0], ky = b.h / rect[1], x = 0, y = 0, w = b.w, h = b.h;
        if (type === 3 || type === 4) { kx = ky = type === 3 ? Math.min(kx, ky) : Math.max(kx, ky); w = rect[0] * kx; h = rect[1] * ky; x = (b.w - w) / 2; y = (b.h - h) / 2; }
        size = `${px(p.w * kx)} ${px(p.h * ky)}`; at = `${px(x - off[0] * kx)} ${px(y - off[1] * ky)}`;
        if (type === 3) s += `clip-path:inset(${px(y)} ${px(x)});`;
      } else if (type === 2) { const t = v("TileSize") ?? [[1, 0], [1, 0]]; size = `${px(t[0][0] * b.w + t[0][1] * b.s)} ${px(t[1][0] * b.h + t[1][1] * b.s)}`; at = "0 0"; repeat = "repeat"; }
      else size = type === 3 ? "contain" : type === 4 ? "cover" : "100% 100%";
      if (gradient) {
        const shape = `url("${p.url}") ${at} / ${size} ${repeat}`, fades = this.v(gradient, "Transparency")?.some((k) => k[1] > 0), cut = `${shape}${fades ? `,${this.stops(gradient, b, (_, a) => `rgba(0,0,0,${a})`)}` : ""}`;
        s += `background:${this.stops(gradient, b, (k) => rgb(c.map((n, x) => n * k[x])))},${shape};background-blend-mode:multiply;-webkit-mask:${cut};mask:${cut};${fades ? "-webkit-mask-composite:source-in;mask-composite:intersect;" : ""}`;
      } else s += `background:${white ? "" : `${rgb(c)} `}url("${p.url}") ${at} / ${size} ${repeat};`;
      if (!white && !gradient) s += `background-blend-mode:multiply;-webkit-mask:url("${p.url}") ${at} / ${size} ${repeat};mask:url("${p.url}") ${at} / ${size} ${repeat};`;
    }
    if (e.css !== s) e.style.cssText = e.css = s;
  }
  text(i, body, b, strokes, gradient) {
    const v = (k) => this.v(i, k), alpha = 1 - (v("TextTransparency") ?? 0);
    let e = i.layers.text;
    const t = this.typing === i ? null : this.setText(i, b);
    if (!t || alpha <= 0.001 || !i.textKey) { if (e) { e.remove(); i.layers.over?.remove(); i.layers.text = i.layers.over = null; i.paintKey = null; } return; }
    if (!e) { e = i.layers.text = document.createElement("div"); e.className = "t"; body.append(e); i.paintKey = null; }
    const empty = i.className === "TextBox" && !(i.p.Text ?? ""), c = empty ? v("PlaceholderColor3") ?? [0.7, 0.7, 0.7] : v("TextColor3") ?? [0.1, 0.16, 0.21], line = strokes.find((k) => !k.box), old = v("TextStrokeTransparency") ?? 1;
    const xa = v("TextXAlignment") ?? 2, ya = v("TextYAlignment") ?? 1; // Left 0, Right 1, Center 2; Top 0, Center 1, Bottom 2
    const f = face(t.font), shown = v("MaxVisibleGraphemes") ?? -1;
    let s = `left:${px(t.pad.x)};top:${px(t.pad.y)};width:${px(t.pad.w)};height:${px(t.pad.h)};justify-content:${ya === 0 ? "flex-start" : ya === 2 ? "flex-end" : "center"};align-items:${xa === 0 ? "flex-start" : xa === 1 ? "flex-end" : "center"};`
      + `font-family:${f.css};font-size:${px(t.size * (f.em ?? 0.8))};color:${rgb(c)};${alpha < 1 ? `opacity:${alpha};` : ""}`;
    if (line) s += `-webkit-text-stroke:${px(line.w * 2)} ${line.css};paint-order:stroke fill;`;
    else if (old < 0.999) s += `-webkit-text-stroke:2px ${rgb(v("TextStrokeColor3") ?? [0, 0, 0], 1 - old)};paint-order:stroke fill;`;
    // With an outline, the gradient goes on a copy over it (it would shine through the outline).
    const fill = gradient ? `background:${this.gradient(gradient, c, 1, t.pad)};background-clip:text;-webkit-background-clip:text;color:transparent;` : "", twice = gradient && (line || old < 0.999);
    let over = i.layers.over;
    if (over && !twice) { over.remove(); over = i.layers.over = null; }
    else if (twice && !over) { over = i.layers.over = div("t"); e.after(over); i.paintKey = null; }
    if (twice) { const o = `${s.slice(0, s.indexOf("-webkit-text-stroke"))}${fill}`; if (over.css !== o) over.style.cssText = over.css = o; } else s += fill;
    if (e.css !== s) e.style.cssText = e.css = s;
    const key = `${t.size}|${t.high}|${shown}|${xa}`;
    if (i.paintKey === key && i.paintList === t.list) return;
    i.paintKey = key; i.paintList = t.list;
    let left = shown < 0 ? Infinity : shown;
    e.replaceChildren(...t.list.map((l) => {
      const row = document.createElement("div");
      row.style.cssText = `height:${px(l.h * t.high)};line-height:${px(l.h * t.high)};${l.cut ? "max-width:100%;overflow:hidden;text-overflow:ellipsis;" : ""}`;
      for (const [text, style] of l.parts) {
        const chars = left === Infinity ? text : [...text].slice(0, left).join("");
        if (left !== Infinity) left = Math.max(0, left - [...text].length);
        if (style.tag === undefined) { row.append(chars); continue; }
        const span = document.createElement("span"), own = style.weight || style.italic || style.family ? face({ family: style.family ?? t.font.family, weight: style.weight ?? t.font.weight, style: style.italic ? 1 : t.font.style }) : f;
        if (own !== f) span.style.fontFamily = own.css;
        if (style.size || own !== f) span.style.fontSize = px((style.size ?? t.size) * (own.em ?? 0.8));
        if (style.color) { span.style.color = style.color; span.style.webkitTextFillColor = style.color; }
        if (style.alpha !== undefined) span.style.opacity = style.alpha;
        if (style.under || style.strike) span.style.textDecoration = `${style.under ? "underline " : ""}${style.strike ? "line-through" : ""}`;
        if (style.stroke) { span.style.webkitTextStroke = `${style.stroke.thick * 2}px ${style.stroke.color}`; span.style.paintOrder = "stroke fill"; }
        span.textContent = chars; row.append(span);
      }
      return row;
    }));
    over?.replaceChildren(...[...e.children].map((row) => row.cloneNode(true)));
  }
  bars(i, el, b) {
    const c = this.canvas(i), thick = this.v(i, "ScrollBarThickness") ?? 12, at = this.scrolled(i, c), see = 1 - (this.v(i, "ScrollBarImageTransparency") ?? 0), colour = rgb(this.v(i, "ScrollBarImageColor3") ?? [0, 0, 0], see), left = this.v(i, "VerticalScrollBarPosition") === 1, way = this.v(i, "ScrollingDirection") ?? 4;
    // (the ends' pictures are half circles; games that want a plain bar use the middle's for them)
    const of = (n) => String(i.p[`${n}ImageContent`] ?? i.p[`${n}Image`] ?? "rbxasset://"), shown = of("Mid") !== "", square = of("Mid") !== "rbxasset://" && of("Top") === of("Mid");
    for (const [name, all, room, pos, on] of [["bar", c.h, c.wh, at[1], way !== 1], ["bar2", c.w, c.ww, at[0], way !== 2]]) {
      let e = i.layers[name];
      if (!on || all <= room + 0.5 || thick <= 0 || see <= 0 || !shown) { if (e) { e.remove(); i.layers[name] = null; } continue; }
      if (!e) { e = i.layers[name] = div("s"); el.append(e); }
      const long = Math.min(room, Math.max(thick * 2, (room / all) * room)), from = px((clamp(pos, 0, all - room) / (all - room)) * (room - long));
      const s = `${name === "bar" ? `${left ? "left" : "right"}:0;width:${px(thick)};top:${from};height:${px(long)};` : `bottom:0;height:${px(thick)};left:${from};width:${px(long)};`}background:${colour};border-radius:${square ? 0 : px(thick / 2)};z-index:9999999;`;
      if (e.css !== s) e.style.cssText = e.css = s;
    }
  }

  // ---- in the world --------------------------------------------------------------------------------------
  floating(l, inMine) {
    const here = inMine || (l.parent && this.world.workspace && this.under(l, this.world.workspace)), part = here && this.v(l, "Enabled") !== false && !this.asleep ? this.adornee(l) : null;
    const hide = () => { if (l.el && !l.off) { l.el.style.display = "none"; l.off = true; } };
    if (!part || (!part.p.size && !this.api.isA(part.className, "Attachment")) || !this.objects(l).length) { hide(); return; }
    const cam = this.stage.three, eye = cam.position, at = this.stage.placeOf(part), far = l.className === "BillboardGui" ? this.v(l, "MaxDistance") || Infinity : this.v(l, "MaxDistance") || 1000;
    P.set(at[0], at[1], at[2]);
    const away = P.distanceTo(eye);
    if (away > Math.min(far === Infinity ? 1e5 : far, 1500) + 5) { hide(); return; }
    const k = innerHeight / 2 / Math.tan((cam.fov * Math.PI) / 360);
    if (l.className === "BillboardGui") {
      const o = this.v(l, "StudsOffsetWorldSpace") ?? [0, 0, 0], q = this.v(l, "StudsOffset") ?? [0, 0, 0], ex = this.v(l, "ExtentsOffset") ?? [0, 0, 0], ew = this.v(l, "ExtentsOffsetWorldSpace") ?? [0, 0, 0], half = (part.p.size ?? [0, 0, 0]).map((n) => n / 2);
      P.x += o[0] + ew[0] * half[0]; P.y += o[1] + ew[1] * half[1]; P.z += o[2] + ew[2] * half[2];
      P.applyMatrix4(cam.matrixWorldInverse);
      P.x += q[0] + ex[0] * half[0]; P.y += q[1] + ex[1] * half[1]; P.z += q[2] + ex[2] * half[2];
      const z = -P.z;
      if (z < 0.2 || z > far) { hide(); return; }
      const [[sx, ox], [sy, oy]] = this.v(l, "Size") ?? [[0, 0], [0, 0]], w = (sx * k) / z + ox, h = (sy * k) / z + oy;
      const bias = this.v(l, "SizeOffset") ?? [0, 0], x = innerWidth / 2 + (P.x * k) / z + bias[0] * w - w / 2, y = innerHeight / 2 - (P.y * k) / z - bias[1] * h - h / 2;
      if (x + w < 0 || y + h < 0 || x > innerWidth || y > innerHeight || h < 2 || w < 2 || this.covered(l, part, away)) { hide(); return; }
      // Sizes in studs change with every step: laid out again only when it matters, stretched in between.
      const now = l.canvasPx;
      if (!now || Math.abs(now[0] / w - 1) > 0.08 || Math.abs(now[1] / h - 1) > 0.08 || (!sx && !sy && (now[0] !== w || now[1] !== h))) { l.canvasPx = [w, h]; this.touch(l); }
      this.fresh(l, 0);
      const [cw, ch] = l.canvasPx, s = `transform:translate(${px(x)},${px(y)}) scale(${(w / cw).toFixed(4)},${(h / ch).toFixed(4)});transform-origin:0 0;z-index:${Math.max(1, Math.round(900000 - z * 100)) - 1e6 < 0 ? Math.max(1, Math.round(900000 - z * 100)) : 1};width:${px(cw)};height:${px(ch)};${this.v(l, "ClipsDescendants") ? "overflow:hidden;" : ""}`;
      if (l.css !== s) l.el.style.cssText = l.css = s;
      l.off = false;
      return;
    }
    // A SurfaceGui: its page turned onto the part's side.
    const f = this.v(l, "Face") ?? 5, side = SIDES[f], size = part.p.size;
    if (!size || away > Math.min(far, 220)) { hide(); return; }
    M.copy(matrixOf(at)); N.set(...side.n).transformDirection(M);
    const depth = size[side.d] / 2 + (this.v(l, "ZOffset") ?? 0) * 0.01;
    P.set(at[0], at[1], at[2]).addScaledVector(N, depth);
    if (V.copy(eye).sub(P).dot(N) <= 0 || V.negate().applyMatrix4(R.extractRotation(cam.matrixWorldInverse)).z > Math.max(size[side.w], size[side.h])) { hide(); return; }
    const [cw, ch] = (l.canvasPx = this.canvasOf(l)), open = this.uncovered(l, part, size, side, P);
    if (!open) { hide(); return; }
    this.fresh(l, 0);
    // From the page's pixels to the world, to the camera, to the screen. (The lens's third row only has to differ from its last: a browser draws nothing with a matrix that can't be undone.)
    const right = new THREE.Vector3(...side.r).transformDirection(M).multiplyScalar(size[side.w] / cw), down = new THREE.Vector3(...side.u).transformDirection(M).multiplyScalar(-size[side.h] / ch), corner = P.clone().addScaledVector(right, -cw / 2).addScaledVector(down, -ch / 2);
    const page = new THREE.Matrix4().makeBasis(right, down, N.clone().multiplyScalar(0.01)).setPosition(corner).premultiply(cam.matrixWorldInverse);
    const lens = new THREE.Matrix4().set(k, 0, -innerWidth / 2, 0, 0, -k, -innerHeight / 2, 0, 0, 0, 0, 1, 0, 0, -1, 0), e = page.premultiply(lens).elements, unit = Math.abs(e[15]) || 1;
    const s = `transform:matrix3d(${e.map((n) => (n / unit).toFixed(7)).join()});transform-origin:0 0;z-index:${Math.max(1, Math.round(500000 - away * 100))};width:${px(cw)};height:${px(ch)};overflow:hidden;${open === "all" ? "" : `clip-path:path("${open}");`}`;
    if (l.css !== s) l.el.style.cssText = l.css = s;
    l.off = false;
  }
  /**
   * How much of a SurfaceGui can be seen past what stands in front of it: "all", null (nothing), or the page's open squares as a
   * path. Looked at a few times a second, at nine points; square by square only when some are open and some aren't. at: its middle.
   */
  uncovered(l, part, size, side, at) {
    if (this.v(l, "AlwaysOnTop") === true) return "all";
    if (l.seenAt !== undefined && this.now - l.seenAt <= l.look) return l.open;
    l.seenAt = this.now; l.look = 180 + Math.random() * 80;
    const eye = this.stage.three.position, w = size[side.w], h = size[side.h], [cw, ch] = l.canvasPx;
    const right = new THREE.Vector3(...side.r).transformDirection(M).multiplyScalar(w), up = new THREE.Vector3(...side.u).transformDirection(M).multiplyScalar(h), way = new THREE.Vector3();
    // (characters aren't in the map's grid: the few parts of theirs that stand between)
    const people = this.stage.space.between(eye, at, Math.hypot(w, h) / 2, part);
    const seen = (u, v) => { way.copy(at).addScaledVector(right, u - 0.5).addScaledVector(up, 0.5 - v).sub(eye); const d = way.length(); way.multiplyScalar(1 / d); return d < 1 || !(people.some((o) => o(way, d)) || this.stage.space.sight(eye, way, Math.max(0, d - 0.1), part)); };
    let n = 0;
    for (const u of [0.08, 0.5, 0.92]) for (const v of [0.08, 0.5, 0.92]) if (seen(u, v)) n++;
    if ((n === 9 && !people.length) || !n) return (l.open = n ? "all" : null);
    const k = 12 / Math.max(w, h), nx = Math.max(2, Math.round(w * k)), ny = Math.max(2, Math.round(h * k));
    let path = "";
    for (let y = 0; y < ny; y++) for (let x = 0, from = -1; x <= nx; x++) {
      const on = x < nx && seen((x + 0.5) / nx, (y + 0.5) / ny);
      if (on && from < 0) from = x;
      else if (!on && from >= 0) { path += `M${px0(from / nx * cw)} ${px0(y / ny * ch)}H${px0(x / nx * cw)}V${px0((y + 1) / ny * ch)}H${px0(from / nx * cw)}Z`; from = -1; }
    }
    return (l.open = path || null);
  }
  /** Something in front of it (looked at a few times a second). */
  covered(l, part, away, spot = null) {
    if (this.v(l, "AlwaysOnTop") === true) return false;
    if (l.seenAt === undefined || this.now - l.seenAt > 180 + Math.random() * 60) {
      l.seenAt = this.now;
      const eye = this.stage.three.position, to = spot ? spot.clone() : P.clone().applyMatrix4(this.stage.three.matrixWorld), way = to.sub(eye), d = way.length();
      const hit = d > 1 ? this.stage.space.sight(eye, way.multiplyScalar(1 / d), Math.max(0, d - 0.6), part) : null;
      l.hid = Boolean(hit); void away;
    }
    return l.hid;
  }

  // ---- listeners of worked-out things ----------------------------------------------------------------------
  watch(i) {
    if (i.gone || !i.listen) { this.watched.delete(i); return; }
    const s = this.stage.scripts, tell = (name, a, b) => { const w = (i.seen ??= {})[name]; if (w && Math.abs(w[0] - a) < 0.01 && Math.abs(w[1] - b) < 0.01) return; i.seen[name] = [a, b]; if (w) s.moved(i, name); };
    if (this.kind(i) === 3) { const c = this.content(i); tell("AbsoluteContentSize", c[0], c[1]); return; }
    const b = this.box(i); tell("AbsoluteSize", b.w, b.h); tell("AbsolutePosition", b.x, b.y);
    if (i.className === "ScrollingFrame") { const c = this.canvas(i); tell("AbsoluteCanvasSize", c.w, c.h); }
    if (i.listen.has("~TextBounds")) { const t = this.textSize(i); tell("TextBounds", t[0], t[1]); }
  }
  listening(i, event, on) { if (on && /^~(Absolute|TextBounds)|^Changed$/.test(event) && this.kind(i)) this.watched.add(i); }

  // ---- pointing ----------------------------------------------------------------------------------------------
  /** What is under a point, the top first. */
  at(x, y) { const out = []; for (const e of document.elementsFromPoint(x, y)) { if (!this.element.contains(e)) break; let n = e; while (n && !n.of) n = n.parentElement; if (n && !out.includes(n.of)) out.push(n.of); } return out; }
  isButton(i) { return i.className === "TextButton" || i.className === "ImageButton"; }
  /** The one that takes the input there, if any: a button, a text box, something Active, or something that scrolls. */
  taker(list) { for (const i of list) if (this.isButton(i) ? this.v(i, "Interactable") !== false : i.className === "TextBox" || this.v(i, "Active") === true || (i.className === "ScrollingFrame" && this.v(i, "ScrollingEnabled") !== false)) return i; return null; }
  hover(i) { if (this.hot === i) return; const was = this.hot; this.hot = i; for (const e of [was, i]) if (e && !e.gone) this.mark(e); }

  // ---- typing --------------------------------------------------------------------------------------------------
  focus(i) {
    if (this.typing === i || this.v(i, "TextEditable") === false) return;
    if (this.typing) this.blur(this.typing, false);
    const many = this.v(i, "MultiLine") === true, e = document.createElement(many ? "textarea" : "input"), s = this.stage.scripts;
    this.typing = i; this.inputBox = e;
    if (this.v(i, "ClearTextOnFocus") !== false) this.world.put(i, "Text", "");
    e.value = i.p.Text ?? ""; e.className = "in"; e.autocomplete = "off"; e.spellcheck = false; e.setAttribute("autocapitalize", "sentences");
    e.addEventListener("input", () => { if (this.typing !== i) return; const v = e.value; if ((i.p.Text ?? "") !== v) { this.world.put(i, "Text", v); if ((i.p.Text ?? "") !== e.value) e.value = i.p.Text ?? ""; } });
    e.addEventListener("keydown", (k) => { k.stopPropagation(); if (k.key === "Enter" && !(many && !k.ctrlKey)) { k.preventDefault(); this.blur(i, true); } else if (k.key === "Escape") this.blur(i, false); });
    e.addEventListener("keyup", (k) => k.stopPropagation());
    e.addEventListener("blur", () => { if (this.typing === i) this.blur(i, false); });
    this.element.append(e);
    this.fitInput(); e.focus({ preventScroll: true });
    if (!many) e.setSelectionRange(e.value.length, e.value.length);
    const l = this.layerOf(i); if (l) this.touch(l);
    s.fire(i, "Focused", []); s.fire(s.service("UserInputService"), "TextBoxFocused", [i]);
  }
  fitInput() {
    const i = this.typing, e = this.inputBox;
    if (i.gone) { this.blur(i, false); return; }
    if (document.activeElement !== e && !i.p.Text) { /* kept */ }
    if (e.value !== (i.p.Text ?? "")) e.value = i.p.Text ?? "";
    const b = this.place(i), t = this.setText(i, b), f = face(t.font), c = this.v(i, "TextColor3") ?? [0, 0, 0], r = i.el?.getBoundingClientRect(), wraps = this.v(i, "TextWrapped") === true || this.v(i, "TextScaled") === true;
    const line = t.size * t.high, many = e.tagName === "TEXTAREA", high = many ? Math.max(line, t.h) : line, ya = this.v(i, "TextYAlignment") ?? 1, down = Math.max(0, ya === 0 ? 0 : ya === 2 ? t.pad.h - high : (t.pad.h - high) / 2), hint = String(this.v(i, "PlaceholderText") ?? "");
    if (e.placeholder !== hint) e.placeholder = hint;
    const s = `left:${px((r?.left ?? b.x) + t.pad.x)};top:${px((r?.top ?? b.y) + t.pad.y + down)};width:${px(t.pad.w)};height:${px(many ? Math.max(line, t.pad.h - down) : line)};--hint:${rgb(this.v(i, "PlaceholderColor3") ?? [0.7, 0.7, 0.7])};white-space:${wraps ? "pre-wrap" : "pre"};font-family:${f.css};font-size:${px(t.size * (f.em ?? 0.8))};line-height:${px(line)};color:${rgb(c)};text-align:${["left", "right", "center"][this.v(i, "TextXAlignment") ?? 2]};`;
    if (e.css !== s) e.style.cssText = e.css = s;
  }
  blur(i, entered) {
    if (this.typing !== i) return;
    this.typing = null;
    const e = this.inputBox; this.inputBox = null; e.remove();
    if (this.stage.touch) scrollTo(0, 0); // (a phone's keyboard pushed the page up; some leave it there)
    const l = this.layerOf(i); if (l) this.touch(l);
    const s = this.stage.scripts;
    s.fire(i, "FocusLost", [entered, this.stage.input.object(8, entered ? 13 : 0, 2)]); s.fire(s.service("UserInputService"), "TextBoxFocusReleased", [i]);
  }
  // ---- pages ----------------------------------------------------------------------------------------------------
  page(layout, to) {
    this.content(layout);
    const n = layout.pages?.length ?? 0;
    if (!n) return;
    const was = layout.index ?? 0;
    let next = typeof to === "number" ? was + to : to?.className ? layout.pages.indexOf(to) : to.index;
    if (next < 0) next = typeof to !== "number" ? was : this.v(layout, "Circular") ? n - 1 : 0;
    if (next >= n) next = this.v(layout, "Circular") ? 0 : n - 1;
    if (next === was) return;
    layout.index = next; layout.p.CurrentPage = layout.pages[next].id;
    const s = this.stage.scripts;
    s.fire(layout, "PageLeave", [layout.pages[was]]); s.fire(layout, "PageEnter", [layout.pages[next]]); s.moved(layout, "CurrentPage");
    const time = this.v(layout, "Animated") === false ? 0 : (this.v(layout, "TweenTime") ?? 1) * 1000, start = performance.now();
    const go = () => { const t = time ? Math.min(1, (performance.now() - start) / time) : 1; if (layout.index !== next) return; layout.scroll = was + (next - was) * ease(t, this.v(layout, "EasingStyle") ?? 2, this.v(layout, "EasingDirection") ?? 1); const l = this.layerOf(layout); if (l) this.touch(l); if (t < 1) requestAnimationFrame(go); else s.fire(layout, "Stopped", [layout.pages[next]]); };
    go();
  }
}
const FROM = { x: 0, y: 0 }, NONE = Object.freeze([]), SHARP = { all: 0, four: [0, 0, 0, 0], css: "0" };
const px0 = (n) => Math.round(n * 10) / 10;
const P = new THREE.Vector3(), V = new THREE.Vector3(), N = new THREE.Vector3(), M = new THREE.Matrix4(), R = new THREE.Matrix4();
// Enum.NormalId -> the side's way out, its right and up as one looks at it, and which sizes those are.
const SIDES = { 0: { n: [1, 0, 0], r: [0, 0, -1], u: [0, 1, 0], w: 2, h: 1, d: 0 }, 1: { n: [0, 1, 0], r: [1, 0, 0], u: [0, 0, -1], w: 0, h: 2, d: 1 }, 2: { n: [0, 0, 1], r: [1, 0, 0], u: [0, 1, 0], w: 0, h: 1, d: 2 }, 3: { n: [-1, 0, 0], r: [0, 0, 1], u: [0, 1, 0], w: 2, h: 1, d: 0 }, 4: { n: [0, -1, 0], r: [1, 0, 0], u: [0, 0, 1], w: 0, h: 2, d: 1 }, 5: { n: [0, 0, -1], r: [-1, 0, 0], u: [0, 1, 0], w: 0, h: 1, d: 2 } };
