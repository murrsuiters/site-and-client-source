// Deleting an account and everything the site keeps about it (the right to be forgotten: /delete-my-data). Only the owner, from
// the admin panel (admin.js: POST /api/admin/delete-account, then /api/admin/delete-account-chat until it says done).
//
// What goes, by where it is kept:
//   accounts          the account itself (name, display name, password hash, profile, badges, age-check result, Discord link)
//   logins            its sessions (signed out everywhere)
//   outfits           its avatar, outfits and inventory
//   online            where it is playing
//   discord_links, discord_states, password_resets
//   fps_hw, fps_page, fps_log   its performance reports
//   site_chats ...    its direct chats (both sides: the chat can't go on without it), its messages and memberships in group chats
//   state "friends"   its friends and friend requests, on both sides
//   state "flags"     its moderation flags
//   R2 headshots/<id>-*   its avatar pictures
//   chat_log          its in-game chat messages (sealed rows: read and removed a page at a time, deleteChatPage)
// Kept: the audit log line that an account (by its id) was deleted. The game servers' own saves (DataStores) are on the host PC.
import { open } from "./crypto.js";
import { all, casState, getState, run } from "./db.js";
import { clearFlags } from "./flags.js";
import { forgetUser } from "./sitechat.js";

/** Removes the account `user` (from accounts.userById) and its data, except the in-game chat log. Returns counts of what went. */
export async function deleteAccount(env, user) {
  const id = Number(user.id);
  const counts = {};
  const del = async (label, sql, ...args) => { counts[label] = (await run(env, sql, ...args)).meta?.changes ?? 0; };

  // Friends and requests, on both sides (compare-and-set, as friends.js writes it).
  for (let attempt = 0; attempt < 5; attempt++) {
    const { value, version } = await getState(env, "friends", { friends: {}, requests: [] });
    if (version < 0) break;
    const friends = {};
    for (const [k, list] of Object.entries(value.friends ?? {})) {
      if (Number(k) === id) continue;
      friends[k] = (list ?? []).filter((x) => Number(x) !== id);
    }
    const requests = (value.requests ?? []).filter((r) => Number(r.from) !== id && Number(r.to) !== id);
    counts.friendRequests = (value.requests ?? []).length - requests.length;
    if (await casState(env, "friends", { ...value, friends, requests }, version)) break;
  }

  // Site chats: its direct chats wholly; in group chats, its messages and its place.
  Object.assign(counts, await forgetUser(env, id));

  await del("sessions", "DELETE FROM logins WHERE user_id = ?", id);
  await del("outfit", "DELETE FROM outfits WHERE user_id = ?", id);
  await del("online", "DELETE FROM online WHERE user_id = ?", id);
  await del("discordLink", "DELETE FROM discord_links WHERE user_id = ?", id);
  await del("discordSignIns", "DELETE FROM discord_states WHERE user_id = ?", id);
  await del("passwordResets", "DELETE FROM password_resets WHERE user_id = ?", id);
  await del("hardware", "DELETE FROM fps_hw WHERE user_id = ?", id);
  await del("pageReports", "DELETE FROM fps_page WHERE user_id = ?", id);
  await del("fpsReports", "DELETE FROM fps_log WHERE user_id = ?", id);

  // Its moderation flags (age gaps, bio ages).
  await clearFlags(env, { userId: id });

  // Its pictures.
  let pictures = 0;
  const listed = await env.FILES.list({ prefix: `headshots/${id}-` });
  for (const object of listed.objects ?? []) { await env.FILES.delete(object.key); pictures++; }
  counts.pictures = pictures;

  // Last, the account itself.
  await del("account", "DELETE FROM accounts WHERE id = ?", id);
  return counts;
}

/**
 * One page of the in-game chat log: the rows after id `after` (sealed: each is opened), and those written by user `id` are
 * removed. Returns { removed, next } (next: the id to go on after, or null when the log is read to its end).
 */
export async function deleteChatPage(env, id, after = 0, page = 1500) {
  const rows = await all(env, "SELECT id, data FROM chat_log WHERE id > ? ORDER BY id LIMIT ?", Number(after) || 0, page);
  const mine = [];
  for (const row of rows) {
    try {
      const entry = await open(env, "chatlog", row.data);
      if (Number(entry?.uid) === Number(id)) mine.push(row.id);
    } catch {}
  }
  for (let i = 0; i < mine.length; i += 50) {
    const ids = mine.slice(i, i + 50);
    await run(env, `DELETE FROM chat_log WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
  }
  return { removed: mine.length, next: rows.length === page ? rows[rows.length - 1].id : null };
}

