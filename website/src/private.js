// Private servers: a server of a game for its owner and the players they let in, bought with Reggie Coins (1 day 100, 30 days 1,000).
// For GOATED(ECH) only (PRIVATE_PLACES). Buying again while it runs adds the time on.
//
//   GET  /api/private?place=1     { plans, coins, mine: {...} | null, invited: [...] } for the signed-in account
//   POST /api/private/buy         { place, plan: "day" | "month" }
//   POST /api/private/invite      { place, name }        the owner lets a player in (by username)
//   POST /api/private/remove      { place, userId }      the owner takes a player off the list
//   POST /api/private/friends     { place, on }          the owner's friends may join (or not)
//   POST /api/private/new-link    { place }              a new invite link (the old one stops working)
//   POST /api/private/redeem      { code }               an invite link: the player is put on that server's list -> { placeId }
//
// Joining: the game's page sets the reggie_server cookie to "<placeId>|p<id>"; host.js asks access() and sends the host the server's
// own number ("1:50" .. "1:99", private_servers.slot) with private: true, so the place's server limit doesn't apply (server.mjs). A
// number is held by one server while it runs and for SLOT_REST after (the host takes everyone out when it ends: /__game/private), so the
// next owner of that number starts with an empty server.
import { all, first, getState, run } from "./db.js";
import { accountFor, displayNameOf, idOfName, usersByIds } from "./accounts.js";
import { bodyJson, json, randomToken } from "./http.js";
import { check } from "./ratelimit.js";
import { coinsOf, COINS_SQL } from "./minutes.js";
import { tellHost } from "./host.js";

export const PRIVATE_PLACES = [1];
export const PLANS = { day: { coins: 100, ms: 24 * 3600e3, label: "1 day" }, month: { coins: 1000, ms: 30 * 24 * 3600e3, label: "30 days" } };
const SLOT_FIRST = 50, SLOT_LAST = 99;
const SLOT_REST = 15 * 60e3;
const MEMBERS_MAX = 50;

const serverKey = (row) => `${row.place_id}:${row.slot}`;
const active = (row, now = Date.now()) => Boolean(row && row.slot !== null && row.expires > now);

async function friendsOf(env, id) {
  const { value } = await getState(env, "friends", { friends: {} });
  return new Set((value.friends?.[String(Number(id))] ?? []).map(Number));
}

/** May this account join the private server id of placeId? { server, row } or { error }. (host.js join) */
export async function access(env, me, placeId, id) {
  const row = await first(env, "SELECT * FROM private_servers WHERE id = ? AND place_id = ?", Number(id), Number(placeId));
  if (!row) return { error: "That private server doesn't exist." };
  if (!active(row)) return { error: "That private server has expired." };
  let ok = row.owner_id === me.id
    || Boolean(await first(env, "SELECT 1 AS x FROM private_members WHERE server_id = ? AND user_id = ?", row.id, me.id));
  if (!ok && row.friends) ok = (await friendsOf(env, row.owner_id)).has(me.id);
  if (!ok) return { error: "You aren't on this private server's list. Ask its owner for an invite." };
  return { server: serverKey(row), until: row.expires, row };
}

async function people(env, ids) {
  const users = await usersByIds(env, ids);
  return ids.map((id) => ({ id, name: users.get(id)?.name ?? "?", displayName: displayNameOf(users.get(id)) ?? "?" }));
}

async function view(env, me, placeId, origin) {
  const now = Date.now();
  const mine = await first(env, "SELECT * FROM private_servers WHERE owner_id = ? AND place_id = ?", me.id, placeId);
  let mineOut = null;
  if (mine) {
    const ids = (await all(env, "SELECT user_id FROM private_members WHERE server_id = ? ORDER BY rowid", mine.id)).map((r) => r.user_id);
    mineOut = { id: mine.id, active: active(mine, now), expires: mine.expires, friends: Boolean(mine.friends), link: `${origin}/#private/${mine.code}`, members: await people(env, ids) };
  }
  const rows = await all(env, `SELECT s.* FROM private_servers s JOIN private_members m ON m.server_id = s.id
    WHERE m.user_id = ? AND s.place_id = ? AND s.slot IS NOT NULL AND s.expires > ?`, me.id, placeId, now);
  // and the friends' servers open to friends
  const friendIds = [...await friendsOf(env, me.id)];
  if (friendIds.length) {
    const open = await all(env, `SELECT * FROM private_servers WHERE place_id = ? AND friends = 1 AND slot IS NOT NULL AND expires > ? AND owner_id IN (${friendIds.map(() => "?").join(",")})`, placeId, now, ...friendIds);
    for (const row of open) if (!rows.some((r) => r.id === row.id) && (await friendsOf(env, row.owner_id)).has(me.id)) rows.push(row);
  }
  const owners = await people(env, [...new Set(rows.map((r) => r.owner_id))]);
  const invited = rows.filter((r) => r.owner_id !== me.id).map((r) => ({ id: r.id, expires: r.expires, owner: owners.find((o) => o.id === r.owner_id) }));
  return { place: placeId, plans: Object.entries(PLANS).map(([id, p]) => ({ id, coins: p.coins, label: p.label })), coins: await coinsOf(env, me.id), mine: mineOut, invited };
}

/** A free server number for placeId (none held by a running server, or one that ended less than SLOT_REST ago), or null. */
async function freeSlot(env, placeId, now) {
  const held = new Set((await all(env, "SELECT slot FROM private_servers WHERE place_id = ? AND slot IS NOT NULL AND expires > ?", placeId, now - SLOT_REST)).map((r) => r.slot));
  for (let n = SLOT_FIRST; n <= SLOT_LAST; n++) if (!held.has(n)) return n;
  return null;
}

async function buy(c, me, placeId, planId) {
  const { env } = c;
  const plan = PLANS[planId];
  if (!plan) return json(400, { error: "Pick 1 day or 30 days." });
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = Date.now();
    const mine = await first(env, "SELECT * FROM private_servers WHERE owner_id = ? AND place_id = ?", me.id, placeId);
    const running = active(mine, now);
    // Still running: more time on the same server. Ended: its number again if nobody took it, else a free one.
    let slot = running ? mine.slot : null;
    if (!running) {
      const taken = mine?.slot !== null && mine?.slot !== undefined
        ? await first(env, "SELECT 1 AS x FROM private_servers WHERE place_id = ? AND slot = ? AND id != ?", placeId, mine.slot, mine.id) : null;
      slot = mine?.slot !== null && mine?.slot !== undefined && !taken && mine.expires <= now - SLOT_REST ? mine.slot : await freeSlot(env, placeId, now);
      if (slot === null) return json(409, { error: "Every private server is taken right now. Try again later." });
    }
    const expires = (running ? mine.expires : now) + plan.ms;
    const spend = `ps:${randomToken(12)}`;
    // One transaction: the coins are taken only while the balance covers them, and the server is written only if they were.
    const statements = [
      env.DB.prepare(`INSERT INTO coin_spends (id, user_id, coins, at, what) SELECT ?2, ?1, ?3, ?4, ?5 WHERE ${COINS_SQL} >= ?3`)
        .bind(me.id, spend, plan.coins, now, `private server ${placeId} ${planId}`),
      // (an ended server elsewhere holding this number gives it up)
      env.DB.prepare("UPDATE private_servers SET slot = NULL WHERE place_id = ? AND slot = ? AND owner_id != ? AND expires <= ? AND EXISTS (SELECT 1 FROM coin_spends WHERE id = ?)")
        .bind(placeId, slot, me.id, now - SLOT_REST, spend),
      mine
        ? env.DB.prepare("UPDATE private_servers SET slot = ?, expires = ? WHERE id = ? AND EXISTS (SELECT 1 FROM coin_spends WHERE id = ?)").bind(slot, expires, mine.id, spend)
        : env.DB.prepare("INSERT INTO private_servers (owner_id, place_id, slot, expires, created, code) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM coin_spends WHERE id = ?)")
          .bind(me.id, placeId, slot, expires, now, randomToken(12), spend)
    ];
    try {
      await env.DB.batch(statements);
    } catch (error) {
      if (/UNIQUE/i.test(String(error?.message))) continue; // (someone took that number at the same moment: another one)
      throw error;
    }
    if (!(await first(env, "SELECT 1 AS x FROM coin_spends WHERE id = ?", spend))) return json(402, { error: `That costs ${plan.coins.toLocaleString()} coins.` });
    c.ctx.waitUntil(tellHost(env, "/__game/private", { server: `${placeId}:${slot}`, until: expires }));
    return json(200, { ok: true, expires, ...await view(env, me, placeId, c.url.origin) });
  }
  return json(503, { error: "Busy, try again." });
}

export async function handle(c) {
  const { path, method, env } = c;
  if (!path.startsWith("/api/private")) return null;
  const me = await accountFor(c);
  if (!me) return json(401, { error: "Sign in first." });
  if (method === "GET" && path === "/api/private") {
    const placeId = Number(c.url.searchParams.get("place"));
    if (!PRIVATE_PLACES.includes(placeId)) return json(200, { place: placeId, available: false });
    return json(200, { available: true, ...await view(env, me, placeId, c.url.origin) }, { "Cache-Control": "no-store" });
  }
  if (method !== "POST") return json(405, { error: "POST only." });
  if (c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  const slowed = await check(c, "that", [["soft", `private:${me.id}`, 30, 60]], { me });
  if (slowed) return slowed;
  const body = await bodyJson(c.request, 4096).catch(() => ({}));

  if (path === "/api/private/redeem") {
    const code = String(body.code ?? "");
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(code)) return json(400, { error: "That invite link isn't right." });
    const row = await first(env, "SELECT * FROM private_servers WHERE code = ?", code);
    if (!row) return json(404, { error: "That invite link doesn't work any more." });
    if (!active(row)) return json(410, { error: "That private server has expired." });
    if (row.owner_id !== me.id) {
      const count = (await first(env, "SELECT COUNT(*) AS n FROM private_members WHERE server_id = ?", row.id))?.n ?? 0;
      if (count >= MEMBERS_MAX && !(await first(env, "SELECT 1 AS x FROM private_members WHERE server_id = ? AND user_id = ?", row.id, me.id))) return json(409, { error: "That private server's list is full." });
      await run(env, "INSERT OR IGNORE INTO private_members (server_id, user_id) VALUES (?, ?)", row.id, me.id);
    }
    return json(200, { ok: true, placeId: row.place_id, id: row.id });
  }

  const placeId = Number(body.place);
  if (!PRIVATE_PLACES.includes(placeId)) return json(400, { error: "Private servers are only for GOATED." });
  if (path === "/api/private/buy") return buy(c, me, placeId, String(body.plan ?? ""));

  const mine = await first(env, "SELECT * FROM private_servers WHERE owner_id = ? AND place_id = ?", me.id, placeId);
  if (!mine) return json(404, { error: "You don't have a private server for this game." });
  if (path === "/api/private/invite") {
    const id = await idOfName(env, String(body.name ?? "").replace(/^@/, "").trim().slice(0, 40));
    if (!id) return json(404, { error: "No account has that username." });
    if (id === me.id) return json(400, { error: "That's you." });
    const count = (await first(env, "SELECT COUNT(*) AS n FROM private_members WHERE server_id = ?", mine.id))?.n ?? 0;
    if (count >= MEMBERS_MAX) return json(409, { error: `The list holds ${MEMBERS_MAX} players at most.` });
    await run(env, "INSERT OR IGNORE INTO private_members (server_id, user_id) VALUES (?, ?)", mine.id, id);
  } else if (path === "/api/private/remove") {
    await run(env, "DELETE FROM private_members WHERE server_id = ? AND user_id = ?", mine.id, Number(body.userId));
  } else if (path === "/api/private/friends") {
    await run(env, "UPDATE private_servers SET friends = ? WHERE id = ?", body.on ? 1 : 0, mine.id);
  } else if (path === "/api/private/new-link") {
    await run(env, "UPDATE private_servers SET code = ? WHERE id = ?", randomToken(12), mine.id);
  } else return json(404, { error: "Not found." });
  return json(200, { ok: true, ...await view(env, me, placeId, c.url.origin) });
}
