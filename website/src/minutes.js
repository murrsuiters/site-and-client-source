// Minutes: time spent in GOATED(ECH), saved on the account, a currency on the site and a leaderboard.
//
//   GET /api/minutes      { minutes, top: [{ rank, userId, name, displayName, minutes }] } for the signed-in account
//
// Crediting: the host sends everyone in a game every 20 s (host.js /__host/presence-sync); each listed player in a game that counts
// (MINUTES_PLACES) is credited the time since the last list that had them (90 s at most, so a gap in the host's lists never pays out).
// Nothing is lost when someone logs off: it is already in the table. The table keeps whole seconds; the page shows whole minutes.
import { all, first } from "./db.js";
import { accountFor, displayNameOf, usersByIds } from "./accounts.js";
import { json } from "./http.js";

/** Places whose time counts (GOATED(ECH)). */
export const MINUTES_PLACES = [1];

/** A statement for a batch: credits a player present now. */
export const creditStatement = (env, userId, now) => env.DB.prepare(
  `INSERT INTO minutes (user_id, seconds, credited) VALUES (?1, 0, ?2)
   ON CONFLICT(user_id) DO UPDATE SET
     seconds = seconds + CASE WHEN ?2 - credited BETWEEN 1 AND 90000 THEN (?2 - credited) / 1000 ELSE 0 END,
     credited = ?2`).bind(Number(userId), Number(now));

/** Whole minutes of an account. */
export async function minutesOf(env, userId) {
  const row = await first(env, "SELECT seconds FROM minutes WHERE user_id = ?", Number(userId));
  return Math.floor((row?.seconds ?? 0) / 60);
}

/** Reggie Coins: the minutes played plus the coins bought (not refunded), less the coins spent (private.js). Only the minutes played reach
 *  the leaderboard and the game. */
export async function coinsOf(env, userId) {
  const row = await first(env, `SELECT
      (SELECT COALESCE(SUM(coins), 0) FROM coin_purchases WHERE user_id = ?1 AND refunded = 0) AS bought,
      (SELECT COALESCE(SUM(coins), 0) FROM coin_spends WHERE user_id = ?1) AS spent`, Number(userId));
  return (await minutesOf(env, userId)) + Number(row?.bought ?? 0) - Number(row?.spent ?? 0);
}

/** The same balance as an SQL expression of ?1 (the account), for a spend that must not go below zero in one statement (private.js). */
export const COINS_SQL = `(CAST(COALESCE((SELECT seconds FROM minutes WHERE user_id = ?1), 0) / 60 AS INTEGER)
  + (SELECT COALESCE(SUM(coins), 0) FROM coin_purchases WHERE user_id = ?1 AND refunded = 0)
  - (SELECT COALESCE(SUM(coins), 0) FROM coin_spends WHERE user_id = ?1))`;

/** The ten with the most minutes. */
export async function leaderboard(env, limit = 10) {
  const rows = await all(env, "SELECT user_id, seconds FROM minutes WHERE seconds >= 60 ORDER BY seconds DESC LIMIT ?", limit);
  const users = await usersByIds(env, rows.map((r) => r.user_id));
  return rows.map((r, i) => {
    const u = users.get(r.user_id);
    return { rank: i + 1, userId: r.user_id, name: u?.name ?? "?", displayName: displayNameOf(u) ?? "?", minutes: Math.floor(r.seconds / 60) };
  });
}

export async function handle(c) {
  if (c.path !== "/api/minutes" || c.method !== "GET") return null;
  const me = await accountFor(c);
  if (!me) return json(401, { error: "Sign in first." });
  return json(200, { minutes: await minutesOf(c.env, me.id), coins: await coinsOf(c.env, me.id), top: await leaderboard(c.env) });
}
