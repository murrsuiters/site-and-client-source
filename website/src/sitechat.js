// Chat on the site (the Chat page): direct messages between friends and group chats of up to
// GROUP_MAX people, like Roblox's chat with Discord's layout. The admin panel reads every
// conversation (GET /api/admin/sitechat, admin.js).
//
//   GET  /api/chat                       the signed-in account's chats, newest first, with unread counts
//   GET  /api/chat/unread                { unread } (the badge on the Chat tab)
//   POST /api/chat/dm { userId }         the direct chat with a friend (made the first time)
//   POST /api/chat/group { name, userIds } a group with friends (GROUP_MAX people with the maker)
//   GET  /api/chat/<id>?after=<msg id>|before=<msg id>   messages (oldest first) and the chat
//   POST /api/chat/<id>/send { text }
//   POST /api/chat/<id>/read { id }      read up to that message
//   POST /api/chat/<id>/add { userId }   a group's owner adds one of their friends
//   POST /api/chat/<id>/remove { userId } a group's owner removes someone
//   POST /api/chat/<id>/rename { name }  a group's owner renames it
//   POST /api/chat/<id>/leave            leave a group (its owner's place goes to the next member)
//
// Messages and a chat's name and members are sealed (crypto.js) like the rest of the site's data;
// which accounts are in which chat (site_chat_members) and when are plain, as the online table is.
import { open, seal } from "./crypto.js";
import { all, first, getState, run } from "./db.js";
import { bodyJson, json } from "./http.js";
import { check } from "./ratelimit.js";
import * as accounts from "./accounts.js";

export const GROUP_MAX = 10;
const TEXT_MAX = 1000;
const NAME_MAX = 40;
const PAGE = 60;
const KEEP_DAYS = 180;

const chatPlace = (id) => `sitechat:${id}`;
const messagePlace = (chatId) => `sitechat-msg:${chatId}`;
const whole = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0);
const cleanText = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim().slice(0, max);

/** The friend store (friends.js keeps it in state "friends"): id -> friend ids. */
async function friendLists(env) {
  return (await getState(env, "friends", { friends: {}, requests: [] })).value.friends ?? {};
}
const areFriends = (lists, a, b) => (lists[String(Number(a))] ?? []).includes(Number(b));

async function chatRow(env, id) {
  const row = await first(env, "SELECT id, kind, updated, data FROM site_chats WHERE id = ?", id);
  if (!row) return null;
  return { id: row.id, kind: row.kind, updated: row.updated, ...(await open(env, chatPlace(row.id), row.data)) };
}
async function saveChat(env, chat) {
  const { id, kind, updated, ...rest } = chat;
  await run(env, "UPDATE site_chats SET updated = ?, data = ? WHERE id = ?", updated, await seal(env, chatPlace(id), { name: rest.name ?? "", owner: rest.owner ?? 0, members: rest.members }), id);
}
async function addMessage(env, chatId, userId, body) {
  const at = Date.now();
  const r = await run(env, "INSERT INTO site_chat_messages (chat_id, user_id, at, data) VALUES (?, ?, ?, ?)", chatId, userId, at, await seal(env, messagePlace(chatId), body));
  await run(env, "UPDATE site_chats SET updated = ? WHERE id = ?", at, chatId);
  if (Math.random() < 0.02) await run(env, "DELETE FROM site_chat_messages WHERE at < ?", at - KEEP_DAYS * 86_400_000);
  return { id: r.meta?.last_row_id ?? 0, userId, at, ...body };
}
async function readMessages(env, chatId, rows) {
  const out = [];
  for (const row of rows) {
    try { out.push({ id: row.id, userId: row.user_id, at: row.at, ...(await open(env, messagePlace(chatId), row.data)) }); } catch { /* unreadable rows are skipped */ }
  }
  return out;
}
/** Messages of a chat: newer than `after`, the page before `before`, or the newest page. */
export async function messagesOf(env, chatId, { after = 0, before = 0, limit = PAGE } = {}) {
  limit = Math.min(Math.max(whole(limit) || PAGE, 1), 200);
  let rows;
  if (after > 0) rows = await all(env, "SELECT id, user_id, at, data FROM site_chat_messages WHERE chat_id = ? AND id > ? ORDER BY id ASC LIMIT ?", chatId, after, limit);
  else if (before > 0) rows = (await all(env, "SELECT id, user_id, at, data FROM site_chat_messages WHERE chat_id = ? AND id < ? ORDER BY id DESC LIMIT ?", chatId, before, limit)).reverse();
  else rows = (await all(env, "SELECT id, user_id, at, data FROM site_chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?", chatId, limit)).reverse();
  return readMessages(env, chatId, rows);
}

/** People as the page shows them (names; a missing account shows as deleted). */
async function people(env, ids) {
  const names = await accounts.namesOfMany(env, ids);
  return ids.map((id) => ({ id, name: names.get(id)?.name ?? "deleted", displayName: names.get(id)?.displayName ?? names.get(id)?.name ?? "Deleted account", verified: Boolean(names.get(id)?.verified) }));
}
async function view(env, chat, me, extra = {}) {
  return { id: chat.id, kind: chat.kind, name: chat.name ?? "", owner: chat.owner ?? 0, updated: chat.updated, members: await people(env, chat.members), mine: chat.owner === me, ...extra };
}

/** The signed-in account's chats with their last message and unread count. */
async function listFor(env, me) {
  const rows = await all(env, `SELECT c.id, c.kind, c.updated, c.data, m.last_read,
      (SELECT MAX(id) FROM site_chat_messages WHERE chat_id = c.id) AS last_id,
      (SELECT COUNT(*) FROM site_chat_messages WHERE chat_id = c.id AND id > m.last_read AND user_id != ?) AS unread
    FROM site_chat_members m JOIN site_chats c ON c.id = m.chat_id WHERE m.user_id = ? ORDER BY c.updated DESC LIMIT 200`, me, me);
  const chats = [];
  const everyone = new Set();
  for (const row of rows) {
    const chat = { id: row.id, kind: row.kind, updated: row.updated, ...(await open(env, chatPlace(row.id), row.data)) };
    chat.members.forEach((id) => everyone.add(id));
    let last = null;
    if (row.last_id) last = (await messagesOf(env, row.id, { before: row.last_id + 1, limit: 1 }))[0] ?? null;
    chats.push({ chat, last, unread: row.unread ?? 0 });
  }
  const names = await people(env, [...everyone]);
  const byId = new Map(names.map((p) => [p.id, p]));
  return chats.map(({ chat, last, unread }) => ({
    id: chat.id, kind: chat.kind, name: chat.name ?? "", owner: chat.owner ?? 0, mine: chat.owner === me, updated: chat.updated, unread,
    members: chat.members.map((id) => byId.get(id)),
    last: last && { id: last.id, userId: last.userId, at: last.at, text: last.text ?? null, sys: last.sys ?? null }
  }));
}

async function setMembers(env, chat, members) {
  const before = new Set(chat.members);
  const after = new Set(members);
  for (const id of before) if (!after.has(id)) await run(env, "DELETE FROM site_chat_members WHERE chat_id = ? AND user_id = ?", chat.id, id);
  const top = (await first(env, "SELECT MAX(id) AS id FROM site_chat_messages WHERE chat_id = ?", chat.id))?.id ?? 0;
  for (const id of after) if (!before.has(id)) await run(env, "INSERT OR IGNORE INTO site_chat_members (chat_id, user_id, last_read) VALUES (?, ?, ?)", chat.id, id, top);
  chat.members = members;
}

/** Who can use chat: a signed-in, unbanned account. */
async function chatter(c) {
  const me = await accounts.accountFor(c);
  if (!me) return { error: json(401, { error: "Sign in first." }) };
  if (accounts.banOf(me)) return { error: json(403, { error: "Banned accounts can't chat." }) };
  return { me };
}

export async function handle(c) {
  const { env, path, method } = c;
  if (path !== "/api/chat" && !path.startsWith("/api/chat/")) return null;
  const { me: account, error } = await chatter(c);
  if (error) return error;
  const me = account.id;
  if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });

  if (path === "/api/chat" && method === "GET") return json(200, { chats: await listFor(env, me), groupMax: GROUP_MAX });
  if (path === "/api/chat/unread" && method === "GET") {
    const row = await first(env, `SELECT COUNT(*) AS n FROM site_chat_members m JOIN site_chat_messages x ON x.chat_id = m.chat_id
      WHERE m.user_id = ? AND x.id > m.last_read AND x.user_id != ?`, me, me);
    return json(200, { unread: row?.n ?? 0 });
  }

  if (path === "/api/chat/dm" && method === "POST") {
    const slowed = await check(c, "that", [["soft", `chat-new:${me}`, 30, 60]], { me: account });
    if (slowed) return slowed;
    const other = whole((await bodyJson(c.request)).userId);
    if (!other || other === me) return json(400, { error: "Pick a friend to chat with." });
    if (!areFriends(await friendLists(env), me, other)) return json(403, { error: "You can only chat with friends." });
    const key = [me, other].sort((a, b) => a - b).join(":");
    let row = await first(env, "SELECT id FROM site_chats WHERE dm_key = ?", key);
    if (!row) {
      const now = Date.now();
      const r = await run(env, "INSERT OR IGNORE INTO site_chats (kind, dm_key, updated, data) VALUES ('dm', ?, ?, '')", key, now);
      row = await first(env, "SELECT id FROM site_chats WHERE dm_key = ?", key);
      if (r.meta?.changes) {
        await run(env, "UPDATE site_chats SET data = ? WHERE id = ?", await seal(env, chatPlace(row.id), { name: "", owner: 0, members: [me, other] }), row.id);
        for (const id of [me, other]) await run(env, "INSERT OR IGNORE INTO site_chat_members (chat_id, user_id, last_read) VALUES (?, ?, 0)", row.id, id);
      }
    }
    // Someone who left a direct chat (deleted it from their list) gets it back.
    await run(env, "INSERT OR IGNORE INTO site_chat_members (chat_id, user_id, last_read) VALUES (?, ?, 0)", row.id, me);
    return json(200, { chat: await view(env, await chatRow(env, row.id), me) });
  }

  if (path === "/api/chat/group" && method === "POST") {
    const slowed = await check(c, "that", [["soft", `chat-new:${me}`, 30, 60]], { me: account });
    if (slowed) return slowed;
    const body = await bodyJson(c.request);
    const ids = [...new Set((Array.isArray(body.userIds) ? body.userIds : []).map(whole).filter((id) => id && id !== me))];
    if (!ids.length) return json(400, { error: "Pick at least one friend." });
    if (ids.length + 1 > GROUP_MAX) return json(400, { error: `A group has at most ${GROUP_MAX} people, you included.` });
    const lists = await friendLists(env);
    if (ids.some((id) => !areFriends(lists, me, id))) return json(403, { error: "Groups are made with your friends." });
    const members = [me, ...ids];
    const named = await people(env, members);
    const name = cleanText(body.name, NAME_MAX) || named.slice(0, 3).map((p) => p.displayName).join(", ");
    const now = Date.now();
    const r = await run(env, "INSERT INTO site_chats (kind, dm_key, updated, data) VALUES ('group', NULL, ?, '')", now);
    const id = r.meta?.last_row_id;
    await run(env, "UPDATE site_chats SET data = ? WHERE id = ?", await seal(env, chatPlace(id), { name, owner: me, members }), id);
    for (const uid of members) await run(env, "INSERT OR IGNORE INTO site_chat_members (chat_id, user_id, last_read) VALUES (?, ?, 0)", id, uid);
    await addMessage(env, id, me, { sys: "created" });
    return json(200, { chat: await view(env, await chatRow(env, id), me) });
  }

  const m = /^\/api\/chat\/(\d+)(?:\/(send|read|add|remove|rename|leave))?$/.exec(path);
  if (!m) return json(404, { error: "No such chat." });
  const chat = await chatRow(env, Number(m[1]));
  const member = chat && (await first(env, "SELECT last_read FROM site_chat_members WHERE chat_id = ? AND user_id = ?", chat.id, me));
  if (!chat || !member) return json(404, { error: "No such chat." });
  const action = m[2];

  if (!action && method === "GET") {
    const q = c.url.searchParams;
    const messages = await messagesOf(env, chat.id, { after: whole(q.get("after")), before: whole(q.get("before")) });
    return json(200, { chat: await view(env, chat, me), messages, lastRead: member.last_read });
  }
  if (method !== "POST") return json(405, { error: "Use POST." });
  const body = await bodyJson(c.request);

  if (action === "send") {
    const slowed = await check(c, "messages", [["soft", `chat-send:${me}`, 40, 60]], { me: account });
    if (slowed) return slowed;
    const text = cleanText(body.text, TEXT_MAX);
    if (!text) return json(400, { error: "Type a message first." });
    if (chat.kind === "dm") {
      const other = chat.members.find((id) => id !== me);
      if (!areFriends(await friendLists(env), me, other)) return json(403, { error: "You can only chat with friends." });
      // The other person gets the chat back in their list if they had removed it.
      await run(env, "INSERT OR IGNORE INTO site_chat_members (chat_id, user_id, last_read) VALUES (?, ?, 0)", chat.id, other);
    }
    const message = await addMessage(env, chat.id, me, { text });
    await run(env, "UPDATE site_chat_members SET last_read = ? WHERE chat_id = ? AND user_id = ?", message.id, chat.id, me);
    return json(200, { message });
  }
  if (action === "read") {
    const upTo = whole(body.id);
    if (upTo > member.last_read) await run(env, "UPDATE site_chat_members SET last_read = ? WHERE chat_id = ? AND user_id = ?", upTo, chat.id, me);
    return json(200, { ok: true });
  }
  if (action === "leave") {
    if (chat.kind === "dm") {
      // A direct chat is only taken off this account's list; it comes back with the next message.
      await run(env, "DELETE FROM site_chat_members WHERE chat_id = ? AND user_id = ?", chat.id, me);
      return json(200, { ok: true });
    }
    const rest = chat.members.filter((id) => id !== me);
    await setMembers(env, chat, rest);
    if (chat.owner === me) chat.owner = rest[0] ?? 0;
    chat.updated = Date.now();
    await saveChat(env, chat);
    if (rest.length) await addMessage(env, chat.id, me, { sys: "left" });
    return json(200, { ok: true });
  }
  if (chat.kind !== "group") return json(400, { error: "That is for group chats." });
  if (chat.owner !== me) return json(403, { error: "Only the group's owner can do that." });
  if (action === "rename") {
    const name = cleanText(body.name, NAME_MAX);
    if (!name) return json(400, { error: "Give the group a name." });
    chat.name = name;
    chat.updated = Date.now();
    await saveChat(env, chat);
    await addMessage(env, chat.id, me, { sys: "renamed", name });
    return json(200, { chat: await view(env, chat, me) });
  }
  const target = whole(body.userId);
  if (action === "add") {
    if (chat.members.includes(target)) return json(200, { chat: await view(env, chat, me) });
    if (chat.members.length >= GROUP_MAX) return json(400, { error: `A group has at most ${GROUP_MAX} people.` });
    if (!areFriends(await friendLists(env), me, target)) return json(403, { error: "You can add your friends only." });
    await setMembers(env, chat, [...chat.members, target]);
    chat.updated = Date.now();
    await saveChat(env, chat);
    await addMessage(env, chat.id, me, { sys: "added", target });
    return json(200, { chat: await view(env, chat, me) });
  }
  if (action === "remove") {
    if (target === me || !chat.members.includes(target)) return json(400, { error: "That person isn't in the group." });
    await setMembers(env, chat, chat.members.filter((id) => id !== target));
    chat.updated = Date.now();
    await saveChat(env, chat);
    await addMessage(env, chat.id, me, { sys: "removed", target });
    return json(200, { chat: await view(env, chat, me) });
  }
  return json(404, { error: "No such chat." });
}

// ---- the admin panel's chat logs (admin.js) -------------------------------------------------
/** Every chat, newest first, with its members' names and message count. */
export async function adminList(env, { q = "" } = {}) {
  const rows = await all(env, `SELECT c.id, c.kind, c.updated, c.data, (SELECT COUNT(*) FROM site_chat_messages WHERE chat_id = c.id) AS count
    FROM site_chats c ORDER BY c.updated DESC LIMIT 500`);
  const chats = [];
  const everyone = new Set();
  for (const row of rows) {
    if (!row.data) continue;
    try {
      const chat = { id: row.id, kind: row.kind, updated: row.updated, count: row.count, ...(await open(env, chatPlace(row.id), row.data)) };
      chat.members.forEach((id) => everyone.add(id));
      chats.push(chat);
    } catch { /* skipped */ }
  }
  const byId = new Map((await people(env, [...everyone])).map((p) => [p.id, p]));
  const needle = String(q ?? "").trim().toLowerCase();
  return chats.map((chat) => ({ id: chat.id, kind: chat.kind, name: chat.name ?? "", owner: chat.owner ?? 0, updated: chat.updated, count: chat.count,
    members: chat.members.map((id) => byId.get(id)) }))
    .filter((chat) => !needle || chat.name.toLowerCase().includes(needle) || chat.members.some((p) => p && (p.name.toLowerCase().includes(needle) || p.displayName.toLowerCase().includes(needle))));
}
/** One chat's messages for the admin, with every sender's names (members who left included). */
export async function adminMessages(env, chatId, { before = 0, after = 0 } = {}) {
  const chat = await chatRow(env, chatId);
  if (!chat) return null;
  const messages = await messagesOf(env, chatId, { before, after, limit: 200 });
  const ids = new Set(chat.members);
  for (const msg of messages) { ids.add(msg.userId); if (msg.target) ids.add(msg.target); }
  return { chat: { id: chat.id, kind: chat.kind, name: chat.name ?? "", owner: chat.owner ?? 0, updated: chat.updated, memberIds: chat.members }, people: await people(env, [...ids]), messages };
}

/**
 * Takes a deleted account out of site chat (forget.js): its direct chats go wholly (both sides), and in group chats its messages
 * and its place go (the owner's place passes to the next member; a group left empty goes). Returns { direct, groups }.
 */
export async function forgetUser(env, userId) {
  const id = whole(userId);
  const direct = await all(env, "SELECT id FROM site_chats WHERE kind = 'dm' AND (dm_key LIKE ? OR dm_key LIKE ?)", `${id}:%`, `%:${id}`);
  for (const { id: chatId } of direct) {
    await run(env, "DELETE FROM site_chat_messages WHERE chat_id = ?", chatId);
    await run(env, "DELETE FROM site_chat_members WHERE chat_id = ?", chatId);
    await run(env, "DELETE FROM site_chats WHERE id = ?", chatId);
  }
  const groups = await all(env, "SELECT c.id FROM site_chats c JOIN site_chat_members m ON m.chat_id = c.id WHERE c.kind = 'group' AND m.user_id = ?", id);
  for (const { id: chatId } of groups) {
    const chat = await chatRow(env, chatId);
    if (!chat) continue;
    const rest = (chat.members ?? []).filter((m) => m !== id);
    if (!rest.length) {
      await run(env, "DELETE FROM site_chat_messages WHERE chat_id = ?", chatId);
      await run(env, "DELETE FROM site_chat_members WHERE chat_id = ?", chatId);
      await run(env, "DELETE FROM site_chats WHERE id = ?", chatId);
      continue;
    }
    await setMembers(env, chat, rest);
    if (chat.owner === id) chat.owner = rest[0];
    await saveChat(env, chat);
  }
  await run(env, "DELETE FROM site_chat_messages WHERE user_id = ?", id);
  await run(env, "DELETE FROM site_chat_members WHERE user_id = ?", id);
  return { direct: direct.length, groups: groups.length };
}
