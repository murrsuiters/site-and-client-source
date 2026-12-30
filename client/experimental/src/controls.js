// The camera and the way to walk, from what input.js leaves over: which way,
// when to jump, where the camera is (Roblox's camera: right button turns it,
// the wheel zooms to first person, shift lock, two fingers).
import * as THREE from "three";
import { Stick } from "./stick.js";

export const touch = matchMedia("(pointer: coarse)").matches || (navigator.maxTouchPoints > 1 && !matchMedia("(pointer: fine)").matches);

export class Controls {
  constructor(canvas, ui) {
    this.canvas = canvas; this.ui = ui;
    this.keys = new Set();
    this.yaw = 0; this.pitch = 0.3; this.distance = this.shown = 12.5;
    this.stick = { x: 0, y: 0 }; this.padStick = null; this.padJump = false;
    this.jumpHeld = false; this.enabled = true; // PlayerModule's controls:Disable()
    this.range = [0.5, 128];
    this.locked = false; this.mayLock = true; this.scriptLock = 0; // shift lock; a script's MouseBehavior
    this.pushed = null; // Player:Move
    this.looking = new Map(); this.walking = null; this.thumb = new Stick(ui.stick);
    addEventListener("blur", () => { this.jumpHeld = false; });
    // The browser can refuse the mouse (for a second after Esc, say): asked again a few times, and with every key and click.
    let tries = 0;
    document.addEventListener("pointerlockchange", () => { if (document.pointerLockElement) tries = 0; });
    document.addEventListener("pointerlockerror", () => { if (tries++ < 5) setTimeout(() => { if (document.hasFocus()) this.holdMouse(); }, 700); else tries = 0; });
    ui.jump.addEventListener("pointerdown", (e) => { e.preventDefault(); this.jumpHeld = this.jumpTapped = true; ui.jump.classList.add("down"); });
    for (const type of ["pointerup", "pointercancel", "pointerleave"]) ui.jump.addEventListener(type, () => { this.jumpHeld = false; ui.jump.classList.remove("down"); });
  }
  /** Off while a script has them (PlayerModule's controls:Disable()): no stick and no jump button then either. */
  get enabled() { return this.on; }
  set enabled(on) { this.on = on; this.ui.stick.hidden = this.ui.jump.hidden = !on; }
  down(e, isTouch) {
    this.canvas.setPointerCapture?.(e.pointerId);
    if (isTouch && this.walking === null && this.enabled && this.thumb.inside(e.clientX, e.clientY)) {
      this.walking = e.pointerId; this.thumb.down(e.clientX, e.clientY);
    } else if (isTouch || e.button === 2) this.looking.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.holdMouse();
  }
  drag(e, isTouch) {
    if (this.walking === e.pointerId) { this.stick = this.thumb.move(e.clientX, e.clientY); return; }
    const last = this.looking.get(e.pointerId);
    if (!last) return;
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    if (this.looking.size === 2) {
      const other = [...this.looking].find(([id]) => id !== e.pointerId)[1], before = Math.hypot(last.x - other.x, last.y - other.y), after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (before > 10 && after > 10) this.zoom(before / after);
    } else this.look(dx, dy, isTouch ? 0.0075 : 0.0055);
    last.x = e.clientX; last.y = e.clientY;
  }
  /** (heading: a script has the camera. What the mouse and Shift do then is for the script alone.) */
  look(dx, dy, k = 0.0035) { if (this.heading !== undefined) return; k *= this.sensitivity ?? 1; this.yaw -= dx * k; this.pitch = Math.max(-1.396, Math.min(1.396, this.pitch + dy * k)); }
  up(e) {
    this.looking.delete(e.pointerId);
    if (this.walking === e.pointerId) { this.walking = null; this.stick = { x: 0, y: 0 }; this.thumb.up(); }
  }
  pressed(code) {
    if ((code === "ShiftLeft" || code === "ShiftRight") && this.mayLock && !touch && this.heading === undefined) { this.locked = !this.locked; this.holdMouse(); }
    if (code === "KeyI") this.zoom(0.8); else if (code === "KeyO") this.zoom(1.25);
  }
  /** The mouse is held in the middle: first person, shift lock, or a script asked for it. */
  holdMouse() {
    const want = !touch && (this.firstPerson || this.locked || this.scriptLock === 1) && !this.free && !this.modal, /* (modal: a menu with a Modal button is open) */ now = document.pointerLockElement === this.canvas;
    if (want && !now) { try { this.canvas.requestPointerLock()?.catch?.(() => {}); } catch {} } else if (!want && now) document.exitPointerLock();
  }
  wheel(way) { if (way === 0) { this.distance = this.distance > 20 ? 0.5 : this.distance > 8 ? 25 : 12.5; this.limit(); } else this.zoom(way > 0 ? 1 / 1.19 : 1.19, way); this.holdMouse(); }
  zoom(k) { const was = this.distance; this.distance = Math.max(this.range[0], Math.min(this.range[1], was * k)); if (this.distance < 1) this.distance = k < 1 ? this.range[0] : Math.min(this.range[1], 1.6); this.limit(); }
  limit() { this.distance = Math.max(this.range[0], Math.min(this.range[1], this.distance)); }
  get firstPerson() { return this.distance < 1; }
  /** Held, or tapped since the last frame (main.js clears it). */
  get jump() { return this.enabled && (this.jumpHeld || this.jumpTapped || this.padJump || this.keys.has("Space")); }
  /** Which way over the ground is asked for, seen from the camera: right, back. */
  wanted() {
    if (!this.enabled) return [0, 0];
    const k = this.keys, on = (...codes) => codes.some((c) => k.has(c)), pad = this.padStick;
    return [(on("KeyD") ? 1 : 0) - (on("KeyA") ? 1 : 0) + this.stick.x + (pad?.x ?? 0), (on("KeyS", "ArrowDown") ? 1 : 0) - (on("KeyW", "ArrowUp") ? 1 : 0) + this.stick.y + (pad?.y ?? 0)];
  }
  move(out) {
    let [x, z] = this.wanted(), turn = true;
    if (this.pushed && !x && !z) { [x, , z] = this.pushed.way; turn = this.pushed.camera; }
    const s = Math.sin(this.heading ?? this.yaw), c = Math.cos(this.heading ?? this.yaw);
    // (a swimmer goes where the camera looks, up and down too)
    const flat = this.swimming && turn && this.heading === undefined ? Math.cos(this.pitch) : 1, up = flat < 1 ? z * Math.sin(this.pitch) : 0;
    if (turn) out.set(x * c + z * s * flat, up, z * c * flat - x * s); else out.set(x, 0, z);
    if (out.length() > 1) out.normalize();
    return out;
  }
  keyTurn(dt) {
    if (this.keys.has("ArrowLeft")) this.yaw += dt * 2.1; if (this.keys.has("ArrowRight")) this.yaw -= dt * 2.1;
    if (this.padStick) this.look(this.padStick.rx * dt * 500, this.padStick.ry * dt * 400, 0.0055);
  }
  /** Where the camera goes: behind the head, closer when something is in between. */
  place(camera, head, sight, dt) {
    const back = new THREE.Vector3(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch));
    let distance = this.firstPerson ? 0 : this.distance;
    camera.position.copy(head);
    if (this.locked && !this.firstPerson) camera.position.add(new THREE.Vector3(Math.cos(this.yaw) * 1.75, 0, -Math.sin(this.yaw) * 1.75));
    if (distance) { const hit = sight(camera.position, back, distance + 0.5); if (hit !== null) distance = Math.max(0.6, Math.min(distance, hit - 0.5)); }
    this.shown = distance < this.shown ? distance : this.shown + (distance - this.shown) * (1 - Math.exp(-dt * 12));
    if (!this.shown && distance) this.shown = 0.6;
    camera.position.addScaledVector(back, this.shown);
    camera.rotation.set(-this.pitch, this.yaw, 0, "YXZ");
  }
}
