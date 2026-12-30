// How Roblox's own menus move: springs without a bounce for the player list
// (its useSlideOpenCloseAnimation), tweens for the Esc menu and the notices.
export const QUAD_IN = "cubic-bezier(.11,0,.5,0)", QUAD_OUT = "cubic-bezier(.5,1,.89,1)", QUART_OUT = "cubic-bezier(.25,1,.5,1)", QUART_IN_OUT = "cubic-bezier(.76,0,.24,1)", SINE_IN_OUT = "cubic-bezier(.37,0,.63,1)";
/** Someone who asked their device for less movement gets none. */
export const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** From one place to another in `ms`; what comes after it once it is there (nothing comes after one that was cut short). */
export function tween(e, frames, ms, easing, after) {
  const a = e.animate(frames, { duration: ms, easing, fill: "forwards" });
  a.onfinish = () => { after?.(); a.cancel(); };
  return a;
}

/** Sideways to `to` (in widths of its own), as a spring of `hz` goes there, from `from` or, when it is already on its way, from where it is. */
export function glide(e, from, to, hz, after) {
  const now = e.glide ? new DOMMatrixReadOnly(getComputedStyle(e).transform).m41 / (e.offsetWidth || 1) : from;
  e.glide?.cancel(); e.glide = null;
  if (still() || !e.animate) { after?.(); return; }
  const end = 9.2, frames = Array.from({ length: 25 }, (_, n) => { const t = (n / 24) * end; return { transform: `translateX(${(to + (now - to) * (1 + t) * Math.exp(-t)) * 100}%)` }; });
  const a = (e.glide = tween(e, frames, (end / (2 * Math.PI * hz)) * 1000, "linear", () => { if (e.glide === a) e.glide = null; after?.(); }));
}
