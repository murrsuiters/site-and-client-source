// How much the picture may cost. Low Graphics (the menu's Settings and the site's; kept on the device) is for weak graphics chips: a laptop's
// Intel one, a mid-range phone's. The shaders are made without what it leaves out (light.js, look.js), so that this costs nothing; changed in the
// middle of a game, they and all that depends on it are made anew (main.js, switchGraphics).
import { touch } from "./controls.js";

export const LOW = "lite-low";
export const lowChosen = () => { try { return localStorage.getItem(LOW) === "1"; } catch { return false; } };
export const chooseLow = (on) => { try { if (on) localStorage.setItem(LOW, "1"); else localStorage.removeItem(LOW); } catch { /* not kept: a browser without storage */ } };
/** No shadow maps, multisampling, bloom, bumps or shine; fewer lamps; a picture that shrinks until it keeps up with the screen (main.js). */
export let low = lowChosen();
/** The smaller pictures, distances and numbers that phones always get. */
export let phone = touch || low;
/** From now on. Whoever keeps something made by the two above has to be told (main.js, switchGraphics). */
export const setLow = (on) => { low = on; phone = touch || on; };

/**
 * Graphics Quality, chosen by hand (the menu's Settings; 0 is Automatic): 1 to 3 are Low Graphics, 4 to 10 the whole picture, each sharper than the
 * one before; from 9 on as sharp as the screen itself, and 10 sharper still (more pixels drawn than shown, then made smaller: smoother edges).
 * Chosen by hand, it stays as it is: nothing is made softer or left out when frames come late.
 */
export const LOW_LEVELS = 3;
const LEVEL_SHARP = [0.6, 0.8, 1, 0.6, 0.7, 0.8, 0.9, 1, 1, 1.25];
/** Pixels of the picture for each of the page's at this level, on this screen. */
export function levelSharp(level) {
  const n = Math.max(low ? 1 : LOW_LEVELS + 1, Math.min(low ? LOW_LEVELS : 10, level)), dpr = devicePixelRatio || 1, area = Math.max(1, innerWidth * innerHeight);
  const most = n <= LOW_LEVELS ? Math.sqrt(PIXELS / area) : n <= 8 ? Math.sqrt(3.7e6 / area) : n === 9 ? 2 : Math.sqrt(8.3e6 / area) / 1.25; // (10: at most about 4K drawn)
  return Math.min(dpr, 2, most) * LEVEL_SHARP[n - 1];
}
/** What a level turns on and off, when it is chosen: shadows, shadows from lamps, glow. */
export const levelLooks = (level) => ({ shadows: true, lampShadows: level >= 6, glow: level >= 5 });

/**
 * How sharp the picture is with Low Graphics: a share of the screen's own pixels, less as soon as frames come late, so that it stays at 60 a
 * second. Half a second at a time: `frame` after every frame, with how long it took to come and how much of that was the page's own work.
 */
const STEPS = [1, 0.85, 0.72, 0.6, 0.5];
const PIXELS = 1.05e6; // (1366 x 768: a bigger or denser screen starts at no more than this)
const REST = 20; // half seconds without a late frame before it tries a sharper picture; twice as many each time that was too much
export class Pace {
  /** Without Low Graphics (main.js): other steps, more pixels, and no sharper than `most` pixels a page pixel. */
  constructor({ steps = STEPS, pixels = PIXELS, most = Infinity, rest = REST } = {}) {
    this.steps = steps; this.least = steps.length - 1; this.pixels = pixels; this.most = most;
    this.step = steps === STEPS ? 1 : 0; this.n = this.late = this.busy = this.good = this.held = 0; this.rest = this.firstRest = rest; this.wait = 6; this.down = null; this.up = false; this.hold = 120; }
  /** The map is still arriving (parts being built, a burst of new things): frames late now say nothing about the picture. Counting starts again a second after. */
  calm() { this.n = this.late = this.busy = 0; this.wait = Math.max(this.wait, 2); this.down = null; this.up = false; }
  /** Pixels of the picture for each of the page's. */
  sharp() { return Math.min(this.most, devicePixelRatio || 1, Math.sqrt(this.pixels / Math.max(1, innerWidth * innerHeight))) * this.steps[this.step]; }
  to(step) { this.step = step; this.good = 0; this.wait = 1; return true; }
  /** Whether the picture changes size now. ms: since the frame before; work: of this one, in the page. */
  frame(ms, work) {
    if (ms > 250) { this.n = this.late = this.busy = 0; return false; } // (another tab, or something arriving: not the picture's doing)
    this.n++; if (ms > 20) { this.late++; if (work > 13) this.busy++; }
    const many = this.up && this.n >= 12 && this.late > 3 && this.wait === 0; // (a try that is too much is over at once)
    if (this.n < 30 && !many) return false;
    const share = this.late / this.n, own = this.busy > this.late * 0.6; this.n = this.late = this.busy = 0;
    if (this.wait > 0) { this.wait--; return false; } // (the start, or just changed: that itself takes a frame or two)
    if (this.held > 0) this.held--;
    if (share <= 0.08) {
      this.down = null;
      if (share > 0.04) { this.good = 0; return false; } // (a hitch or two in half a second, as when something loads, is not slow)
      if (++this.good >= 10) this.up = false; // (it holds)
      if (this.step === 0 || this.good < this.rest) return false;
      this.up = true; return this.to(this.step - 1);
    }
    this.good = 0;
    if (this.up) { this.up = false; this.rest = Math.min(1200, this.rest * 3); return this.to(this.step + 1); }
    if (own || this.held) return false;
    this.down ??= { from: this.step, late: share };
    if (this.step < this.least) return this.to(Math.min(this.least, this.step + (share > 0.5 ? 2 : 1)));
    // As soft as it gets. Did that help at all? If not, something else holds it up (a phone saving power draws 30 a second at most): back.
    const { from, late } = this.down; this.down = null;
    if (from === this.least || share < 0.25 || share < late * 0.8) return false;
    this.held = this.hold; this.hold = Math.min(2400, this.hold * 4); return this.to(from);
  }
}
