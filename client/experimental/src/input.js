// Keys, mouse, fingers and gamepads: who gets them. A menu under the pointer
// first, then the actions scripts bound (ContextActionService), then
// UserInputService, and what nobody took walks and looks around (controls.js).
import { T, Val } from "./api.js";

const KEYS = { Backspace: 8, Tab: 9, Enter: 13, Pause: 19, Escape: 27, Space: 32, Quote: 39, Comma: 44, Minus: 45, Period: 46, Slash: 47, Semicolon: 59, Equal: 61, BracketLeft: 91, Backslash: 92, BracketRight: 93, Backquote: 96, Delete: 127, NumpadDecimal: 266, NumpadDivide: 267, NumpadMultiply: 268, NumpadSubtract: 269, NumpadAdd: 270, NumpadEnter: 271, ArrowUp: 273, ArrowDown: 274, ArrowRight: 275, ArrowLeft: 276, Insert: 277, Home: 278, End: 279, PageUp: 280, PageDown: 281, NumLock: 300, CapsLock: 301, ScrollLock: 302, ShiftRight: 303, ShiftLeft: 304, ControlRight: 305, ControlLeft: 306, AltRight: 307, AltLeft: 308, MetaRight: 309, MetaLeft: 310, ContextMenu: 319 };
for (let n = 0; n < 10; n++) { KEYS[`Digit${n}`] = 48 + n; KEYS[`Numpad${n}`] = 256 + n; }
for (let n = 0; n < 26; n++) KEYS[`Key${String.fromCharCode(65 + n)}`] = 97 + n;
for (let n = 1; n < 16; n++) KEYS[`F${n}`] = 281 + n;
const PAD = [1002, 1003, 1000, 1001, 1005, 1004, 1007, 1006, 1011, 1010, 1009, 1008, 1014, 1015, 1012, 1013];
const TYPE = { MOUSE1: 0, MOUSE2: 1, MOUSE3: 2, WHEEL: 3, MOVE: 4, TOUCH: 7, KEY: 8, PAD: 12 };
const BEGIN = 0, CHANGE = 1, END = 2, CANCEL = 3;

export class Input {
  constructor({ scripts, gui, controls, stage, view }) {
    Object.assign(this, { scripts, gui, controls, stage });
    this.keys = new Set(); this.buttons = new Set(); this.delta = [0, 0]; this.turned = [0, 0]; this.lastType = 8;
    this.pointers = new Map(); // pointer id -> { object, taker, over, x, y }
    this.made = new Map(); // ContextActionService's own buttons on phones
    this.moves = null; this.lastPad = [];
    const typing = () => gui.typing || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "");
    addEventListener("keydown", (e) => {
      if (typing() || e.metaKey) return;
      const key = KEYS[e.code];
      if (["Space", "ArrowUp", "ArrowDown", "Tab", "Quote", "Slash", "F1", "F3", "F7"].includes(e.code)) e.preventDefault();
      if (!key || e.repeat) return;
      if (e.code !== "Escape" && controls.scriptLock === 1) controls.holdMouse(); // (a script's camera lost the mouse: without it, turning stops at the screen's edge)
      this.keys.add(key);
      this.key(key, BEGIN, e);
    });
    addEventListener("keyup", (e) => { const key = KEYS[e.code]; if (key && this.keys.delete(key)) { controls.keys.delete(e.code); this.key(key, END, e); } });
    addEventListener("blur", () => { for (const key of [...this.keys]) { this.keys.delete(key); this.key(key, END, null); } controls.keys.clear(); this.fire("WindowFocusReleased", []); });
    addEventListener("focus", () => this.fire("WindowFocused", []));
    // (the first move of a caught mouse can be the whole way it jumped, and can come before this event: move() leaves it out)
    document.addEventListener("pointerlockchange", () => { if (!document.pointerLockElement) this.caught = false; this.lastAt = null; });
    const on = (type, f, options) => view.addEventListener(type, f, options);
    on("contextmenu", (e) => { if (!typing()) e.preventDefault(); });
    on("pointerdown", (e) => this.down(e)); on("pointermove", (e) => { this.moves = e; if (e.pointerType !== "touch" && !this.pointers.size && !document.pointerLockElement) return; this.move(e); });
    on("pointerup", (e) => this.up(e, END)); on("pointercancel", (e) => this.up(e, CANCEL));
    on("wheel", (e) => { if (e.target.closest?.("[data-ui]")) return; e.preventDefault(); this.wheel(e); }, { passive: false });
  }
  // ---- InputObjects ----
  object(type, key, state, at = [0, 0, 0], delta = [0, 0, 0]) { const i = this.scripts.world.create("InputObject", "InputObject"); this.dress(i, type, key, state, at, delta); return i; }
  dress(i, type, key, state, at, delta) { i.p.UserInputType = type; i.p.KeyCode = key; i.p.UserInputState = state; i.p.Position = at; i.p.Delta = delta; }
  let(i) { if (!(i.held > 0)) this.scripts.release(i); }
  fire(event, args) { const { scripts } = this; if (scripts.vm) scripts.fire(scripts.service("UserInputService"), event, args); }
  /** Bound actions, the highest priority first; true when one took it. */
  acted(object, state) {
    const { scripts } = this, { KeyCode: key, UserInputType: type } = object.p, keys = scripts.api.enums.get("KeyCode").index, types = scripts.api.enums.get("UserInputType").index;
    for (const a of [...scripts.actions.values()].reverse().sort((x, y) => y.priority - x.priority)) {
      if (!a.inputs.some((v) => v instanceof Val && v.t === T.ENUM && ((v.e === keys && v.v === key && key) || (v.e === types && v.v === type)) || (v?.className === undefined && v?.PlayerActions))) continue;
      this.sunk = true;
      scripts.vm.fire(0, "action", [a.name, scripts.api.enum("UserInputState", state), object]);
      if (this.sunk) return true;
    }
    return false;
  }
  begin(object, state, taken) {
    const { scripts } = this;
    if (!scripts.vm || !scripts.begun) return taken;
    if (this.lastType !== object.p.UserInputType && object.p.UserInputType !== TYPE.MOVE) { this.lastType = object.p.UserInputType; this.fire("LastInputTypeChanged", [scripts.api.enum("UserInputType", this.lastType)]); }
    if (!taken || state === END) taken = this.acted(object, state) || taken;
    this.fire(state === BEGIN ? "InputBegan" : state === CHANGE ? "InputChanged" : "InputEnded", [object, taken]);
    return taken;
  }
  key(key, state, e) {
    const o = this.object(TYPE.KEY, key, state);
    let taken = state === BEGIN && this.stage.core.key(key, e);
    const bound = this.begin(o, state, taken);
    if (state === BEGIN && !taken && !(bound && /^(Key[WASD]|Arrow|Space)/.test(e?.code ?? ""))) { this.controls.keys.add(e.code); this.controls.pressed(e.code); if (this.scripts.mouse) this.scripts.fire(this.scripts.mouse, "KeyDown", [e.key.length === 1 ? e.key.toLowerCase() : String.fromCharCode(key % 128)]); this.stage.promptKey(key, true); }
    else if (state === END) { if (this.scripts.mouse) this.scripts.fire(this.scripts.mouse, "KeyUp", [e?.key?.length === 1 ? e.key.toLowerCase() : ""]); this.stage.promptKey(key, false); }
    this.let(o);
  }
  letter(key) { return key >= 33 && key < 127 ? String.fromCharCode(key).toUpperCase() : ""; }
  where(e) { return [e.clientX, e.clientY - this.gui.inset, 0]; }

  // ---- the pointer ----
  down(e) {
    if (e.target.closest?.("[data-ui]")) return; // the client's own buttons
    const { gui, scripts, controls, stage } = this, touch = e.pointerType === "touch", type = touch ? TYPE.TOUCH : e.button === 2 ? TYPE.MOUSE2 : e.button === 1 ? TYPE.MOUSE3 : TYPE.MOUSE1;
    const list = gui.at(e.clientX, e.clientY), taker = gui.taker(list), at = this.where(e), object = this.object(type, 0, BEGIN, at);
    object.busy = true;
    if (!touch) this.buttons.add(type);
    stage.mouse.x = e.clientX; stage.mouse.y = e.clientY;
    if (gui.typing && gui.typing !== taker) gui.blur(gui.typing, false);
    e.preventDefault();
    const p = { object, type, taker, list, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, time: performance.now(), scrollers: touch ? gui.scrollers(list) : null, scroller: null, speed: [0, 0], looking: false };
    for (const i of p.scrollers ?? []) gui.still(i); // (a finger stops what still scrolls)
    this.pointers.set(e.pointerId, p);
    if (type === TYPE.MOUSE1 && (p.bar = gui.barAt(e.clientX, e.clientY, list))) { p.taker = p.bar.i; p.list = []; this.begin(object, BEGIN, true); return; }
    for (const i of list) { if (touch) scripts.fire(i, "MouseEnter", [at[0], at[1]]); scripts.fire(i, "InputBegan", [object]); if (i === taker) break; }
    if (taker && gui.isButton(taker)) { gui.down = taker; gui.hover(taker); this.redraw(taker); scripts.fire(taker, type === TYPE.MOUSE2 ? "MouseButton2Down" : "MouseButton1Down", [at[0], at[1]]); }
    p.grip = !taker && type !== TYPE.MOUSE2 && type !== TYPE.MOUSE3 && stage.grips.down(e.clientX, e.clientY, touch); // (an arrow or ring a script put on a part)
    const taken = this.begin(object, BEGIN, Boolean(taker) || p.grip);
    if (touch) this.fire("TouchStarted", [object, taken]);
    if (!taker && !p.grip) {
      controls.down(e, touch); p.looking = true;
      if (scripts.mouse && !taken) scripts.fire(scripts.mouse, type === TYPE.MOUSE2 ? "Button2Down" : "Button1Down", []);
      if (type !== TYPE.MOUSE2 && !taken && !touch) stage.press(e.clientX, e.clientY);
    }
  }
  redraw(i) { this.gui.mark(i); }
  move(e) {
    const p = this.pointers.get(e.pointerId), { gui, scripts, controls, stage } = this, touch = e.pointerType === "touch";
    if (document.pointerLockElement) { if (!this.caught) { this.caught = true; return; } this.turned[0] += e.movementX; this.turned[1] += e.movementY; controls.look(e.movementX, e.movementY); return; }
    if (!touch) { stage.mouse.x = e.clientX; stage.mouse.y = e.clientY; }
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (p.grip) stage.grips.drag(p.x, p.y);
    if (p.bar) { gui.slide(p.bar, p.x, p.y); return; }
    if (touch) {
      const at = this.where(e);
      this.dress(p.object, p.type, 0, CHANGE, at, [dx, dy, 0]);
      if (!p.dragging && p.scrollers.length && Math.hypot(p.x - p.sx, p.y - p.sy) > 8) {
        const side = Math.abs(p.y - p.sy) >= Math.abs(p.x - p.sx) ? 1 : 0;
        p.dragging = true; p.at = performance.now();
        p.scroller = p.scrollers.find((i) => !i.gone && gui.rolls(i, side)) ?? p.scrollers.find((i) => !i.gone && gui.rolls(i, 1 - side)) ?? null;
        if (gui.down) { const was = gui.down; gui.down = null; gui.hover(null); this.redraw(was); } // (it scrolls: the button under the finger isn't pressed any more)
      }
      if (p.scroller && !p.scroller.gone) {
        const now = performance.now(), dt = Math.max(1, now - p.at) / 1000, k = 1 - Math.exp(-dt * 25);
        p.at = now; p.speed = [p.speed[0] + (-dx / dt - p.speed[0]) * k, p.speed[1] + (-dy / dt - p.speed[1]) * k];
        gui.pull(p.scroller, dx, dy);
      }
      for (const i of p.list) { scripts.fire(i, "InputChanged", [p.object]); if (i === p.taker) break; }
      const taken = this.begin(p.object, CHANGE, Boolean(p.taker) || p.grip);
      this.fire("TouchMoved", [p.object, taken]);
      stage.mouse.x = e.clientX; stage.mouse.y = e.clientY;
    }
    if (p.looking) controls.drag(e, touch, p.type);
  }
  /** Once a frame: the mouse's moves (many to a frame on some mice) as one. */
  frame() {
    const e = this.moves, { gui, scripts, stage } = this, held = Boolean(document.pointerLockElement);
    this.delta = held ? this.turned : [0, 0]; this.turned = [0, 0]; // (a held mouse: how far it went since the last frame, and no more than once)
    if (held && !this.delta[0] && !this.delta[1]) this.moves = null;
    else if (e && e.pointerType !== "touch") {
      this.moves = null;
      const at = this.where(e), was = this.lastAt ?? at;
      stage.mouse.x = e.clientX; stage.mouse.y = e.clientY;
      if (!held) this.delta = [at[0] - was[0], at[1] - was[1]];
      this.lastAt = at;
      const list = e.target.closest?.("[data-ui]") ? [] : gui.at(e.clientX, e.clientY), taker = gui.taker(list), o = this.object(TYPE.MOVE, 0, CHANGE, at, [...this.delta, 0]), over = this.over ?? [];
      const seen = []; for (const i of list) { seen.push(i); if (gui.isButton(i)) break; }
      for (const i of over) if (!seen.includes(i) && !i.gone) { scripts.fire(i, "MouseLeave", [at[0], at[1]]); scripts.fire(i, "InputEnded", [o]); }
      for (const i of seen) { if (!over.includes(i)) { scripts.fire(i, "MouseEnter", [at[0], at[1]]); scripts.fire(i, "InputBegan", [o]); } scripts.fire(i, "MouseMoved", [at[0], at[1]]); scripts.fire(i, "InputChanged", [o]); }
      this.over = seen;
      gui.hover(taker && gui.isButton(taker) ? taker : null);
      stage.pointer(taker);
      stage.grips.hover(e.clientX, e.clientY, held || Boolean(taker) || Boolean(e.target.closest?.("[data-ui]")));
      this.begin(o, CHANGE, Boolean(taker));
      if (scripts.mouse) scripts.fire(scripts.mouse, "Move", []);
      this.let(o);
    }
    this.pad();
  }
  up(e, state) {
    const p = this.pointers.get(e.pointerId), { gui, scripts, controls, stage } = this;
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (e.pointerType !== "touch") this.buttons.delete(p.type);
    const at = this.where(e), touch = p.type === TYPE.TOUCH, list = gui.at(e.clientX, e.clientY), over = gui.taker(list), quick = Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 12;
    this.dress(p.object, p.type, 0, END, at, [0, 0, 0]);
    for (const i of p.list) { if (!i.gone) { scripts.fire(i, "InputEnded", [p.object]); if (touch) scripts.fire(i, "MouseLeave", [at[0], at[1]]); } if (i === p.taker) break; }
    const t = p.bar ? null : p.taker;
    if (p.bar) { this.begin(p.object, END, true); p.object.busy = false; this.let(p.object); return; }
    if (p.scroller && !p.scroller.gone) gui.glide(p.scroller, performance.now() - p.at > 90 ? [0, 0] : p.speed); // (a finger that rested first lets go without a push)
    if (p.grip) stage.grips.up();
    if (t && !t.gone && state === END) {
      if (gui.isButton(t)) {
        if (over === t) scripts.fire(t, p.type === TYPE.MOUSE2 ? "MouseButton2Up" : "MouseButton1Up", [at[0], at[1]]);
        if (over === t && !p.dragging) {
          if (p.type === TYPE.MOUSE2) scripts.fire(t, "MouseButton2Click", []);
          else { scripts.fire(t, "MouseButton1Click", []); if (touch) scripts.fire(t, "TouchTap", [[]]); const now = performance.now(); this.count = this.lastButton === t && now - this.lastClick < 400 ? this.count + 1 : 1; this.lastButton = t; this.lastClick = now; scripts.fire(t, "Activated", [p.object, this.count]); }
        }
      } else if (t.className === "TextBox" && quick) gui.focus(t);
    }
    if (gui.down) { const was = gui.down; gui.down = null; if (!was.gone) this.redraw(was); }
    if (touch) gui.hover(null);
    const taken = this.begin(p.object, END, Boolean(t) || p.grip);
    if (touch) { this.fire("TouchEnded", [p.object, taken]); if (quick && !t && !p.grip && performance.now() - p.time < 500) { this.fire("TouchTap", [[], taken]); this.fire("TouchTapInWorld", [new Val(T.VECTOR2, at.slice(0, 2)), taken]); if (state === END) { stage.press(e.clientX, e.clientY); stage.release(); } } }
    if (p.looking) controls.up(e);
    if (!t && !p.grip && scripts.mouse) scripts.fire(scripts.mouse, p.type === TYPE.MOUSE2 ? "Button2Up" : "Button1Up", []);
    if (!t && !p.grip && !touch && p.type !== TYPE.MOUSE2) stage.release();
    p.object.busy = false; this.let(p.object);
  }
  wheel(e) {
    if (e.target.closest?.("[data-ui]")) return;
    const { gui, scripts } = this, way = -Math.sign(e.deltaY), at = this.where(e), list = gui.at(e.clientX, e.clientY);
    let taken = false;
    for (const i of list) {
      scripts.fire(i, way > 0 ? "MouseWheelForward" : "MouseWheelBackward", [at[0], at[1]]);
      if (gui.v(i, "Active") === true) taken = true;
    }
    const scrollers = gui.scrollers(list);
    if (scrollers.length) {
      // (a wheel's step goes on for a moment; a touchpad sends many small ones, taken as they come)
      const by = (d) => Math.max(-120, Math.min(120, d * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1))) * 0.8, dx = by(e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX), dy = e.shiftKey && !e.deltaX ? 0 : by(e.deltaY), side = Math.abs(dy) >= Math.abs(dx) ? 1 : 0;
      const i = scrollers.find((s) => gui.rolls(s, side)), other = i ? null : side ? scrollers.find((s) => gui.rolls(s, 0)) : null;
      const step = i ? [side ? 0 : dx, side ? dy : 0] : [dy, 0], one = i ?? other;
      taken = true;
      if (one && Math.hypot(...step) >= 40) gui.glide(one, null, step); else if (one) { const c = one.p.CanvasPosition ?? [0, 0]; gui.still(one); gui.scroll(one, [c[0] + step[0], c[1] + step[1]]); }
    }
    const o = this.object(TYPE.WHEEL, 0, CHANGE, [at[0], at[1], way]);
    for (const i of list) scripts.fire(i, "InputChanged", [o]);
    taken = this.begin(o, CHANGE, taken);
    if (!taken) { this.controls.wheel(way); if (scripts.mouse) scripts.fire(scripts.mouse, way > 0 ? "WheelForward" : "WheelBackward", []); }
    this.let(o);
  }

  // ---- gamepads ----
  pads() { return [...(navigator.getGamepads?.() ?? [])].filter(Boolean); }
  pad() {
    const pad = this.pads()[0];
    if (!pad) { this.controls.padStick = null; return; }
    pad.buttons.forEach((b, n) => {
      const key = PAD[n]; if (!key || b.pressed === Boolean(this.lastPad[n])) return;
      this.lastPad[n] = b.pressed; this.keys[b.pressed ? "add" : "delete"](key);
      const o = this.object(TYPE.PAD, key, b.pressed ? BEGIN : END, [0, 0, b.value]), taken = this.begin(o, b.pressed ? BEGIN : END, false);
      if (key === 1002) this.controls.padJump = b.pressed && !taken; else if (key === 1009 && b.pressed && !taken) this.controls.wheel(0);
      else if (key === 1006 && !taken) b.pressed ? this.stage.press(innerWidth / 2, innerHeight / 2) : this.stage.release();
      this.stage.promptKey(key, b.pressed); this.let(o);
    });
    const dead = (v) => (Math.abs(v) < 0.15 ? 0 : v), [x = 0, y = 0, rx = 0, ry = 0] = pad.axes.map(dead);
    this.controls.padStick = { x, y, rx, ry };
    for (const [key, a, b, n] of [[1016, x, y, 0], [1017, rx, ry, 1]]) { const was = (this.sticks ??= [[0, 0], [0, 0]])[n]; if (was[0] === a && was[1] === b) continue; this.sticks[n] = [a, b]; const o = this.object(TYPE.PAD, key, CHANGE, [a, -b, 0]); this.begin(o, CHANGE, false); this.let(o); }
  }
  padState() { return []; }
  /** ContextActionService's buttons for fingers. */
  actions(all) {
    for (const [name, e] of this.made) if (!all.get(name)?.button) { e.remove(); this.made.delete(name); }
    if (!this.stage.touch) return;
    for (const a of all.values()) if (a.button && !this.made.has(a.name)) {
      const e = document.createElement("button"), n = this.made.size, spots = [[126, 44], [118, 118], [44, 134], [200, 60], [190, 140], [120, 200]], [r, b] = spots[n % spots.length];
      e.dataset.ui = ""; e.className = "act"; e.textContent = ""; e.style.right = `${r}px`; e.style.bottom = `${b}px`;
      const send = (state) => { const o = this.object(TYPE.TOUCH, 0, state); this.scripts.vm.fire(0, "action", [a.name, this.scripts.api.enum("UserInputState", state), o]); this.let(o); };
      e.addEventListener("pointerdown", (x) => { x.preventDefault(); e.setPointerCapture(x.pointerId); send(BEGIN); }); e.addEventListener("pointerup", () => send(END)); e.addEventListener("pointercancel", () => send(CANCEL));
      document.getElementById("ui").append(e); this.made.set(a.name, e);
    }
  }
  button(name, { title, image, at }) { const e = this.made.get(name); if (!e) return; if (title !== undefined) e.textContent = title; if (image) { e.style.background = `url("${this.stage.url(image)}") center/60% no-repeat #0007`; } if (at) { e.style.right = e.style.bottom = "auto"; e.style.left = `calc(100vw - 180px + ${at[0][0] * 180 + at[0][1]}px)`; e.style.top = `calc(100vh - 180px + ${at[1][0] * 180 + at[1][1]}px)`; } }
}
