// Assets from Roblox by id, through relay.js; for the page and for the server's worker.
import { gunzipSync } from "fflate";
/** Several at once, each asked for once. asset(id): its bytes, or null when Roblox doesn't give it out. */
export function robloxAssets(relay, cookie) {
  const known = new Map(), queue = [];
  let running = 0;
  const count = { here: 0, refused: 0, broken: 0 };
  async function load(id) {
    for (let tries = 0; ; tries++) {
      const r = await fetch(relay, { method: "POST", headers: { "Content-Type": "text/plain" }, body: `${id}\n${cookie}`, signal: AbortSignal.timeout?.(60_000) }).catch(() => null);
      if (r?.ok) { const b = new Uint8Array(await r.arrayBuffer()); count.here++; return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b; }
      if (r && r.status < 500 && r.status !== 429) { count.refused++; return null; }
      if (tries === 3) { count.broken++; return null; }
      await new Promise((done) => setTimeout(done, 1000 * 2 ** tries));
    }
  }
  const pump = () => { while (running < 6 && queue.length) { const [id, done] = queue.shift(); running++; load(id).catch(() => null).then((b) => { running--; done(b); pump(); }); } };
  return { count, asset(id) { id = String(id); if (!known.has(id)) known.set(id, new Promise((done) => { queue.push([id, done]); pump(); })); return known.get(id); } };
}
