// The Roblox menu (Esc, or the button at the top left), laid out as Roblox's
// own SettingsHub is: tabs of 60, rows of 50 with their name on the left 40%,
// sliders of ten steps, and Leave, Respawn and Resume below. On a phone the
// three sit under the tabs and the panel takes the whole screen. It moves as
// that one does too: down from above in half a second and back up in 0.4, and
// from page to page sideways in a tenth.
import { icon } from "./icons.js";
import { low, lowChosen, chooseLow, LOW_LEVELS, levelLooks } from "./quality.js";
import { tween, still, QUAD_IN, QUAD_OUT, QUART_OUT, QUART_IN_OUT } from "./move.js";
import { UNKNOWN, FRIEND, SENT } from "./friends.js";

const el = (tag, className = "", text = "") => { const e = document.createElement(tag); if (className) e.className = className; if (text) e.textContent = text; return e; };
const TABS = [["people", "People"], ["settings", "Settings", "gear"], ["help", "Help"]];
// The ten steps of a slider. (The view's have the values a phone and a computer start with.)
const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], TENTHS = LEVELS.map((n) => n / 10), TURNING = [0.2, 0.4, 0.6, 0.8, 1, 1.25, 1.5, 2, 2.5, 3], FAR = [300, 500, 700, 900, 1200, 1500, 2000, 2500, 3200, 4000], NEAR = [150, 200, 300, 400, 500, 650, 800, 1000, 1300, 1600];
const KEYS = [
  [["Character Movement", ["Move Forward", "W", "↑"], ["Move Backward", "S", "↓"], ["Move Left", "A", "←"], ["Move Right", "D", "→"], ["Jump", "Space"]]],
  [["Camera Movement", ["Rotate", "Right Mouse Button"], ["Zoom In/Out", "Mouse Wheel", "I", "O"], ["Mouselock", "Shift"]], ["Accessories", ["Equip/Unequip Tools", "1", "2", "3", "..."], ["Use Tool", "Left Mouse Button"]]],
  [["Menu Items", ["Roblox Menu", "Esc"], ["Playerlist", "Tab"], ["Chat", "/"], ["Fullscreen", "F11"]]],
];
const TOUCH = [
  [["Character Movement", ["Move", "Drag on the left"], ["Jump", "Arrow button"]], ["Accessories", ["Equip/Unequip Tools", "Tap the tool"], ["Use Tool", "Tap"]]],
  [["Camera Movement", ["Rotate Camera", "Drag on the right"], ["Zoom In/Out", "Pinch"]]],
];
const nearest = (list, v) => list.reduce((best, x, n) => (Math.abs(x - v) < Math.abs(list[best] - v) ? n : best), 0);
export const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());

export class Menu {
  /** `core` holds the players' muting, and opens and closes this with what is around it (core.menu); `leave` goes back to the site. */
  constructor(root, core, leave) {
    this.core = core; this.stage = core.stage; this.leave = leave; this.tab = "people"; this.open = false;
    const e = (this.e = root); e.className = "menu"; e.dataset.ui = ""; e.hidden = true;
    e.innerHTML = `<div class="box"><nav></nav><div class="view"><div class="page"></div></div><footer><button class="leave"><kbd>L</kbd>Leave</button><button class="reset"><kbd>R</kbd>Respawn</button><button class="resume"><kbd>ESC</kbd>Resume</button></footer><div class="ask"><p></p><button class="yes"></button><button class="no"></button></div></div>`;
    const q = (s) => e.querySelector(s); this.box = q(".box"); this.view = q(".view"); this.page = q(".page"); this.ask = q(".ask"); this.tabs = new Map();
    for (const [name, words, sign] of TABS) { const b = el("button"); b.append(icon(sign ?? name, 24), el("span", "", words)); b.onclick = () => this.go(name); q("nav").append(b); this.tabs.set(name, b); }
    q(".leave").onclick = () => this.sure("leave"); q(".reset").onclick = () => this.sure("reset"); q(".resume").onclick = () => core.menu(false);
    document.addEventListener("fullscreenchange", () => { if (this.open && this.tab === "settings") this.draw(); });
  }
  show(on = !this.open) {
    const { stage, e, box } = this, changed = on !== this.open;
    this.open = on; stage.controls.free = on;
    if (on) { box.classList.remove("asking"); if (changed) this.move(true); document.exitPointerLock?.(); this.draw(); if (!stage.touch) e.querySelector(".resume").focus({ preventScroll: true }); }
    else { document.activeElement?.blur?.(); if (changed) this.move(false); stage.controls.holdMouse(); }
    if (changed) { const s = stage.scripts; s.fire(s.service("GuiService"), on ? "MenuOpened" : "MenuClosed", []); }
  }
  /** Comes in or goes away; from where it is when it was on its way. (Without movement: it fades, as Roblox's does then.) */
  move(on) {
    const { e, box } = this, calm = still(), at = this.moving ? getComputedStyle(box).translate : null, shade = this.moving ? getComputedStyle(e).backgroundColor : null;
    for (const a of this.moving ?? []) a.cancel();
    e.hidden = false; e.classList.toggle("leaving", !on);
    const there = on ? "0px 0px" : "0px -100vh", done = () => { this.moving = null; e.hidden = !this.open; if (!this.open) this.page.replaceChildren(); };
    if (calm) { this.moving = [tween(e, [{ opacity: on ? 0 : 1 }, { opacity: on ? 1 : 0 }], 250, "linear", done)]; return; }
    this.moving = [
      tween(e, [{ backgroundColor: shade ?? (on ? "#00000000" : "#00000080") }, { backgroundColor: on ? "#00000080" : "#00000000" }], on ? 500 : 400, on ? QUAD_OUT : QUART_OUT),
      tween(box, [{ translate: at && at !== "none" ? at : on ? "0px -100vh" : "0px 0px" }, { translate: there }], on ? 500 : 400, on ? QUART_IN_OUT : QUAD_IN, done),
    ];
  }
  /** To another page: the new one comes from the side its tab is on, the old one leaves to the other. */
  go(tab) {
    const at = (name) => TABS.findIndex(([n]) => n === name), way = Math.sign(at(tab) - at(this.tab)), old = this.page;
    this.tab = tab;
    if (!way || !this.open || still()) { old.scrollTop = 0; this.draw(); return; }
    for (const p of [...this.view.children]) if (p !== old) p.remove();
    this.page = el("div", "page"); this.view.append(this.page); this.draw();
    tween(old, [{ translate: "0 0" }, { translate: `${-way * 100}% 0` }], 100, QUAD_OUT, () => old.remove()); this.come(this.page, way);
  }
  come(e, way) { if (!still()) tween(e, [{ translate: `${way * 100}% 0` }, { translate: "0 0" }], 100, QUAD_IN); }
  /** Roblox's own keys while the menu is open: L leaves, R respawns, Enter says yes. True when one was taken. */
  key(key) {
    if (!this.open || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return false;
    if (key === 108) this.sure("leave"); else if (key === 114) this.sure("reset"); else return false;
    return true;
  }
  /** Asked before leaving and respawning, as Roblox does. */
  sure(what) {
    const [p, yes, no] = this.ask.children, leave = what === "leave", stage = this.stage;
    if (!leave && this.core.values.get("ResetButtonCallback") === false) return;
    p.textContent = leave ? "Are you sure you want to leave the experience?" : "Are you sure you want to respawn your character?"; yes.textContent = leave ? "Leave" : "Respawn"; no.textContent = leave ? "Don't Leave" : "Don't Respawn";
    yes.onclick = leave ? this.leave : () => { this.core.menu(false); stage.reset(); }; no.onclick = () => { this.box.classList.remove("asking"); this.come(this.view, -1); if (!stage.touch) this.e.querySelector(".resume").focus({ preventScroll: true }); };
    if (!this.box.classList.contains("asking")) { this.box.classList.add("asking"); this.come(this.ask, 1); }
    if (!stage.touch) yes.focus({ preventScroll: true });
  }
  draw() {
    for (const [name, b] of this.tabs) b.classList.toggle("now", name === this.tab);
    this.e.querySelector(".reset").disabled = this.core.values.get("ResetButtonCallback") === false;
    this.page.replaceChildren(...this[this.tab]());
  }
  // ---- rows ----
  row(name, control) { const r = el("div", "row"); r.append(el("b", "", name), control); return r; }
  /** `‹ value ›`: one of `words`, by its number. */
  selector(name, words, at, f) {
    const e = el("div", "pick"), text = el("span", "", words[at]), step = (d) => { at = (at + d + words.length) % words.length; text.textContent = words[at]; f(at); };
    const arrow = (sign, d) => { const b = el("button"); b.append(icon(sign, 24)); b.title = d < 0 ? "Previous" : "Next"; b.onclick = () => step(d); return b; };
    text.onclick = () => step(1); e.append(arrow("left", -1), text, arrow("right", 1));
    return this.row(name, e);
  }
  toggle(name, value, f) { return this.selector(name, ["Off", "On"], value ? 1 : 0, (n) => f(n === 1)); }
  /** Ten blocks, lit up to the value; `none` says that it may go down to nothing. */
  slider(name, steps, value, f, none = false, done = null) {
    const e = el("div", "steps"), bar = el("div", "bar10"), blocks = steps.map(() => el("i")); let at = none && value < steps[0] / 2 ? 0 : nearest(steps, value) + 1;
    const show = () => blocks.forEach((b, n) => b.classList.toggle("lit", n < at)), set = (n) => { n = Math.max(none ? 0 : 1, Math.min(steps.length, n)); if (n !== at) { at = n; show(); f(at ? steps[at - 1] : 0); } };
    const arrow = (sign, d) => { const b = el("button"); b.append(icon(sign, 20)); b.title = d < 0 ? "Less" : "More"; b.onclick = () => { set(at + d); done?.(); }; return b; };
    // One can also hold the bar and move along it.
    const from = (d) => { const r = bar.getBoundingClientRect(); set(Math.ceil(((d.clientX - r.left) / r.width) * steps.length)); };
    bar.onpointerdown = (d) => { bar.setPointerCapture(d.pointerId); from(d); }; bar.onpointermove = (d) => { if (bar.hasPointerCapture(d.pointerId)) from(d); }; bar.onpointerup = () => done?.(); // (let go of: what it changed may be shown)
    bar.append(...blocks); show(); e.append(arrow("minus", -1), bar, arrow("plus", 1));
    return this.row(name, e);
  }
  // ---- the pages ----
  /** You first, then the others by their names. */
  people() {
    const { stage, core } = this, me = stage.scripts.player(), all = stage.players(), low = (p) => String(p.p.Name).toLowerCase();
    return [...all].sort((a, b) => (b === me) - (a === me) || (low(a) < low(b) ? -1 : 1)).map((p) => {
      const id = p.p.UserId, row = el("div", "person"), pic = el("img"), names = el("div"); pic.src = `/lite/thumb?type=AvatarHeadShot&id=${id}`; pic.onerror = () => { pic.style.visibility = "hidden"; };
      names.append(el("b", "", p.p.DisplayName || p.p.Name), el("small", "", `@${p.p.Name}`)); row.append(pic, names);
      if (p !== me) {
        if (core.chats) { const b = el("button", "", core.muted.has(id) ? "Unmute" : "Mute"); b.onclick = () => { core.mute(id); this.draw(); }; row.append(b); }
        const status = core.friends.of(id);
        if (status === FRIEND || status === SENT) { const is = el("span", status === SENT ? "is sent" : "is"); is.append(icon(status === FRIEND ? "people" : "befriend", 22), el("span", "", status === FRIEND ? "Friend" : "Request Sent")); row.append(is); }
        else if (status !== UNKNOWN) { const b = el("button", "add"); b.title = "Add Friend"; b.append(icon("befriend", 22), el("span", "", "Add Friend")); b.onclick = () => core.friends.press(id); row.append(b); }
      }
      return row;
    });
  }
  settings() {
    const { stage } = this, o = stage.options, set = (name) => (v) => stage.option(name, v);
    // Low Graphics changes a moment later (a slider may still be moving), while the game goes on (main.js, switchGraphics).
    const again = el("div", "switching", "Switching graphics..."), changed = () => {
      again.hidden = lowChosen() === low; clearTimeout(this.switching);
      if (!again.hidden) this.switching = setTimeout(async () => { this.busy = true; try { await stage.switchGraphics(); } finally { this.busy = false; } if (this.tab === "settings" && lowChosen() === low) this.draw(); }, 500);
    }; again.hidden = lowChosen() === low && !this.busy;
    return [
      ...(stage.touch ? [] : [this.toggle("Shift Lock Switch", o.shiftLock, set("shiftLock"))]),
      this.slider("Camera Sensitivity", TURNING, o.sensitivity, set("sensitivity")), this.slider("Volume", TENTHS, o.volume, set("volume"), true),
      ...(document.documentElement.requestFullscreen ? [this.toggle("Fullscreen", Boolean(document.fullscreenElement), fullscreen)] : []),
      // Graphics Quality, as Roblox's: Automatic, or ten steps by hand. 1 to 3 are Low Graphics; each step also sets what the toggles below it do.
      this.selector("Graphics Mode", ["Automatic", "Manual"], o.graphics ? 1 : 0, (n) => { stage.option("graphics", n ? (o.graphicsWas || (lowChosen() ? LOW_LEVELS : 8)) : 0); this.draw(); }),
      ...(o.graphics ? [this.slider("Graphics Quality", LEVELS, o.graphics, (n) => {
        chooseLow(n <= LOW_LEVELS); if (n > LOW_LEVELS) Object.assign(o, levelLooks(n)); o.graphicsWas = n; stage.option("graphics", n); changed();
      }, false, () => this.draw())] : []),
      this.toggle("Low Graphics", lowChosen(), (v) => { chooseLow(v); if (o.graphics && v !== o.graphics <= LOW_LEVELS) { o.graphicsWas = v ? LOW_LEVELS : LOW_LEVELS + 1; stage.option("graphics", o.graphicsWas); } changed(); this.draw(); }), again,
      ...(low ? [this.slider("View Distance", NEAR, o.viewLow, set("viewLow"))]
        : [this.slider("View Distance", FAR, o.view, set("view")), this.toggle("Shadows", o.shadows, set("shadows")), this.toggle("Shadows From Lamps", o.lampShadows, set("lampShadows")), this.toggle("Glow Effects", o.glow, set("glow"))]),
      this.toggle("Performance Stats", o.stats, (v) => { stage.option("stats", v); this.core.stats(); }),
    ];
  }
  help() {
    const page = el("div", "help");
    for (const column of this.stage.touch ? TOUCH : KEYS) {
      const c = el("div");
      for (const [title, ...rows] of column) { c.append(el("h3", "", title)); for (const [name, ...keys] of rows) { const r = el("p"), k = el("span"); k.append(...keys.map((x) => el("kbd", "", x))); r.append(el("b", "", name), k); c.append(r); } }
      page.append(c);
    }
    return [page];
  }
}
