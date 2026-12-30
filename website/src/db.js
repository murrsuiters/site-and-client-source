// The public site's D1 database (binding DB). The same data server.mjs keeps
// in data/*.json and assets/index.json on the host's PC. People's data is
// encrypted (crypto.js); what D1 can read is only what queries need:
//   accounts   id, name_key (keyed hash of the lowercased username: sign-in
//              and "is it taken"), data: { name, displayName, salt, hash,
//              created, thumbs } encrypted
//   logins     token_key (keyed hash of the session cookie), user_id, expires
//   outfits    user_id, data: the outfit, encrypted
//   items      the catalog: id, asset_type, has_thumb, checked, data:
//              { name, creator, description, template } encrypted
//   online     players in a game on the host's PC: user_id, place_id,
//              game_id, updated, data: { name, displayName } encrypted
//   state      small JSON values, encrypted: the friends store, the host's
//              games list and default outfit
//   assets, asset_hashes, asset_reps, asset_failed, blobs
//              the asset store's index (Roblox asset ids and file hashes,
//              as assets/index.json); the files are in R2
// Created on first use (ensureSchema); data from before encryption is
// encrypted then and the old tables are dropped (migrate).
import { isSealed, lookupKey, open, seal } from "./crypto.js";

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY, name_key TEXT NOT NULL UNIQUE, data TEXT NOT NULL)`,
  // Minute packs paid for (shop.js): one row per Stripe Checkout session, so a repeated webhook never credits twice.
  // Reggie Coins paid for (shop.js), kept apart from the minutes played so they never reach the leaderboard; refunded = 1 once Stripe refunded it.
  `CREATE TABLE IF NOT EXISTS coin_purchases (session_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, coins INTEGER NOT NULL, cents INTEGER NOT NULL, at INTEGER NOT NULL, refunded INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS coin_purchases_user ON coin_purchases (user_id)`,
  // The coin packs started at SellAuth (shop.js): which account and pack an invoice is for.
  `CREATE TABLE IF NOT EXISTS coin_orders (invoice_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, pack TEXT NOT NULL, coins INTEGER NOT NULL, cents INTEGER NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS minute_purchases (session_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, minutes INTEGER NOT NULL, cents INTEGER NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS minutes (user_id INTEGER PRIMARY KEY, seconds INTEGER NOT NULL DEFAULT 0, credited INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS logins (token_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS outfits (user_id INTEGER PRIMARY KEY, data TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, asset_type INTEGER, has_thumb INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0, data TEXT)`,
  `CREATE TABLE IF NOT EXISTS online (user_id INTEGER PRIMARY KEY, place_id INTEGER, game_id TEXT, data TEXT, updated INTEGER)`,
  // A running server's random id ("4c35-43a6-0b9e"), by the game id the online rows carry: what the game's page shows and joins by.
  `CREATE TABLE IF NOT EXISTS server_jobs (game_id TEXT PRIMARY KEY, job TEXT NOT NULL, updated INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS assets (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, type INTEGER NOT NULL DEFAULT 0, size INTEGER)`,
  `CREATE TABLE IF NOT EXISTS asset_failed (id INTEGER PRIMARY KEY, reason TEXT)`,
  `CREATE TABLE IF NOT EXISTS asset_hashes (hash TEXT PRIMARY KEY, blob TEXT NOT NULL, type INTEGER, specifier TEXT)`,
  `CREATE TABLE IF NOT EXISTS asset_reps (id INTEGER NOT NULL, rep TEXT NOT NULL, blob TEXT NOT NULL, specifier TEXT, PRIMARY KEY (id, rep))`,
  `CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, size INTEGER)`,
  `CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0)`,
  // Asset ids taken off the site on purpose (POST /__host/purge): a host PC that still has them doesn't send them back.
  `CREATE TABLE IF NOT EXISTS assets_removed (id INTEGER PRIMARY KEY)`,
  // Each game's asset ids (POST /__host/place-assets), and from them the ids and files
  // only 18+ games use (host.js rebuildAdultAssets): only verified adults get those (age.js).
  `CREATE TABLE IF NOT EXISTS place_assets (place_id INTEGER NOT NULL, asset_id INTEGER NOT NULL, PRIMARY KEY (place_id, asset_id))`,
  // How many times each game was joined (the visit count on its page).
  `CREATE TABLE IF NOT EXISTS place_stats (place_id INTEGER PRIMARY KEY, visits INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS assets_adult (id INTEGER PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS blobs_adult (hash TEXT PRIMARY KEY)`,
  // Rate limits (ratelimit.js): one row per limit key, its current window and count.
  `CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, window INTEGER NOT NULL, count INTEGER NOT NULL, until INTEGER NOT NULL)`,
  // The chat monitor (chatlog.js): every chat message, sealed, newest id last.
  `CREATE TABLE IF NOT EXISTS chat_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, place_id INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS chat_log_at ON chat_log (at)`,
  // The FPS reports (fpslog.js): every player's frame rate every 30 s, newest id last.
  `CREATE TABLE IF NOT EXISTS fps_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, place_id INTEGER NOT NULL DEFAULT 0, user_id INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS fps_log_at ON fps_log (at)`,
  // The browser's side of the FPS reports (fpslog.js): the latest hardware of each account, and the page's frame timing a minute at a time.
  `CREATE TABLE IF NOT EXISTS fps_hw (user_id INTEGER PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS fps_page (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user_id INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS fps_page_at ON fps_page (at)`,
  // The lag reports (fpslog.js): the newest of each player (server/tools/client-scripts/lag-report, every 3 minutes), sealed.
  `CREATE TABLE IF NOT EXISTS lag_report (user_id INTEGER PRIMARY KEY, at INTEGER NOT NULL, place_id INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)`,
  // The host PC's log (hostlog.js): what server.mjs prints, newest id last.
  `CREATE TABLE IF NOT EXISTS host_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, line TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS host_log_at ON host_log (at)`,
  // Discord accounts linked to site accounts (discord.js): a keyed hash of the Discord id (one Discord account, one site account).
  `CREATE TABLE IF NOT EXISTS discord_links (discord_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS discord_links_user ON discord_links (user_id)`,
  // A Discord account connected by someone who is signing up (discord.js): the hash of the one-time token in their cookie, until when, and the
  // Discord account (sealed). The sign-up uses it and it is gone.
  `CREATE TABLE IF NOT EXISTS discord_signups (token_key TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL)`,
  // A Discord sign-in under way (discord.js): the hash of its one-time state, the account that started it, until when.
  `CREATE TABLE IF NOT EXISTS discord_states (state_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  // A forgotten password (discord.js): the code the Discord bot sent the account (a keyed hash), until when, and the wrong tries so far.
  `CREATE TABLE IF NOT EXISTS password_resets (user_id INTEGER PRIMARY KEY, code_key TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`,
  // Chat on the site (sitechat.js): each chat (its name and members sealed; a direct chat's two ids as dm_key), who is
  // in it and how far they have read, and the messages (sealed), newest id last.
  `CREATE TABLE IF NOT EXISTS site_chats (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, dm_key TEXT UNIQUE, updated INTEGER NOT NULL, data TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS site_chat_members (chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, last_read INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (chat_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS site_chat_members_user ON site_chat_members (user_id)`,
  `CREATE TABLE IF NOT EXISTS site_chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS site_chat_messages_chat ON site_chat_messages (chat_id, id)`,
  `CREATE INDEX IF NOT EXISTS site_chat_messages_at ON site_chat_messages (at)`,
  // Reggie Coins spent (private.js): one row per purchase, taken off the balance (minutes.js coinsOf); never off the minutes played.
  `CREATE TABLE IF NOT EXISTS coin_spends (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, coins INTEGER NOT NULL, at INTEGER NOT NULL, what TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS coin_spends_user ON coin_spends (user_id)`,
  // Private servers (private.js): one per owner and game, its server number on the host (slot, 50-99, unique per game while held), until
  // when it runs, the invite link's code, and whether the owner's friends may join; and the players the owner let in.
  `CREATE TABLE IF NOT EXISTS private_servers (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL, place_id INTEGER NOT NULL, slot INTEGER, expires INTEGER NOT NULL, created INTEGER NOT NULL, code TEXT NOT NULL UNIQUE, friends INTEGER NOT NULL DEFAULT 0, UNIQUE (owner_id, place_id))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS private_servers_slot ON private_servers (place_id, slot)`,
  `CREATE TABLE IF NOT EXISTS private_members (server_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (server_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS private_members_user ON private_members (user_id)`,
  // The test purchase made before the coins had their own balance (Stripe, minute_purchases) was added to the minutes played: take it off, once.
  `UPDATE minutes SET seconds = MAX(0, seconds - COALESCE((SELECT SUM(minutes) * 60 FROM minute_purchases WHERE minute_purchases.user_id = minutes.user_id), 0)) WHERE user_id IN (SELECT user_id FROM minute_purchases)`,
  `DELETE FROM minute_purchases`
];

let ready = null;
export function ensureSchema(env) {
  ready ??= env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql))).then(() => migrate(env)).catch((error) => { ready = null; throw error; });
  return ready;
}

export const first = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
export const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];
export const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();
/** Runs statements in batches (D1 keeps batches small). */
export async function batch(env, statements, size = 50) {
  for (let i = 0; i < statements.length; i += size) await env.DB.batch(statements.slice(i, i + size));
}

// ---- state: small encrypted JSON values, with a version for compare-and-set ----------------
const statePlace = (key) => `state:${key}`;
export async function getState(env, key, fallback) {
  const row = await first(env, "SELECT value, version FROM state WHERE key = ?", key);
  if (!row) return { value: fallback, version: -1 };
  return { value: isSealed(row.value) ? await open(env, statePlace(key), row.value) : JSON.parse(row.value), version: row.version };
}
export async function setState(env, key, value) {
  await run(env, "INSERT INTO state (key, value, version) VALUES (?, ?, 0) ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = state.version + 1",
    key, await seal(env, statePlace(key), value));
}
/** Writes `value` only if the row is still at `version`; false when someone else wrote first. */
export async function casState(env, key, value, version) {
  const sealed = await seal(env, statePlace(key), value);
  if (version < 0) return (await run(env, "INSERT OR IGNORE INTO state (key, value, version) VALUES (?, ?, 0)", key, sealed)).meta.changes === 1;
  return (await run(env, "UPDATE state SET value = ?, version = version + 1 WHERE key = ? AND version = ?", sealed, key, version)).meta.changes === 1;
}

// ---- one-time: data from before encryption ------------------------------------------------------
async function tableExists(env, name) {
  return Boolean(await first(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name));
}
async function migrate(env) {
  if (await tableExists(env, "users")) {
    const statements = [];
    for (const u of await all(env, "SELECT * FROM users")) {
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO accounts (id, name_key, data) VALUES (?, ?, ?)").bind(u.id, await lookupKey(env, "username", u.name_lower),
        await seal(env, `accounts:${u.id}`, { name: u.name, displayName: u.display_name ?? null, salt: u.salt, hash: u.hash, created: u.created, thumbs: u.thumbs ?? null })));
    }
    await batch(env, statements);
    await run(env, "DROP TABLE IF EXISTS users");
  }
  if (await tableExists(env, "sessions")) {
    const statements = [];
    for (const s of await all(env, "SELECT * FROM sessions WHERE expires > ?", Date.now())) {
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO logins (token_key, user_id, expires) VALUES (?, ?, ?)").bind(await lookupKey(env, "session", s.token), s.user_id, s.expires));
    }
    await batch(env, statements);
    await run(env, "DROP TABLE IF EXISTS sessions");
  }
  if (await tableExists(env, "avatars")) {
    const statements = [];
    for (const a of await all(env, "SELECT * FROM avatars")) {
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO outfits (user_id, data) VALUES (?, ?)").bind(a.user_id, await seal(env, `outfits:${a.user_id}`, JSON.parse(a.json))));
    }
    await batch(env, statements);
    await run(env, "DROP TABLE IF EXISTS avatars");
  }
  if (await tableExists(env, "catalog")) {
    const statements = [];
    for (const c of await all(env, "SELECT * FROM catalog")) {
      const data = { name: c.name ?? null, creator: c.creator ?? null, description: c.description ?? null, template: c.template ?? null };
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO items (id, asset_type, has_thumb, checked, data) VALUES (?, ?, ?, ?, ?)")
        .bind(c.id, c.asset_type ?? null, c.has_thumb ?? 0, c.checked ?? 0, await seal(env, `items:${c.id}`, data)));
    }
    await batch(env, statements);
    await run(env, "DROP TABLE IF EXISTS catalog");
  }
  if (await tableExists(env, "presence")) await run(env, "DROP TABLE IF EXISTS presence");
  for (const row of await all(env, "SELECT key, value FROM state")) {
    if (!isSealed(row.value)) await run(env, "UPDATE state SET value = ? WHERE key = ?", await seal(env, statePlace(row.key), JSON.parse(row.value)), row.key);
  }
}
