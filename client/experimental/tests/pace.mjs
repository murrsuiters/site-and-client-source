// Low Graphics' sharpness (src/quality.js, Pace) on made-up machines: ms a frame takes by its million pixels, on a screen of 60 a second.
//   node client/experimental/tests/pace.mjs
import { readFileSync } from "node:fs";
Object.assign(globalThis, { innerWidth: 1366, innerHeight: 768, devicePixelRatio: 1, localStorage: { getItem: () => null } });
const { Pace } = await import(`data:text/javascript,${encodeURIComponent(readFileSync(new URL("../src/quality.js", import.meta.url), "utf8").replace(/^import .*$/m, "const touch = false;"))}`);
let bad = 0;
/** most: share of late frames allowed (null: they always are); steps: where it may end. */
function machine(name, need, most, steps, work = 5) {
  const pace = new Pace(); let at = 0, late = 0, n = 0;
  while (at < 300000) { const ms = Math.max(1, Math.ceil(need(pace.sharp() ** 2 * 1366 * 768 / 1e6, at) / 16.7)) * 16.7; at += ms; n++; if (ms > 20) late++; pace.frame(ms, work); }
  const ok = (most === null || late / n <= most) && steps.includes(pace.step); if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} ${name}: ${(late / n * 100).toFixed(1)}% late, ends at step ${pace.step}`);
}
machine("fast", (px) => 4 + 6 * px, 0, [0]);
machine("a little too slow for the whole picture", (px) => 3 + 15 * px, 0.02, [1]);
machine("slow", (px) => 4 + 25 * px, 0.03, [3]);
machine("a crowd for a minute", (px, at) => 4 + (at > 6e4 && at < 12e4 ? 22 : 10) * px, 0.02, [0]);
machine("never more than 30 a second", () => 33, null, [1]);
machine("held up by the page itself", () => 25, null, [1], 20);
console.log(bad ? `${bad} wrong` : "all good"); process.exit(bad ? 1 : 0);
