// Every chat message of the games on the host's PC, public, room and private, for the admin panel's chat monitor (moderating
// rooms and whispers as well as the public chat). The game servers print each message (server/tools/server-scripts/chatlog), the host's
// pool turns the lines into POST /__host/chatlog (server.mjs), and the admin reads them with GET /api/admin/chat (admin.js).
//
// Each message is one row of chat_log with its text and names sealed (crypto.js), like the rest of the site's data; only the time
// and the game's id are plain. Kept for KEEP_DAYS days and at most KEEP_ROWS messages.
import { open, seal } from "./crypto.js";
import { all, run } from "./db.js";

const PLACE = "chatlog";
const KEEP_DAYS = 14;
const KEEP_ROWS = 100_000;
const MAX_BATCH = 200;
const cut = (value, max) => String(value ?? "").slice(0, max);
const whole = (value) => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0);

/** One message as the monitor shows it: a fixed set of short fields. */
function clean(entry, now) {
  const at = whole(entry?.at);
  return {
    at: at > 0 && at <= now + 60_000 ? at : now,
    place: whole(entry?.place),
    server: cut(entry?.server, 40),
    uid: whole(entry?.uid),
    name: cut(entry?.name, 40),
    dn: cut(entry?.dn, 60),
    kind: ["all", "team", "private"].includes(entry?.kind) ? entry.kind : "all",
    to: cut(entry?.to, 60),
    scope: cut(entry?.scope, 40),
    room: cut(entry?.room, 60),
    text: cut(entry?.text, 500)
  };
}

/** Stores a batch from the host (POST /__host/chatlog { entries }); returns how many. */
export async function store(env, entries) {
  const now = Date.now();
  const rows = (Array.isArray(entries) ? entries : []).slice(0, MAX_BATCH).map((e) => clean(e, now)).filter((e) => e.text);
  if (!rows.length) return 0;
  const statements = [];
  for (const row of rows) statements.push(env.DB.prepare("INSERT INTO chat_log (at, place_id, data) VALUES (?, ?, ?)").bind(row.at, row.place, await seal(env, PLACE, row)));
  await env.DB.batch(statements);
  // Old rows go now and then, not on every batch.
  if (Math.random() < 0.05) {
    await run(env, "DELETE FROM chat_log WHERE at < ?", now - KEEP_DAYS * 86_400_000);
    await run(env, "DELETE FROM chat_log WHERE id <= (SELECT MAX(id) FROM chat_log) - ?", KEEP_ROWS);
  }
  return rows.length;
}

/**
 * The admin's view: { after } the messages newer than that id (oldest first), { before } the page before that id, or the
 * newest ones. With { from, to } (times) only messages sent in that stretch. Each comes with its id.
 */
export async function list(env, { after = 0, before = 0, from = 0, to = 0, limit = 300 } = {}) {
  limit = Math.min(Math.max(whole(limit) || 300, 1), 500);
  let rows;
  if (after > 0) rows = await all(env, "SELECT id, data FROM chat_log WHERE id > ? ORDER BY id ASC LIMIT ?", after, limit);
  else if (from > 0 || to > 0) rows = (await all(env, "SELECT id, data FROM chat_log WHERE at >= ? AND at < ? AND id < ? ORDER BY id DESC LIMIT ?", whole(from), whole(to) || Number.MAX_SAFE_INTEGER, whole(before) || Number.MAX_SAFE_INTEGER, limit)).reverse();
  else if (before > 0) rows = (await all(env, "SELECT id, data FROM chat_log WHERE id < ? ORDER BY id DESC LIMIT ?", before, limit)).reverse();
  else rows = (await all(env, "SELECT id, data FROM chat_log ORDER BY id DESC LIMIT ?", limit)).reverse();
  const out = [];
  for (const row of rows) {
    try { out.push({ id: row.id, ...(await open(env, PLACE, row.data)) }); } catch { /* a row that can't be read is skipped */ }
  }
  return out;
}
