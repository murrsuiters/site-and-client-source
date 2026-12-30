// The coming soon screen (admin panel, "Coming soon"): while it is on, the
// site shows a coming soon page instead of itself and nobody joins a game,
// except the admin and accounts given the early tester role.
//
//   state "coming-soon"   { enabled, date | null }   date: when it opens (ms since 1970)
//   GET /api/coming-soon  { active, date, access, signedIn }   (what the page shows)
//
// With a date the screen counts down to it and the site opens by itself when
// it passes; without one it only says coming soon, until it is turned off.
// Signing in works throughout (testers have to), and so does signing up.
import { accountFor, isStaff } from "./accounts.js";
import { getState, setState } from "./db.js";
import { json } from "./http.js";

export const DEFAULT = { enabled: false, date: null };
const FAR = 5 * 365 * 864e5;

export async function settings(env) {
  const { value } = await getState(env, "coming-soon", DEFAULT);
  return { enabled: Boolean(value?.enabled), date: Number(value?.date) > 0 ? Number(value.date) : null };
}
export async function save(env, { enabled, date }) {
  const next = { enabled: Boolean(enabled), date: date ?? null };
  await setState(env, "coming-soon", next);
  return next;
}

/** A date from the panel (ISO text or ms) as ms, null for none; undefined when it is not a usable date. */
export function parseDate(value, now = Date.now()) {
  if (value === null || value === undefined || value === "") return null;
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms) || ms < now - 864e5 || ms > now + FAR) return undefined;
  return Math.round(ms);
}

/** Whether the screen is up now: on, and its date (if any) not reached. */
export const isActive = (s, now = Date.now()) => Boolean(s.enabled && !(s.date && s.date <= now));
/** Who gets past it: the admin and the early testers. */
export const hasAccess = (user) => Boolean(user && (isStaff(user) || user.tester));

/** The message a join gets while the screen is up for this account, or null. */
export async function joinBlock(env, user) {
  const s = await settings(env);
  if (!isActive(s) || hasAccess(user)) return null;
  return user
    ? "Reggie's Client is coming soon: games open for early testers only until launch."
    : "Reggie's Client is coming soon: games open for early testers only until launch. Sign in if you are one.";
}

export async function handle(c) {
  if (c.path !== "/api/coming-soon" || c.method !== "GET") return null;
  const me = await accountFor(c);
  const s = await settings(c.env);
  return json(200, { active: isActive(s), date: s.date, access: hasAccess(me), signedIn: Boolean(me), now: Date.now() }, { "Cache-Control": "no-store" });
}
