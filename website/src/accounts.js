// Accounts and sessions (D1, encrypted: db.js, crypto.js), as
// server/gameserver/portal.mjs keeps them in data/accounts.json and
// data/sessions.json: the same rules, the same scrypt password hashes (so
// accounts move over from the host's PC as they are), the same "rps" cookie.
// An account row holds only its id, a keyed hash of the lowercased username
// (for sign-in) and the encrypted record; a login row holds a keyed hash of
// the session cookie, never the cookie itself.
import { scryptSync, timingSafeEqual } from "node:crypto";
import { all, casState, first, getState, run, setState } from "./db.js";
import { lookupKey, open, seal } from "./crypto.js";
import { cookieOf, randomToken } from "./http.js";

const SESSION_DAYS = 30;
const hashOf = (password, salt) => scryptSync(password, salt, 32).toString("hex");
const place = (id) => `accounts:${Number(id)}`;
export const displayNameOf = (u) => (u && (u.display_name || u.name)) || null;
// The admin panel belongs to one account, by its username (the login name,
// unique whatever the letter case; a display name doesn't count), and it
// needs the admin role as well (given from the host's PC: host.js).
export const ADMIN_USERNAME = "reggie";
export const isAdmin = (u) => Boolean(u && u.role === "admin" && String(u.name ?? "").toLowerCase() === ADMIN_USERNAME);
// A second kind of admin (role "coadmin", given from the host's PC: host.js): the whole panel except what is about games (places, game
// pages, 18+ marks on games), and no power over the owner's or another admin's account. The owner is `isAdmin`; `isStaff` is either.
export const isCoAdmin = (u) => Boolean(u && u.role === "coadmin");
export const isStaff = (u) => isAdmin(u) || isCoAdmin(u);
/** Who sees and joins a game in playtesting (admin.js playtestPlaces): the admins and the playtesters. */
export const canPlaytest = (u) => Boolean(u && (isStaff(u) || u.playtester));
/** The experimental client (Settings): Play opens the new client (client/experimental/). The default for every account; off only for who turned it off. */
export const liteOn = (u) => Boolean(u) && (u.lite ?? true);
/** What the site shows of an account: also to other people (badges, the verified mark). */
export const publicUser = (u) => u && { id: u.id, name: u.name, displayName: displayNameOf(u), created: u.created,
  verified: Boolean(u.verified), badges: u.badges ?? [], ...(isStaff(u) ? { admin: true } : {}), ...(u.mustChange ? { mustChange: true } : {}) };
/** A ban that still holds: { reason, until | null, at, by }, or null (expired bans don't). */
export const banOf = (u) => (u?.banned && (!u.banned.until || u.banned.until > Date.now()) ? u.banned : null);
export function banMessage(ban) {
  const until = ban.until ? ` until ${new Date(ban.until).toISOString().slice(0, 10)}` : "";
  return `This account is banned${until}${ban.reason ? `: ${ban.reason}` : "."}`;
}

/** An accounts row, decrypted: { id, name, display_name, salt, hash, created, thumbs }. */
async function userOf(env, row) {
  if (!row) return null;
  const r = await open(env, place(row.id), row.data);
  return { id: row.id, name: r.name, display_name: r.displayName ?? null, salt: r.salt, hash: r.hash, created: r.created, thumbs: r.thumbs ?? null,
    // Admin panel (5.11-5.16): all inside the encrypted record.
    role: r.role ?? null, verified: Boolean(r.verified), badges: r.badges ?? [], banned: r.banned ?? null, mustChange: Boolean(r.mustChange),
    // Early tester: gets past the coming soon screen and can play (comingsoon.js).
    tester: Boolean(r.tester),
    // Playtester: sees and joins games in playtesting (admin.js playtestPlaces) before they are released.
    playtester: Boolean(r.playtester),
    // Experimental client: true / false once chosen (liteOn).
    lite: r.lite ?? null,
    // The profile (profiles.js): what the account wrote about itself.
    bio: r.bio ?? "", age: r.age ?? null, gender: r.gender ?? null, friendsPublic: r.friendsPublic !== false,
    // Free use (profiles.js, GOATED(ECH)): verified adults only, checked when it is set and again at every join.
    freeUse: r.freeUse === true,
    // Top / Switch / Bottom (profiles.js, 18+ profiles only): on the name tag in the game.
    preference: r.preference ?? null,
    // The age check for 18+ games (age.js): its result only, never a birth date.
    adult: r.adult ?? null, ageCheck: r.ageCheck ?? null,
    // The Discord account linked to it (discord.js): { id (text), username, at }.
    discord: r.discord ?? null,
    // An admin switched Discord off for this account: it plays without linking one (discord.js linkNeeded).
    discordExempt: r.discordExempt === true,
    // When the username was last changed (changeUsername: once a day).
    nameChanged: r.nameChanged ?? null };
}
const recordOf = (u) => ({ name: u.name, displayName: u.display_name ?? null, salt: u.salt, hash: u.hash, created: u.created, thumbs: u.thumbs ?? null,
  ...(u.role ? { role: u.role } : {}), ...(u.verified ? { verified: true } : {}), ...(u.badges?.length ? { badges: u.badges } : {}),
  ...(u.banned ? { banned: u.banned } : {}), ...(u.mustChange ? { mustChange: true } : {}), ...(u.tester ? { tester: true } : {}), ...(u.playtester ? { playtester: true } : {}), ...(typeof u.lite === "boolean" ? { lite: u.lite } : {}),
  ...(u.bio ? { bio: u.bio } : {}), ...(u.age ? { age: u.age } : {}), ...(u.gender ? { gender: u.gender } : {}), ...(u.friendsPublic === false ? { friendsPublic: false } : {}), ...(u.freeUse ? { freeUse: true } : {}), ...(u.preference ? { preference: u.preference } : {}),
  ...(u.adult ? { adult: u.adult } : {}), ...(u.ageCheck ? { ageCheck: u.ageCheck } : {}), ...(u.discord ? { discord: u.discord } : {}),
  ...(u.discordExempt ? { discordExempt: true } : {}), ...(u.nameChanged ? { nameChanged: u.nameChanged } : {}) });
export const nameKey = (env, name) => lookupKey(env, "username", String(name).trim().toLowerCase());
export const sessionKey = (env, token) => lookupKey(env, "session", token);

/** The signed-in account of a request, or null (cached on the context). */
export async function accountFor(c) {
  if (c.account !== undefined) return c.account;
  const token = cookieOf(c.request, "rps");
  c.account = null;
  if (token) {
    const row = await first(c.env, "SELECT a.id, a.data FROM logins l JOIN accounts a ON a.id = l.user_id WHERE l.token_key = ? AND l.expires > ?", await sessionKey(c.env, token), Date.now());
    c.account = await userOf(c.env, row);
    // A banned account is signed out everywhere (c.banned: why, for the join).
    c.banned = banOf(c.account);
    if (c.banned) c.account = null;
  }
  return c.account;
}

export async function userById(env, id) {
  const row = await first(env, "SELECT id, data FROM accounts WHERE id = ?", Number(id));
  if (row) return userOf(env, row);
  // An id from before the renumbering (an old profile link, an age check under way).
  const moved = (await getState(env, "renumbered", null)).value?.map?.[Number(id)];
  return moved ? userOf(env, await first(env, "SELECT id, data FROM accounts WHERE id = ?", Number(moved))) : null;
}
export const idOfName = async (env, name) => (await first(env, "SELECT id FROM accounts WHERE name_key = ?", await nameKey(env, name)))?.id ?? null;
export const accountIds = async (env) => new Set((await all(env, "SELECT id FROM accounts")).map((r) => r.id));

/** Changes fields of an account's record (display_name, thumbs). */
export async function updateUser(env, id, changes) {
  const user = await userById(env, id);
  if (!user) return null;
  const next = { ...user, ...changes };
  await run(env, "UPDATE accounts SET data = ? WHERE id = ?", await seal(env, place(id), recordOf(next)), Number(id));
  return next;
}

/** Many accounts by id: Map(id -> user), decrypted. */
export async function usersByIds(env, ids) {
  const wanted = [...new Set(ids.map(Number).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < wanted.length; i += 90) {
    const part = wanted.slice(i, i + 90);
    for (const row of await all(env, `SELECT id, data FROM accounts WHERE id IN (${part.map(() => "?").join(",")})`, ...part)) out.set(row.id, await userOf(env, row));
  }
  return out;
}

/** Names of many ids: accounts, then players in a game on the host's PC (guests). */
export async function namesOfMany(env, ids) {
  const wanted = [...new Set(ids.map(Number).filter(Boolean))];
  const out = new Map();
  for (const [id, u] of await usersByIds(env, wanted)) out.set(id, { name: u.name, displayName: displayNameOf(u), verified: u.verified, badges: u.badges });
  const rest = wanted.filter((id) => !out.has(id));
  for (let i = 0; i < rest.length; i += 90) {
    const part = rest.slice(i, i + 90);
    for (const p of await all(env, `SELECT user_id, data FROM online WHERE user_id IN (${part.map(() => "?").join(",")})`, ...part)) {
      const r = p.data ? await open(env, `online:${p.user_id}`, p.data) : null;
      if (r?.name) out.set(p.user_id, { name: r.name, displayName: r.displayName || r.name });
    }
  }
  return out;
}

function checkDisplayName(value) {
  const name = String(value ?? "").trim();
  if (name.length < 3 || name.length > 20) return { error: "Display names are 3-20 characters." };
  if (!/^[A-Za-z0-9_]+( [A-Za-z0-9_]+)*$/.test(name)) return { error: "Use letters, numbers, _ and single spaces." };
  return { name };
}

/** A new session for the account (signing in with Discord, discord.js): its Set-Cookie. */
export const startSession = (env, user) => newSession(env, user);
async function newSession(env, user) {
  const token = randomToken();
  await run(env, "INSERT INTO logins (token_key, user_id, expires) VALUES (?, ?, ?)", await sessionKey(env, token), user.id, Date.now() + SESSION_DAYS * 864e5);
  return `rps=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
}

/** Stores an account (also for accounts moved over from the host's PC); false if the id or name is taken. */
export async function insertUser(env, user) {
  const result = await run(env, "INSERT OR IGNORE INTO accounts (id, name_key, data) VALUES (?, ?, ?)",
    Number(user.id), await nameKey(env, user.name), await seal(env, place(user.id), recordOf(user)));
  return result.meta.changes === 1;
}

export async function register(env, body) {
  const name = String(body.username ?? "").trim();
  const password = String(body.password ?? "");
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return { status: 400, error: "Usernames are 3-20 letters, numbers or _." };
  if (password.length < 6) return { status: 400, error: "Passwords need at least 6 characters." };
  if (await idOfName(env, name)) return { status: 409, error: "That username is taken." };
  const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const user = { name, display_name: null, salt, hash: hashOf(password, salt), created: new Date().toISOString(), thumbs: null };
  // Ids 1, 2, 3, ...: the next after the highest. Retry if two sign up at once.
  for (let attempt = 0; attempt < 5; attempt++) {
    user.id = Math.max(1, ((await first(env, "SELECT MAX(id) AS id FROM accounts"))?.id ?? 0) + 1);
    if (await insertUser(env, user)) return { user, cookie: await newSession(env, user) };
    if (await idOfName(env, name)) return { status: 409, error: "That username is taken." };
  }
  return { status: 503, error: "Try again." };
}

export async function login(env, body) {
  const id = await idOfName(env, String(body.username ?? ""));
  const user = id ? await userById(env, id) : null;
  // An unknown name costs the same time as a wrong password (nobody can tell which names exist).
  if (!user) hashOf(String(body.password ?? ""), "0".repeat(32));
  const ok = user && timingSafeEqual(Buffer.from(hashOf(String(body.password ?? ""), user.salt), "hex"), Buffer.from(user.hash, "hex"));
  if (!ok) return { status: 401, error: "Wrong username or password." };
  const ban = banOf(user);
  if (ban) return { status: 403, error: banMessage(ban) };
  return { user, cookie: await newSession(env, user) };
}

/** Every session of the account ends (ban, password reset). */
export const endSessions = (env, id) => run(env, "DELETE FROM logins WHERE user_id = ?", Number(id));
const newSalt = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Settings: a new password, given the current one. The other sessions end. */
export async function changePassword(c, user, body) {
  const current = String(body.current ?? ""), next = String(body.password ?? "");
  if (!timingSafeEqual(Buffer.from(hashOf(current, user.salt), "hex"), Buffer.from(user.hash, "hex"))) return { status: 401, error: "The current password is wrong." };
  if (next.length < 6) return { status: 400, error: "Passwords need at least 6 characters." };
  if (next === current) return { status: 400, error: "Pick a different password." };
  const salt = newSalt();
  const updated = await updateUser(c.env, user.id, { salt, hash: hashOf(next, salt), mustChange: false });
  await endSessions(c.env, user.id);
  return { user: updated, cookie: await newSession(c.env, updated) };
}

/** A forgotten password replaced (a code the Discord bot sent, discord.js): every session ends and a new one starts here. */
export async function setForgottenPassword(env, user, next) {
  if (String(next).length < 6) return { status: 400, error: "Passwords need at least 6 characters." };
  const salt = newSalt();
  const updated = await updateUser(env, user.id, { salt, hash: hashOf(String(next), salt), mustChange: false });
  await endSessions(env, user.id);
  return { user: updated, cookie: await newSession(env, updated) };
}

/** Admin: a one-time password (returned once) that has to be changed at the next sign-in. */
export async function resetPassword(env, id) {
  const password = randomToken(9);
  const salt = newSalt();
  const user = await updateUser(env, id, { salt, hash: hashOf(password, salt), mustChange: true });
  if (!user) return null;
  await endSessions(env, id);
  return { user, password };
}

/** All accounts, decrypted (admin panel). */
export async function allUsers(env) {
  const out = [];
  for (const row of await all(env, "SELECT id, data FROM accounts ORDER BY id")) out.push(await userOf(env, row));
  return out;
}

/**
 * Gives the accounts the ids 1, 2, 3, ... (they were 100001 and up): the
 * usernames in `first` in that order, then the others by when they were
 * made. Everything an id is part of moves with it: the encrypted record (its
 * id is in the encryption context), the outfit and online rows (the same),
 * sign-ins, friends and requests, and the pictures in R2. Old ids still find
 * their account (state "renumbered": old profile links, age checks under
 * way, the host PC's game saves: server/tools/host-online.mjs).
 *   { dryRun = true, first = [] } -> { moved: [{ old, id, name }], total, applied }
 */
export async function renumberAccounts(env, { dryRun = true, first: firstNames = [] } = {}) {
  const users = await allUsers(env);
  const wanted = firstNames.map((n) => String(n).trim().toLowerCase());
  const rank = (u) => { const i = wanted.indexOf(String(u.name).toLowerCase()); return i < 0 ? wanted.length : i; };
  users.sort((a, b) => rank(a) - rank(b) || String(a.created ?? "").localeCompare(String(b.created ?? "")) || a.id - b.id);
  const moved = users.map((u, i) => ({ old: u.id, id: i + 1, name: u.name })).filter((m) => m.old !== m.id);
  const result = { moved, total: users.length, applied: false };
  if (dryRun || !moved.length) return result;
  const to = new Map(moved.map((m) => [m.old, m.id]));
  const remap = (id) => to.get(Number(id)) ?? Number(id);
  const byId = new Map(users.map((u) => [u.id, u]));
  // One transaction: first every moving row to a temporary id (-old), so a
  // new id never meets one that hasn't moved yet, then to its new id with
  // its data encrypted again for that id.
  const statements = [];
  const outfits = new Map((await all(env, "SELECT user_id, data FROM outfits")).map((r) => [r.user_id, r.data]));
  const online = new Map((await all(env, "SELECT user_id, data FROM online")).map((r) => [r.user_id, r.data]));
  for (const { old } of moved) {
    statements.push(env.DB.prepare("UPDATE accounts SET id = ? WHERE id = ?").bind(-old, old));
    statements.push(env.DB.prepare("UPDATE outfits SET user_id = ? WHERE user_id = ?").bind(-old, old));
    statements.push(env.DB.prepare("UPDATE online SET user_id = ? WHERE user_id = ?").bind(-old, old));
    statements.push(env.DB.prepare("UPDATE logins SET user_id = ? WHERE user_id = ?").bind(-old, old));
  }
  for (const { old, id } of moved) {
    statements.push(env.DB.prepare("UPDATE accounts SET id = ?, data = ? WHERE id = ?").bind(id, await seal(env, place(id), recordOf(byId.get(old))), -old));
    if (outfits.has(old)) statements.push(env.DB.prepare("UPDATE outfits SET user_id = ?, data = ? WHERE user_id = ?").bind(id, await seal(env, `outfits:${id}`, await open(env, `outfits:${old}`, outfits.get(old))), -old));
    if (online.has(old)) statements.push(env.DB.prepare("UPDATE online SET user_id = ?, data = ? WHERE user_id = ?").bind(id, online.get(old) ? await seal(env, `online:${id}`, await open(env, `online:${old}`, online.get(old))) : null, -old));
    statements.push(env.DB.prepare("UPDATE logins SET user_id = ? WHERE user_id = ?").bind(id, -old));
  }
  await env.DB.batch(statements);
  // Friends and requests.
  for (let attempt = 0; attempt < 5; attempt++) {
    const { value, version } = await getState(env, "friends", { friends: {}, requests: [] });
    const friends = Object.fromEntries(Object.entries(value.friends ?? {}).map(([id, list]) => [remap(id), (list ?? []).map(remap)]));
    const requests = (value.requests ?? []).map((r) => ({ ...r, from: remap(r.from), to: remap(r.to) }));
    if (version < 0 || await casState(env, "friends", { ...value, friends, requests }, version)) break;
  }
  // Old id -> new id, with earlier renumberings followed through.
  const before = (await getState(env, "renumbered", { map: {} })).value;
  const map = Object.fromEntries(Object.entries(before.map ?? {}).map(([o, n]) => [o, remap(n)]));
  for (const { old, id } of moved) map[old] = id;
  await setState(env, "renumbered", { map, at: Date.now() });
  // Pictures (headshots/<id>-<kind>.png).
  for (const { old, id } of moved) {
    const listed = await env.FILES.list({ prefix: `headshots/${old}-` });
    for (const object of listed.objects ?? []) {
      const body = await env.FILES.get(object.key);
      if (!body) continue;
      await env.FILES.put(`headshots/${id}-${object.key.slice(`headshots/${old}-`.length)}`, await body.arrayBuffer(), { httpMetadata: { contentType: "image/png" } });
      await env.FILES.delete(object.key);
    }
  }
  result.applied = true;
  return result;
}

export async function logout(c) {
  const token = cookieOf(c.request, "rps");
  if (token) await run(c.env, "DELETE FROM logins WHERE token_key = ?", await sessionKey(c.env, token));
  return "rps=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
}

/** How often a username may change: once in this many hours. */
export const RENAME_HOURS = 24;
/** When the account may change its username again (ms), or 0: now. */
export const nextRenameAt = (u) => { const at = Date.parse(u?.nameChanged ?? ""); return Number.isFinite(at) && at + RENAME_HOURS * 3600e3 > Date.now() ? at + RENAME_HOURS * 3600e3 : 0; };
/**
 * A new username (Settings), once a day. Everything else knows the account by its id (friends, outfits, chats, saves, Discord), so
 * nothing else moves; the old name is free for others at once. The admin's account keeps its name (admin needs @reggie, isAdmin),
 * and nobody else can take that name. A game shows the new name from the next join.
 */
export async function changeUsername(env, user, value) {
  const name = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return { status: 400, error: "Usernames are 3-20 letters, numbers or _." };
  if (name === user.name) return { status: 400, error: "That is already your username." };
  if (String(user.name).toLowerCase() === ADMIN_USERNAME) return { status: 403, error: "The owner's account keeps its username." };
  if (name.toLowerCase() === ADMIN_USERNAME) return { status: 409, error: "That username is taken." };
  const wait = nextRenameAt(user);
  if (wait) return { status: 429, error: `You can change your username once a day: again in ${Math.max(1, Math.ceil((wait - Date.now()) / 3600e3))} hour(s).`, nextAt: wait };
  const key = await nameKey(env, name);
  const holder = (await first(env, "SELECT id FROM accounts WHERE name_key = ?", key))?.id;
  if (holder && holder !== user.id) return { status: 409, error: "That username is taken." };
  const next = { ...user, name, nameChanged: new Date().toISOString(), display_name: user.display_name === name ? null : user.display_name };
  try {
    await run(env, "UPDATE accounts SET name_key = ?, data = ? WHERE id = ?", key, await seal(env, place(user.id), recordOf(next)), Number(user.id));
  } catch (error) {
    // Two people took the same name at the same moment: the name_key is unique.
    if (/UNIQUE/i.test(String(error?.message))) return { status: 409, error: "That username is taken." };
    throw error;
  }
  return { user: next, old: user.name };
}

export async function setDisplayName(env, user, value) {
  const checked = checkDisplayName(value);
  if (checked.error) return { status: 400, error: checked.error };
  return { user: await updateUser(env, user.id, { display_name: checked.name === user.name ? null : checked.name }) };
}
