// Text as Roblox sets it: a TextSize is the height of a line (the font's own
// em is smaller), words wrap at spaces, RichText's tags, TextScaled's search.
import { css } from "./fonts.js";

const pen = document.createElement("canvas").getContext("2d");
/** CSS family, and how big an em is for a TextSize of 1. */
export function face(font) {
  const f = css(font);
  if (f.ready && !f.em) { pen.font = `100px ${f.css}`; const b = pen.measureText("Hg"); f.em = 100 / Math.max(50, b.fontBoundingBoxAscent + b.fontBoundingBoxDescent); }
  return f;
}
const wide = new Map();
function width(text, f) {
  let m = wide.get(f);
  if (!m) wide.set(f, (m = new Map()));
  let w = m.get(text);
  if (w === undefined) { pen.font = `100px ${f.css}`; w = pen.measureText(text).width / 100; if (m.size > 20000) m.clear(); if (f.ready) m.set(text, w); }
  return w;
}
const DECODE = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
/** RichText into runs of [text, style]; null when it isn't well formed (Roblox then shows the tags as they are). */
export function rich(source) {
  const runs = [], stack = [{}];
  const re = /<!--.*?-->|<(\/?)([a-zA-Z]+)((?:\s+[a-zA-Z]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|(<)/gs;
  for (let m; (m = re.exec(source)); ) {
    if (m[6]) return null;
    const top = stack[stack.length - 1];
    if (m[5]) { const t = m[5].replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => DECODE[n]); runs.push([top.upper ? t.toUpperCase() : t, top]); continue; }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (tag === "br") { runs.push(["\n", top]); continue; }
    if (m[1]) { if (stack.length < 2 || top.tag !== tag) return null; stack.pop(); continue; }
    const now = { ...top, tag }, attrs = Object.fromEntries([...m[3].matchAll(/([a-zA-Z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1].toLowerCase(), a[2] ?? a[3]]));
    if (tag === "b") now.weight = 700; else if (tag === "i") now.italic = true; else if (tag === "u") now.under = true; else if (tag === "s") now.strike = true;
    else if (tag === "uppercase" || tag === "uc") now.upper = true;
    else if (tag === "stroke") now.stroke = { color: colour(attrs.color ?? "#000"), thick: Number(attrs.thickness ?? 1), alpha: 1 - Number(attrs.transparency ?? 0) };
    else if (tag === "font") {
      if (attrs.color) now.color = colour(attrs.color);
      if (attrs.size) now.size = Number(attrs.size);
      if (attrs.weight) now.weight = { thin: 100, extralight: 200, light: 300, regular: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, heavy: 900 }[attrs.weight.toLowerCase()] ?? (Number(attrs.weight) || 400);
      if (attrs.transparency) now.alpha = 1 - Number(attrs.transparency);
      if (attrs.family) now.family = attrs.family; else if (attrs.face) now.face = attrs.face;
    } else if (!["sc", "smallcaps", "mark", "sub", "sup"].includes(tag)) return null;
    if (!m[4]) stack.push(now);
  }
  return stack.length === 1 ? runs : null;
}
function colour(s) { const m = /rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i.exec(s); return m ? `rgb(${m[1]},${m[2]},${m[3]})` : /^#[0-9a-f]{3,8}$/i.test(s.trim()) ? s.trim() : null; }

/** The lines a text falls into at a size: [{ parts: [[text, style]], w }]. */
export function lines(runs, font, size, limit) {
  const out = [];
  let line = { parts: [], w: 0, h: 0 }, word = [], wordWide = 0, space = 0;
  const measured = new Map();
  const fontOf = (s) => { let f = measured.get(s); if (!f) { f = face(s.weight || s.italic || s.family ? { family: s.family ?? font.family, weight: s.weight ?? font.weight, style: s.italic ? 1 : font.style } : font); measured.set(s, f); } return f; };
  const wideOf = (t, s) => width(t, fontOf(s)) * (s.size ?? size) * (fontOf(s).em ?? 0.8);
  const put = () => { if (!word.length) return; if (limit !== Infinity && line.parts.length && line.w + wordWide > limit + 0.01) { out.push(line); line = { parts: [], w: 0, h: 0 }; } for (const [t, s, w] of word) add(t, s, w); word = []; wordWide = 0; };
  const add = (t, s, w) => { const last = line.parts[line.parts.length - 1]; if (last && last[1] === s) last[0] += t; else line.parts.push([t, s]); line.w += w; line.h = Math.max(line.h, s.size ?? size); };
  for (const [text, style] of runs) for (const piece of text.match(/\n|[^\S\n]+|[^\s]+/g) ?? []) {
    if (piece === "\n") { put(); out.push(line); line = { parts: [], w: 0, h: 0 }; continue; }
    const w = wideOf(piece, style);
    if (/^\s/.test(piece)) { put(); space = w; if (line.parts.length && limit !== Infinity && line.w + w > limit) continue; add(piece, style, space); continue; }
    if (limit !== Infinity && w > limit) { // a word too long for a line of its own is cut
      put();
      let rest = piece;
      while (rest) { let n = rest.length; while (n > 1 && wideOf(rest.slice(0, n), style) > limit - (n === rest.length ? line.w : line.w)) n = n > 24 ? Math.floor(n * 0.8) : n - 1; if (n <= 1 && line.parts.length) { out.push(line); line = { parts: [], w: 0, h: 0 }; continue; } add(rest.slice(0, n), style, wideOf(rest.slice(0, n), style)); rest = rest.slice(n); if (rest) { out.push(line); line = { parts: [], w: 0, h: 0 }; } }
      continue;
    }
    word.push([piece, style, w]); wordWide += w;
  }
  put();
  out.push(line);
  for (const l of out) { l.h ||= size; const last = l.parts[l.parts.length - 1]; if (last && /\s+$/.test(last[0]) && limit !== Infinity) { const cut = last[0].replace(/\s+$/, ""); l.w -= wideOf(last[0].slice(cut.length), last[1]); last[0] = cut; } }
  return out;
}
export const extent = (list, high = 1) => [Math.max(0, ...list.map((l) => l.w)), list.reduce((n, l) => n + l.h * high, 0)];
/** TextScaled: the biggest size (of up to `most`) at which it all fits. */
export function scaled(runs, font, w, h, high, least, most) {
  let lo = Math.max(1, least), hi = Math.max(lo, Math.min(most, Math.ceil(h / high)));
  const fits = (n) => { const list = lines(runs, font, n, w), [x, y] = extent(list, high); if (x > w + 0.5 || y > h + 0.5) return false; if (list.length > 1) for (const [t, s] of runs) for (const word of t.split(/\s+/)) if (word && width(word, face(font)) * n * (face(font).em ?? 0.8) > w + 0.5) return void s; return true; };
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(mid)) lo = mid; else hi = mid - 1; }
  return lo;
}
