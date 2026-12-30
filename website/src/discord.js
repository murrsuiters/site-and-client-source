// Discord accounts: every account links its Discord account (Discord's own sign-in, OAuth2 scope "identify") before it may play,
// and Discord accounts on the ban list can't play: an account that links one, or has one linked when the list grows, is banned.
//
//   GET  /api/discord/link      (signed in) to Discord's sign-in; it comes back to /api/discord/callback
//   GET  /api/discord/callback  Discord's answer: the account is linked (or refused, or banned) and goes back to Settings
//   GET  /api/discord/signup    (no account yet) the same sign-in for someone signing up: signing up needs a Discord account connected, which is
//                               kept in a one-time cookie (rdsu) for half an hour and linked to the account the sign-up makes
//   GET  /api/discord/signup-status  { needed, linked: { username } | null } for the sign-up form
//   GET  /api/discord/login     (signed out) signing in with Discord: the account the Discord account is linked to is signed in and goes to
//                               the site (or back to #login?discord=not-linked | banned | cancelled | failed)
//   POST /api/discord/reset/request  { username, turnstile } a forgotten password: the bot sends a 6-digit code to the Discord account
//                               linked to that account, in a direct message (good for 15 minutes, 5 tries)
//   POST /api/discord/reset/confirm  { username, code, password } the new password; every session ends and this browser is signed in
//
// Joining the Discord server: with the server's id and a bot (token) set up in the admin panel, signing up also adds the new member to that
// server (scope guilds.join: the one-time sign-up connection keeps Discord's access token, sealed, until the account is made; the bot
// then PUTs the member in and the token is revoked). The bot has to be in the server with the Create Instant Invite permission.
//
// Set up in the admin panel (admin.js, state "discord", encrypted like the other site data): the Discord application's
// Client ID and Client Secret, and whether linking is required to play. The application's OAuth2 redirect must be
// <site>/api/discord/callback. The ban list is state "discord-bans": [{ id, name, note }], ids as text (Discord ids are
// larger than a JavaScript number holds exactly). A link row keeps only a keyed hash of the Discord id (discord_links), so
// the id itself is only in the account's encrypted record.
import { getState, setState, first, run } from "./db.js";
import { lookupKey } from "./crypto.js";
import * as accounts from "./accounts.js";
import { json, cookieOf } from "./http.js";
import { seal, open } from "./crypto.js";
import { check } from "./ratelimit.js";

const DISCORD = "https://discord.com";
const API = "https://discord.com/api/v10";
const STATE_TTL = 600;
const SIGNUP_COOKIE = "rdsu";
const SIGNUP_TTL = 1800;
const RESET_TTL = 15 * 60;
const RESET_TRIES = 5;
// discord_states.user_id: who started a Discord sign-in. 0: someone signing up; -1: someone signing in with Discord.
const STATE_SIGNUP = 0, STATE_LOGIN = -1;

/** The setup: { clientId, clientSecret, required, guildId, botToken, at } (empty when not set up). */
export async function config(env) {
  return (await getState(env, "discord", {})).value ?? {};
}
/** What the signed-out page needs to know (/api/config): whether signing up needs Discord, signing in with Discord works, a forgotten
 * password can be reset by a code the bot sends. */
export async function publicConfig(env) {
  const c = await config(env);
  const on = Boolean(c.clientId && c.clientSecret);
  return { discordSignup: on, discordLogin: on, passwordReset: on && Boolean(c.botToken) };
}
/** Whether sign-ups are added to a Discord server: its id and a bot token are set. */
export const joinConfigured = (setup) => Boolean(setup?.guildId && setup?.botToken);

/** Whether signing up needs a Discord account connected: when Discord is set up in the admin panel. */
export async function signupNeeded(env) {
  const c = await config(env);
  return Boolean(c.clientId && c.clientSecret);
}
/** The Discord account a sign-up has connected (its cookie), or null: { discord: { id, username, at }, tokenKey }. */
export async function takeSignup(env, request) {
  const token = cookieOf(request, SIGNUP_COOKIE);
  if (!token || !/^[0-9a-f]{48}$/.test(token)) return null;
  const tokenKey = await lookupKey(env, "discord-signup", token);
  const row = await first(env, "SELECT expires, data FROM discord_signups WHERE token_key = ?", tokenKey);
  if (!row || row.expires < Date.now()) return null;
  let discord;
  try { discord = await open(env, `discord-signup:${tokenKey}`, row.data); } catch { return null; }
  if (!discord?.id || (await first(env, "SELECT user_id FROM discord_links WHERE discord_key = ?", await lookupKey(env, "discord", discord.id)))) return null;
  return { discord, tokenKey };
}
/** The sign-up made its account: the Discord account is linked to it, it is added to the Discord server (if set up) and the one-time token is used up. */
export async function finishSignup(env, taken, user) {
  const { token, ...discord } = taken.discord;
  const key = await lookupKey(env, "discord", discord.id);
  await run(env, "INSERT OR IGNORE INTO discord_links (discord_key, user_id, at) VALUES (?, ?, ?)", key, user.id, discord.at ?? Date.now());
  await accounts.updateUser(env, user.id, { discord });
  await run(env, "DELETE FROM discord_signups WHERE token_key = ?", taken.tokenKey);
  const setup = await config(env);
  if (token && joinConfigured(setup)) {
    // (a failure never stops the sign-up: it is written to the audit log, without the token)
    const status = await fetch(`${API}/guilds/${setup.guildId}/members/${discord.id}`, {
      method: "PUT",
      headers: { Authorization: `Bot ${setup.botToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ access_token: token })
    }).then((r) => r.status).catch(() => 0);
    if (status !== 201 && status !== 204) {
      const { audit } = await import("./admin.js");
      await audit(env, { name: "site" }, "Discord server join failed", `@${user.name} (Discord ${discord.username}): HTTP ${status || "no answer"}`).catch(() => {});
    }
  }
  if (token) {
    await fetch(`${API}/oauth2/token/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${setup.clientId}:${setup.clientSecret}`)}` },
      body: new URLSearchParams({ token, token_type_hint: "access_token" })
    }).catch(() => {});
  }
}
export const clearSignupCookie = `${SIGNUP_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/** Whether a signed-in account must link Discord before it plays (set up and switched on). Staff are not held to it, nor accounts an admin switched Discord off for (discordExempt). */
export async function linkNeeded(env, user) {
  const c = await config(env);
  return Boolean(c.clientId && c.clientSecret && c.required && user && !user.discord && !user.discordExempt && !accounts.isStaff(user));
}

// ---- the ban list ----------------------------------------------------------------------------------------------------

/** The ban list: [{ id, name, note }]. */
export async function bans(env) {
  return (await getState(env, "discord-bans", [])).value ?? [];
}
const normName = (name) => String(name ?? "").trim().toLowerCase().replace(/\s+/g, "");
/** Whether a Discord account ({ id, username }) is on the list: by id, or by username (for ids that were mangled in a list). */
export function onList(list, who) {
  const id = String(who?.id ?? "");
  const name = normName(who?.username);
  return list.find((b) => (b.id && b.id === id) || (b.name && name && normName(b.name) === name)) ?? null;
}

/**
 * Reads a pasted list: every Discord id (15 to 20 digits) and the username written with it ("UID: ... User: ...", in two
 * columns or one per line, ids run together with the next name, "ALT UID:"). A name pairs with the nearest id before it on its
 * line (else the nearest after it); ids left without a name on their line take the names of the next line, in order.
 * Returns [{ id, name }], ids as text (Discord ids are larger than a JavaScript number holds), without repeats.
 */
export function parseList(text) {
  const out = [];
  const seen = new Set();
  const add = (id, name) => {
    const key = id || `name:${normName(name)}`;
    if (key === "name:" || seen.has(key)) return;
    seen.add(key);
    out.push({ id: id || "", name: name ? String(name).trim().replace(/^@/, "") : "" });
  };
  let pending = [];
  for (const raw of String(text ?? "").replace(/\r/g, "").split("\n")) {
    const ids = [...raw.matchAll(/\bU?ID\s*:\s*(\d{15,20})/gi)].map((m) => ({ id: m[1], at: m.index, name: null }));
    const names = [...raw.matchAll(/USER\s*:\s*([^\s|]+)/gi)].map((m) => ({ name: m[1], at: m.index }));
    if (!ids.length && !names.length) continue;
    if (!ids.length) {
      // The names of ids on the line before, in order.
      names.forEach((n, i) => (pending[i] ? (pending[i].name = n.name) : add("", n.name)));
      for (const p of pending) add(p.id, p.name ?? "");
      pending = [];
      continue;
    }
    for (const p of pending) add(p.id, p.name ?? "");
    pending = [];
    for (const n of names) {
      const before = ids.filter((i) => i.at < n.at && i.name === null).pop();
      const after = ids.find((i) => i.at > n.at && i.name === null);
      const to = before ?? after;
      if (to) to.name = n.name;
      else add("", n.name);
    }
    for (const i of ids) {
      if (i.name !== null) add(i.id, i.name);
      else pending.push(i);
    }
  }
  for (const p of pending) add(p.id, p.name ?? "");
  // A name that came alone and also has an id elsewhere: one entry.
  const withId = new Set(out.filter((b) => b.id && b.name).map((b) => normName(b.name)));
  return out.filter((b) => b.id || !withId.has(normName(b.name)));
}

/**
 * Replaces (or adds to) the ban list and bans the site accounts already linked to a Discord id on it. Returns
 * { total, added, banned: ["@name"] }.
 */
export async function setBans(env, list, { replace = true, by = "admin" } = {}) {
  const old = replace ? [] : await bans(env);
  const merged = [...old];
  for (const b of list) {
    if (!onList(merged, { id: b.id, username: b.name })) merged.push({ id: String(b.id ?? ""), name: String(b.name ?? ""), note: String(b.note ?? "").slice(0, 120) });
  }
  await setState(env, "discord-bans", merged);
  const banned = [];
  for (const b of merged) {
    if (!b.id) continue;
    const row = await first(env, "SELECT user_id FROM discord_links WHERE discord_key = ?", await lookupKey(env, "discord", b.id));
    if (row) {
      const user = await accounts.userById(env, row.user_id);
      if (user && !accounts.banOf(user) && !accounts.isStaff(user)) {
        await banAccount(env, user, b, by);
        banned.push(`@${user.name}`);
      }
    }
  }
  return { total: merged.length, added: merged.length - old.length, banned };
}

async function banAccount(env, user, entry, by) {
  const ban = { reason: "Banned from Reggie's Client (Discord ban list)", until: null, at: Date.now(), by, discord: entry.id || entry.name };
  await accounts.updateUser(env, user.id, { banned: ban });
  await accounts.endSessions(env, user.id);
  const { tellHost } = await import("./host.js");
  const { audit } = await import("./admin.js");
  // In a game right now: the host's PC removes them.
  await tellHost(env, "/__game/kick", { userId: user.id, reason: accounts.banMessage(ban) }).catch(() => {});
  await audit(env, { name: by }, "banned (Discord ban list)", `@${user.name} (Discord ${entry.name || entry.id})`);
  return ban;
}

/** At a join: an account linked to a Discord account that is now on the list is banned there and then. Returns the ban or null. */
export async function banIfListed(env, user) {
  if (!user?.discord || accounts.isStaff(user)) return null;
  const entry = onList(await bans(env), user.discord);
  return entry ? banAccount(env, user, entry, "Discord ban list") : null;
}

// ---- linking ---------------------------------------------------------------------------------------------------------

const redirectUri = (c) => `${c.url.origin}/api/discord/callback`;
// Back to the page the Discord sign-in started on: the sign-up form, the sign-in form, or Settings (linking).
const back = (c, result, mode = "link") => Response.redirect(`${c.url.origin}/#${mode === true || mode === "signup" ? "signup" : mode === "login" ? "login" : "settings/discord"}?discord=${result}`, 302);
const randomToken = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function handle(c) {
  const { path, method, env } = c;
  if (!path.startsWith("/api/discord/")) return null;
  const setup = await config(env);

  if (path === "/api/discord/signup-status" && method === "GET") {
    const taken = await takeSignup(env, c.request);
    return json(200, { needed: Boolean(setup.clientId && setup.clientSecret), linked: taken ? { username: taken.discord.username } : null });
  }

  if (path === "/api/discord/signup" && method === "GET") {
    if (!setup.clientId || !setup.clientSecret) return back(c, "not-set-up", true);
    const limited = await check(c, "connecting Discord", [["soft", `discord-signup:${c.request.headers.get("CF-Connecting-IP") ?? "x"}`, 20, 600]]);
    if (limited) return back(c, "failed", true);
    // (user 0: the state of someone who has no account yet)
    const state = randomToken();
    await run(env, "DELETE FROM discord_states WHERE expires < ?", Date.now());
    await run(env, "INSERT INTO discord_states (state_key, user_id, expires) VALUES (?, ?, ?)", await lookupKey(env, "discord-state", state), 0, Date.now() + STATE_TTL * 1000);
    const url = new URL(`${DISCORD}/oauth2/authorize`);
    url.searchParams.set("client_id", setup.clientId);
    url.searchParams.set("redirect_uri", redirectUri(c));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", joinConfigured(setup) ? "identify guilds.join" : "identify");
    url.searchParams.set("state", state);
    url.searchParams.set("prompt", "consent");
    return Response.redirect(url.toString(), 302);
  }

  if (path === "/api/discord/login" && method === "GET") {
    if (!setup.clientId || !setup.clientSecret) return back(c, "not-set-up", "login");
    const limited = await check(c, "signing in", [["soft", `discord-login:${c.request.headers.get("CF-Connecting-IP") ?? "x"}`, 20, 600]]);
    if (limited) return back(c, "failed", "login");
    const state = randomToken();
    await run(env, "DELETE FROM discord_states WHERE expires < ?", Date.now());
    await run(env, "INSERT INTO discord_states (state_key, user_id, expires) VALUES (?, ?, ?)", await lookupKey(env, "discord-state", state), STATE_LOGIN, Date.now() + STATE_TTL * 1000);
    const url = new URL(`${DISCORD}/oauth2/authorize`);
    url.searchParams.set("client_id", setup.clientId);
    url.searchParams.set("redirect_uri", redirectUri(c));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "identify");
    url.searchParams.set("state", state);
    // (no prompt=consent: someone who already allowed the app goes straight back)
    return Response.redirect(url.toString(), 302);
  }

  if (path.startsWith("/api/discord/reset/") && method === "POST") return resetRoute(c, setup);

  if (path === "/api/discord/link" && method === "GET") {
    const me = await accounts.accountFor(c);
    if (!me) return Response.redirect(`${c.url.origin}/`, 302);
    if (!setup.clientId || !setup.clientSecret) return back(c, "not-set-up");
    // The one-time state names the account that started the sign-in (the way back from Discord brings no sign-in cookie: it is
    // SameSite=Strict, which a browser leaves out of a navigation that comes from another site). In D1, not KV: KV can take a
    // while to show a write at another of Cloudflare's locations.
    const state = randomToken();
    await run(env, "DELETE FROM discord_states WHERE expires < ?", Date.now());
    await run(env, "INSERT INTO discord_states (state_key, user_id, expires) VALUES (?, ?, ?)", await lookupKey(env, "discord-state", state), me.id, Date.now() + STATE_TTL * 1000);
    const url = new URL(`${DISCORD}/oauth2/authorize`);
    url.searchParams.set("client_id", setup.clientId);
    url.searchParams.set("redirect_uri", redirectUri(c));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "identify");
    url.searchParams.set("state", state);
    url.searchParams.set("prompt", "consent");
    return Response.redirect(url.toString(), 302);
  }

  if (path === "/api/discord/callback" && method === "GET") {
    const state = c.url.searchParams.get("state") ?? "";
    const code = c.url.searchParams.get("code") ?? "";
    let signup = false; // (set once the state says whose sign-in this was: a sign-up has no account yet)
    let mode = "link"; // "link" (Settings), "signup" or "login" (signing in with Discord): where it goes back to
    const fail = async (why) => {
      console.error("[discord] link failed:", why);
      const { audit } = await import("./admin.js");
      await audit(env, { name: "site" }, mode === "signup" ? "Discord connect (sign-up) failed" : mode === "login" ? "Discord sign-in failed" : "Discord link failed", why).catch(() => {});
      return back(c, "failed", mode);
    };
    if (!/^[0-9a-f]{48}$/.test(state)) return fail("no state from Discord");
    const stateKey = await lookupKey(env, "discord-state", state);
    const pending = await first(env, "SELECT user_id, expires FROM discord_states WHERE state_key = ?", stateKey);
    await run(env, "DELETE FROM discord_states WHERE state_key = ?", stateKey);
    if (!pending) return fail("unknown or already used state (the sign-in was started on another page, or twice)");
    signup = pending.user_id === STATE_SIGNUP;
    const login = pending.user_id === STATE_LOGIN;
    mode = signup ? "signup" : login ? "login" : "link";
    if (pending.expires < Date.now()) return fail("the sign-in took longer than 10 minutes");
    if (c.url.searchParams.get("error")) return back(c, "cancelled", mode);
    if (!code) return back(c, "cancelled", mode);
    if (!setup.clientId || !setup.clientSecret) return back(c, "not-set-up", mode);
    const me = signup || login ? null : await accounts.userById(env, pending.user_id);
    if (!signup && !login && !me) return fail("the account is gone");
    if (me && accounts.banOf(me)) return back(c, "banned");
    let tokenError = "";
    const token = await fetch(`${API}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${setup.clientId}:${setup.clientSecret}`)}` },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(c) })
    }).then(async (r) => {
      if (r.ok) return r.json();
      tokenError = `Discord refused the code: HTTP ${r.status} ${(await r.text()).slice(0, 160)}`;
      return null;
    }).catch((e) => { tokenError = `Discord could not be reached: ${e.message}`; return null; });
    if (!token?.access_token) return fail(tokenError || "Discord gave no token");
    const who = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token.access_token}` } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    // (The token is only used for this: it is revoked at once and never kept. A sign-up that will join the server keeps it, sealed, until the
    // account is made: finishSignup.)
    if (!(signup && joinConfigured(setup))) c.ctx.waitUntil(fetch(`${API}/oauth2/token/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${setup.clientId}:${setup.clientSecret}`)}` },
      body: new URLSearchParams({ token: token.access_token, token_type_hint: "access_token" })
    }).catch(() => {}));
    if (!who?.id || !/^\d{15,20}$/.test(String(who.id))) return fail("Discord did not say who the account is");
    const discord = { id: String(who.id), username: String(who.username ?? "").slice(0, 40), at: Date.now() };
    if (login) return signInWith(c, discord);
    if (signup) {
      // Someone signing up: a Discord account on the ban list, or one that another account already uses, can't be used; otherwise it is kept
      // (sealed, under a one-time token in their cookie) for the sign-up to link to the account it makes.
      const entry = onList(await bans(env), discord);
      const { audit } = await import("./admin.js");
      if (entry) {
        await audit(env, { name: "site" }, "Discord sign-up refused (ban list)", `Discord ${entry.name || entry.id}`).catch(() => {});
        return back(c, "banned", true);
      }
      const key = await lookupKey(env, "discord", discord.id);
      if (await first(env, "SELECT user_id FROM discord_links WHERE discord_key = ?", key)) return back(c, "taken", true);
      const cookieToken = randomToken();
      const tokenKey = await lookupKey(env, "discord-signup", cookieToken);
      await run(env, "DELETE FROM discord_signups WHERE expires < ?", Date.now());
      await run(env, "INSERT INTO discord_signups (token_key, expires, data) VALUES (?, ?, ?)", tokenKey, Date.now() + SIGNUP_TTL * 1000, await seal(env, `discord-signup:${tokenKey}`, joinConfigured(setup) ? { ...discord, token: token.access_token } : discord));
      return new Response(null, { status: 302, headers: { Location: `${c.url.origin}/#signup?discord=linked`, "Set-Cookie": `${SIGNUP_COOKIE}=${cookieToken}; Path=/; Max-Age=${SIGNUP_TTL}; HttpOnly; Secure; SameSite=Lax` } });
    }
    // On the ban list: this account is banned.
    const entry = onList(await bans(env), discord);
    if (entry && !accounts.isStaff(me)) {
      await accounts.updateUser(env, me.id, { discord });
      await banAccount(env, me, entry, "Discord ban list");
      return back(c, "banned");
    }
    // One Discord account, one site account.
    const key = await lookupKey(env, "discord", discord.id);
    const taken = await first(env, "SELECT user_id FROM discord_links WHERE discord_key = ?", key);
    if (taken && taken.user_id !== me.id) {
      const { audit } = await import("./admin.js");
      await audit(env, { name: "site" }, "Discord link refused", `@${me.name} tried the Discord account already linked to account ${taken.user_id}`);
      return back(c, "taken");
    }
    if (me.discord?.id && me.discord.id !== discord.id) await run(env, "DELETE FROM discord_links WHERE user_id = ?", me.id);
    await run(env, "INSERT OR REPLACE INTO discord_links (discord_key, user_id, at) VALUES (?, ?, ?)", key, me.id, discord.at);
    await accounts.updateUser(env, me.id, { discord });
    return back(c, "linked");
  }
  return json(404, { error: "Unknown Discord action." });
}

// ---- signing in with Discord ----------------------------------------------------------------------------------------

/** The account linked to this Discord account is signed in (a session cookie) and goes to the site. */
async function signInWith(c, discord) {
  const { env } = c;
  const row = await first(env, "SELECT user_id FROM discord_links WHERE discord_key = ?", await lookupKey(env, "discord", discord.id));
  const user = row ? await accounts.userById(env, row.user_id) : null;
  if (!user) return back(c, "not-linked", "login");
  const entry = !accounts.isStaff(user) ? onList(await bans(env), discord) : null;
  if (entry && !accounts.banOf(user)) await banAccount(env, user, entry, "Discord ban list");
  if (entry || accounts.banOf(user)) return back(c, "banned", "login");
  // (the username Discord has now, for the account's record)
  if (user.discord?.username !== discord.username) await accounts.updateUser(env, user.id, { discord: { ...user.discord, username: discord.username } });
  const cookie = await accounts.startSession(env, user);
  return new Response(null, { status: 302, headers: { Location: `${c.url.origin}/`, "Set-Cookie": cookie } });
}

// ---- a forgotten password: a code in a Discord direct message --------------------------------------------------------

const resetKey = (env, userId, code) => lookupKey(env, "password-reset", `${userId}:${code}`);

/** The bot sends `content` to the Discord user `id` in a direct message. Returns "" or why it could not. */
async function directMessage(setup, id, content) {
  const headers = { Authorization: `Bot ${setup.botToken}`, "Content-Type": "application/json" };
  const channel = await fetch(`${API}/users/@me/channels`, { method: "POST", headers, body: JSON.stringify({ recipient_id: id }) })
    .then(async (r) => (r.ok ? r.json() : { error: r.status })).catch(() => ({ error: 0 }));
  if (!channel?.id) return `opening the DM: HTTP ${channel?.error || "no answer"}`;
  const sent = await fetch(`${API}/channels/${channel.id}/messages`, { method: "POST", headers, body: JSON.stringify({ content }) })
    .then((r) => r.status).catch(() => 0);
  return sent === 200 || sent === 201 ? "" : `sending: HTTP ${sent || "no answer"} (Discord code 50007: the person's DMs are closed to the bot)`;
}

async function resetRoute(c, setup) {
  const { env, path } = c;
  if (c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  if (!setup.clientId || !setup.botToken) return json(503, { error: "Password resets are not set up on this site. Ask an admin." });
  const body = await c.request.json().catch(() => ({}));
  const ip = c.request.headers.get("CF-Connecting-IP") ?? "x";
  const name = String(body.username ?? "").trim().slice(0, 20);
  const who = name.toLowerCase();
  const id = name ? await accounts.idOfName(env, name) : null;
  const user = id ? await accounts.userById(env, id) : null;
  const { audit } = await import("./admin.js");

  if (path === "/api/discord/reset/request") {
    const slowed = await check(c, "asking for codes", [["strict", `reset:${ip}`, 6, 3600], ["strict", `reset-name:${who}`, 3, 3600]]);
    if (slowed) return slowed;
    const { humanCheck } = await import("./portal.js");
    if (!(await humanCheck(c, body.turnstile))) return json(403, { error: "The check that you're human didn't pass. Try again." });
    if (!user) return json(404, { error: "There's no account with that username." });
    if (accounts.banOf(user)) return json(403, { error: accounts.banMessage(accounts.banOf(user)) });
    if (!user.discord?.id) return json(409, { error: "That account has no Discord connected, so a code can't be sent. Ask an admin to reset the password." });
    const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    const why = await directMessage(setup, user.discord.id,
      `Your Reggie's Client password reset code for **@${user.name}** is **${code}**. It works for 15 minutes.\nIf you didn't ask for it, ignore this message: your password stays the same.`);
    if (why) {
      await audit(env, { name: "site" }, "password reset DM failed", `@${user.name}: ${why}`).catch(() => {});
      return json(502, { error: "The Discord bot couldn't message you. Make sure you're in Reggie's Discord server and allow direct messages from server members, then try again." });
    }
    await run(env, "INSERT OR REPLACE INTO password_resets (user_id, code_key, expires, tries) VALUES (?, ?, ?, 0)", user.id, await resetKey(env, user.id, code), Date.now() + RESET_TTL * 1000);
    await audit(env, { name: "site" }, "password reset code sent", `@${user.name} (Discord ${user.discord.username})`).catch(() => {});
    return json(200, { ok: true, discord: user.discord.username });
  }

  if (path === "/api/discord/reset/confirm") {
    const slowed = await check(c, "trying codes", [["strict", `reset-try:${ip}`, 20, 3600]]);
    if (slowed) return slowed;
    const code = String(body.code ?? "").replace(/\D/g, "");
    const wrong = json(400, { error: "That code is wrong or has expired. Ask for a new one." });
    if (!user || code.length !== 6) return wrong;
    const row = await first(env, "SELECT code_key, expires, tries FROM password_resets WHERE user_id = ?", user.id);
    if (!row || row.expires < Date.now() || row.tries >= RESET_TRIES) {
      if (row) await run(env, "DELETE FROM password_resets WHERE user_id = ?", user.id);
      return wrong;
    }
    if (row.code_key !== (await resetKey(env, user.id, code))) {
      await run(env, "UPDATE password_resets SET tries = tries + 1 WHERE user_id = ?", user.id);
      return wrong;
    }
    if (String(body.password ?? "").length < 6) return json(400, { error: "Passwords need at least 6 characters." });
    if (accounts.banOf(user)) return json(403, { error: accounts.banMessage(accounts.banOf(user)) });
    await run(env, "DELETE FROM password_resets WHERE user_id = ?", user.id);
    const result = await accounts.setForgottenPassword(env, user, String(body.password));
    if (result.error) return json(result.status, { error: result.error });
    await audit(env, { name: "site" }, "password reset with a Discord code", `@${user.name}`).catch(() => {});
    return json(200, { ok: true }, { "Set-Cookie": result.cookie });
  }
  return json(404, { error: "Unknown action." });
}

/** For the admin panel: the setup without the secret, and the list's size. */
export async function summary(env) {
  const c = await config(env);
  const list = await bans(env);
  const linked = (await first(env, "SELECT COUNT(*) AS n FROM discord_links"))?.n ?? 0;
  return { clientId: c.clientId ?? "", secretSet: Boolean(c.clientSecret), required: Boolean(c.required), guildId: c.guildId ?? "", botSet: Boolean(c.botToken), at: c.at ?? null, bans: list.length, linked, list };
}

/** Saves the setup from the admin panel: { clientId, clientSecret (blank: keep), required } or { remove: true }. */
export async function setConfig(env, body) {
  if (body.remove) {
    await setState(env, "discord", {});
    return { ok: true };
  }
  const old = await config(env);
  const clientId = String(body.clientId ?? old.clientId ?? "").trim();
  const clientSecret = String(body.clientSecret ?? "").trim() || old.clientSecret || "";
  if (!/^\d{15,20}$/.test(clientId)) return { status: 400, error: "Paste the application's Client ID (a long number) from the Discord Developer Portal, OAuth2 page." };
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(clientSecret)) return { status: 400, error: "Paste the application's Client Secret (OAuth2 page, Reset Secret if you don't have it)." };
  // Discord says whether the pair is right (a client-credentials token, revoked at once).
  const check = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}` },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "identify" })
  }).catch(() => null);
  if (!check || check.status === 401 || check.status === 400) return { status: 422, error: "Discord did not accept that Client ID and Client Secret." };
  // The bot (token): it sends password-reset codes in DMs. With a server id as well, new sign-ups are also added to that server (the bot needs
  // the Create Instant Invite permission there); blank id: nobody is added to any server.
  const guildId = String(body.guildId ?? old.guildId ?? "").trim();
  const botToken = body.removeBot ? "" : String(body.botToken ?? "").trim() || old.botToken || "";
  if (guildId && !/^\d{15,20}$/.test(guildId)) return { status: 400, error: "The Discord server's id is a long number (Discord: turn on Developer Mode, right-click the server, Copy Server ID)." };
  if (guildId && !botToken) return { status: 400, error: "Paste the bot's token too, to add new members to the server." };
  if (botToken && !guildId && body.botToken) {
    const bot = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bot ${botToken}` } }).catch(() => null);
    if (!bot || bot.status === 401) return { status: 422, error: "Discord did not accept that bot token." };
  }
  if (botToken && !/^[A-Za-z0-9._-]{50,120}$/.test(botToken)) return { status: 400, error: "That doesn't look like a bot token (Developer Portal, your application, Bot, Reset Token)." };
  if (guildId && botToken && (body.botToken || guildId !== old.guildId)) {
    const bot = await fetch(`${API}/guilds/${guildId}`, { headers: { Authorization: `Bot ${botToken}` } }).catch(() => null);
    if (!bot || bot.status === 401) return { status: 422, error: "Discord did not accept that bot token." };
    if (bot.status === 403 || bot.status === 404) return { status: 422, error: "The bot is not in that server: add it with the Add to server link (OAuth2, URL Generator: scope bot, permission Create Instant Invite)." };
    if (!bot.ok) return { status: 422, error: `Discord said HTTP ${bot.status} for that server.` };
  }
  await setState(env, "discord", { clientId, clientSecret, required: Boolean(body.required), guildId, botToken, at: Date.now() });
  return { ok: true };
}
