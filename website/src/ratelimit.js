// Rate limits for the site's costlier or abusable calls: importing items,
// copying a Roblox character, signing in or up, changing a password, and
// the lookups that read a lot (the catalog, avatar scenes, search).
//
//   strict(...)  counted in D1, the same from every Cloudflare location: for the slow
//                limits (an hour) on things that cost a download or can be guessed
//   soft(...)    counted in the Worker's memory, per location: for the frequent
//                lookups, where a D1 write on every call would cost more than it saves
//
// Over a limit the answer is 429 with Retry-After and a message in `error`
// (the page shows it). The admin is exempt from the limits on items.
import { run, first } from "./db.js";
import { json } from "./http.js";
import { isAdmin } from "./accounts.js";

export const ipOf = (c) => c.request.headers.get("CF-Connecting-IP") ?? "unknown";

const memory = new Map();
/** At most `limit` calls per `seconds` for `key`, counted in this Worker; { ok, retry } (seconds). */
export function soft(key, limit, seconds) {
  const now = Date.now();
  if (memory.size > 5000) for (const [k, v] of memory) if (v.until < now) memory.delete(k);
  let entry = memory.get(key);
  if (!entry || entry.until < now) { entry = { count: 0, until: now + seconds * 1000 }; memory.set(key, entry); }
  entry.count++;
  return { ok: entry.count <= limit, retry: Math.ceil((entry.until - now) / 1000) };
}

/** At most `limit` calls per `seconds` for `key`, counted in D1 (fixed windows); { ok, retry }. */
export async function strict(env, key, limit, seconds) {
  const now = Date.now(), window = Math.floor(now / (seconds * 1000)), until = (window + 1) * seconds * 1000;
  const row = await first(env,
    "INSERT INTO rate_limits (key, window, count, until) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window = excluded.window THEN count + 1 ELSE 1 END, window = excluded.window, until = excluded.until RETURNING count",
    key, window, until);
  if (Math.random() < 0.01) await run(env, "DELETE FROM rate_limits WHERE until < ?", now - 864e5).catch(() => {});
  return { ok: (row?.count ?? 1) <= limit, retry: Math.ceil((until - now) / 1000) };
}

/** The 429 answer. */
export function tooMany(retry, what = "that") {
  const wait = retry >= 90 ? `${Math.ceil(retry / 60)} minutes` : `${Math.max(1, retry)} seconds`;
  return json(429, { error: `You're doing ${what} too fast. Try again in ${wait}.` }, { "Retry-After": String(Math.max(1, retry)) });
}

/**
 * Checks several limits at once: rules = [["strict" | "soft", key, limit, seconds], ...];
 * returns a 429 Response for the first one over, else null. `me` (an account) that is the
 * admin skips it when `adminFree`.
 */
export async function check(c, what, rules, { me = null, adminFree = true } = {}) {
  if (adminFree && me && isAdmin(me)) return null;
  for (const [kind, key, limit, seconds] of rules) {
    const result = kind === "strict" ? await strict(c.env, key, limit, seconds) : soft(key, limit, seconds);
    if (!result.ok) return tooMany(result.retry, what);
  }
  return null;
}
