// The host PC's log, on the site: what server.mjs prints (its own lines and the game servers' that pass through it) goes here in
// batches every few seconds (POST /__host/log, server.mjs). It can be read with the host key (GET /__host/log: server/tools/host-log.mjs)
// or in the admin panel (GET /api/admin/hostlog, admin.js). Kept KEEP_DAYS days and at most KEEP_ROWS lines.
// The host takes out anything that looks like a key or a token before sending (server.mjs); this keeps lines short and plain.
import { all, run } from "./db.js";

const KEEP_DAYS = 7;
const KEEP_ROWS = 300_000;
const MAX_BATCH = 1000;
const MAX_LINE = 2000;
const whole = (value) => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0);

/** Stores a batch from the host ({ lines: [{ at, line }] }); returns how many. */
export async function store(env, lines) {
  const now = Date.now();
  const rows = (Array.isArray(lines) ? lines : []).slice(0, MAX_BATCH).map((l) => {
    const at = whole(l?.at);
    return { at: at > 0 && at <= now + 60_000 ? at : now, line: String(l?.line ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").slice(0, MAX_LINE) };
  }).filter((r) => r.line.trim());
  if (!rows.length) return 0;
  for (let i = 0; i < rows.length; i += 100) {
    await env.DB.batch(rows.slice(i, i + 100).map((r) => env.DB.prepare("INSERT INTO host_log (at, line) VALUES (?, ?)").bind(r.at, r.line)));
  }
  if (Math.random() < 0.02) {
    await run(env, "DELETE FROM host_log WHERE at < ?", now - KEEP_DAYS * 86_400_000);
    await run(env, "DELETE FROM host_log WHERE id <= (SELECT MAX(id) FROM host_log) - ?", KEEP_ROWS);
  }
  return rows.length;
}

/**
 * Lines, oldest first: { after } those newer than that id, { before } the page before that id, otherwise the newest; { q } only lines
 * containing that text (case-insensitive), { since } only lines from that time (ms) on. Each with its id and time.
 */
export async function list(env, { after = 0, before = 0, limit = 500, q = "", since = 0 } = {}) {
  limit = Math.min(Math.max(whole(limit) || 500, 1), 5000);
  const where = [];
  const args = [];
  if (after > 0) { where.push("id > ?"); args.push(whole(after)); }
  if (before > 0) { where.push("id < ?"); args.push(whole(before)); }
  if (since > 0) { where.push("at >= ?"); args.push(whole(since)); }
  const text = String(q ?? "").slice(0, 200);
  if (text) { where.push("instr(lower(line), ?) > 0"); args.push(text.toLowerCase()); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const order = after > 0 ? "ASC" : "DESC";
  const rows = await all(env, `SELECT id, at, line FROM host_log ${clause} ORDER BY id ${order} LIMIT ?`, ...args, limit);
  return order === "DESC" ? rows.reverse() : rows;
}
