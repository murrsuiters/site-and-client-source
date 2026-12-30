// The thumbstick, with the numbers of Roblox's own DynamicThumbstick: it waits
// at the bottom left until it is first touched, then comes up under the thumb
// anywhere in its part of the screen, trailing dots, and is at full speed
// after 20 pixels (40 on a tablet).
const DOTS = [0.89, 0.7, 0.6, 0.5, 0.4, 0.3, 0.25];

export class Stick {
  constructor(e) {
    this.e = e; this.first = true; this.from = null;
    const part = (name) => { const i = document.createElement("i"); i.className = name; e.append(i); return i; };
    this.dots = DOTS.map((o) => { const d = part("dot"); d.style.setProperty("--o", o); return d; }); this.rest = part("rest"); this.knob = part("knob");
    const size = () => { this.k = Math.min(innerWidth, innerHeight) > 500 ? 2 : 1; e.style.setProperty("--k", this.k); }; size(); addEventListener("resize", size);
  }
  /** Whether a finger put here walks: the bottom 40% held upright, else the left 40% below the top third. */
  inside(x, y) { return innerHeight > innerWidth ? y >= innerHeight * 0.6 : x <= innerWidth * 0.4 && y >= innerHeight / 3; }
  down(x, y) { this.from = { x, y }; if (this.first) { this.first = false; this.e.classList.add("used"); } }
  /** The finger moved: which way that walks, up to 1 long. */
  move(x, y) {
    const { from, k } = this, dx = x - from.x, dy = y - from.y, l = Math.hypot(dx, dy), v = l < 2 * k ? 0 : Math.min(1, l / (20 * k)) / l;
    this.e.classList.add("on"); this.knob.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    // Seven dots at most, from the thumb back to where it came down; the last one shrinks away.
    const start = 32.5 * k, room = l - 20 * k, gap = Math.max(14 * k, room / DOTS.length);
    this.dots.forEach((d, n) => {
      const at = start + gap * n, shown = at - gap < room && l > 0; d.style.visibility = shown ? "" : "hidden";
      if (shown) d.style.transform = `translate(${x - (dx / l) * at}px, ${y - (dy / l) * at}px) translate(-50%, -50%) scale(${Math.max(0, Math.min(1, 1 - (at - room) / gap))})`;
    });
    return { x: dx * v, y: dy * v };
  }
  up() { this.from = null; this.e.classList.remove("on"); }
}
