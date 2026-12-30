// Friends (4.5, 4.6): friendships and friend requests between portal
// accounts, stored in data/friends.json, served as Roblox's friends and
// presence APIs (friends.roblox.com, presence.roblox.com) for the client's
// own UI (player list, menu) and as /api/friends/* for the portal.
//
// Who is asking: the signed-in portal account (the rps cookie), which the
// game client sends too, since its requests go to this same origin.
//
// Note: game scripts' friend calls (Players:GetFriendsAsync,
// Player:GetFriendsOnline, IsFriendsWith) never reach the server: the engine
// only lets experience scripts call Roblox's own domains ("Trust check
// failed"). The client's own UI is not limited that way.
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const FILE = join(DATA, "friends.json");
export const FRIEND_LIMIT = 1000;

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };

/**
 * namesOf(id) -> { name, displayName } | null (accounts);
 * presenceOf(id) -> { placeId, gameId } | null (in a game on this server).
 * onChange(userIds, { from, to, status }) is called after every change, so
 * the game server can tell players in game.
 */
export function createFriends({ namesOf, presenceOf, onChange = () => {}, log = console.log, store: given = null, persist = null }) {
  // store/persist: kept elsewhere (the public site keeps it in D1).
  const store = given ?? readJson(FILE, { friends: {}, requests: [] });
  store.friends ??= {};
  store.requests ??= [];
  const save = () => {
    if (persist) return persist(store);
    if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });
    writeFileSync(FILE + ".tmp", JSON.stringify(store, null, 1));
    renameSync(FILE + ".tmp", FILE);
  };
  const listOf = (id) => store.friends[String(Number(id))] ?? [];
  const areFriends = (a, b) => listOf(a).includes(Number(b));
  const pending = (from, to) => store.requests.find((r) => r.from === Number(from) && r.to === Number(to));

  /** Roblox's status words: Friends, RequestSent, RequestReceived, NotFriends. */
  function status(me, other) {
    if (areFriends(me, other)) return "Friends";
    if (pending(me, other)) return "RequestSent";
    if (pending(other, me)) return "RequestReceived";
    return "NotFriends";
  }
  function link(a, b) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const list = listOf(x);
      if (!list.includes(y)) store.friends[String(x)] = [...list, y];
    }
    store.requests = store.requests.filter((r) => !((r.from === a && r.to === b) || (r.from === b && r.to === a)));
  }
  const changed = (a, b) => onChange([a, b], { a, b, statusForA: status(a, b), statusForB: status(b, a) });

  // ---- actions (me is the acting account id) -------------------------------
  function request(me, target) {
    me = Number(me); target = Number(target);
    if (!namesOf(target) || me === target) return { error: "That player can't get friend requests.", code: 400 };
    if (areFriends(me, target)) return { ok: true };
    if (listOf(me).length >= FRIEND_LIMIT) return { error: "You are at the friends limit.", code: 400 };
    // Asking someone who already asked you: you are friends.
    if (pending(target, me)) link(me, target);
    else if (!pending(me, target)) store.requests.push({ from: me, to: target, sent: new Date().toISOString() });
    save();
    log(`[friends] ${me} -> ${target}: ${status(me, target)}`);
    changed(me, target);
    return { ok: true };
  }
  function accept(me, requester) {
    me = Number(me); requester = Number(requester);
    if (!pending(requester, me)) return { error: "No friend request from that player.", code: 400 };
    link(me, requester);
    save();
    log(`[friends] ${me} accepted ${requester}`);
    changed(me, requester);
    return { ok: true };
  }
  function decline(me, requester) {
    me = Number(me); requester = Number(requester);
    store.requests = store.requests.filter((r) => !(r.from === requester && r.to === me));
    save();
    changed(me, requester);
    return { ok: true };
  }
  function cancel(me, target) { return decline(target, me); }
  function unfriend(me, other) {
    me = Number(me); other = Number(other);
    store.friends[String(me)] = listOf(me).filter((id) => id !== other);
    store.friends[String(other)] = listOf(other).filter((id) => id !== me);
    save();
    log(`[friends] ${me} unfriended ${other}`);
    changed(me, other);
    return { ok: true };
  }

  // ---- views ---------------------------------------------------------------
  function userEntry(id) {
    const names = namesOf(id) ?? { name: `Player${id}`, displayName: `Player${id}` };
    return { id, name: names.name, displayName: names.displayName, verified: Boolean(names.verified), badges: names.badges ?? [] };
  }
  function presence(id) {
    const where = presenceOf(id);
    return where ? { type: 2, word: "InGame", placeId: where.placeId, gameId: where.gameId } : { type: 0, word: "Offline" };
  }
  const friendsOf = (id) => listOf(id).filter((other) => namesOf(other));
  const requestsTo = (id) => store.requests.filter((r) => r.to === Number(id) && namesOf(r.from));
  const requestsFrom = (id) => store.requests.filter((r) => r.from === Number(id) && namesOf(r.to));

  /**
   * Roblox's friends / presence API. `me` is the signed-in account (or null).
   * Returns [status, body] or null when the path is not one of these.
   */
  function api(method, path, url, body, me) {
    let m;
    if (method === "GET" && (m = /^\/v1\/users\/(\d+)\/friends$/.exec(path))) {
      return [200, { data: friendsOf(m[1]).map((id) => ({ ...userEntry(id), isOnline: !!presenceOf(id), presenceType: presence(id).type,
        isDeleted: false, friendFrequentScore: 0, friendFrequentRank: 1, hasVerifiedBadge: false, description: null,
        created: "2026-12-01T00:00:00Z", isBanned: false, externalAppDisplayName: null })) }];
    }
    if (method === "GET" && (m = /^\/v1\/users\/(\d+)\/friends\/find$/.exec(path))) {
      return [200, { PreviousCursor: null, PageItems: friendsOf(m[1]).map((id) => ({ id, hasVerifiedBadge: false })), NextCursor: null, HasMore: null }];
    }
    if (method === "GET" && (m = /^\/v1\/users\/(\d+)\/friends\/online$/.exec(path))) {
      return [200, { data: friendsOf(m[1]).filter((id) => presenceOf(id)).map((id) => {
        const p = presence(id);
        return { ...userEntry(id), userPresence: { UserPresenceType: p.word, UserLocationType: "Game", lastLocation: "", placeId: p.placeId,
          rootPlaceId: p.placeId, gameInstanceId: p.gameId, universeId: p.placeId, lastOnline: new Date().toISOString() } };
      }) }];
    }
    if (method === "GET" && (m = /^\/v1\/users\/(\d+)\/friends\/count$/.exec(path))) return [200, { count: friendsOf(m[1]).length }];
    if (method === "GET" && path === "/v1/my/friends/count") return [200, { count: me ? friendsOf(me).length : 0 }];
    if (method === "GET" && (path === "/v1/user/friend-requests/count" || path === "/v1/my/friends/requests/count")) return [200, { count: me ? requestsTo(me).length : 0 }];
    if (method === "GET" && path === "/v1/my/friends/requests") {
      return [200, { previousPageCursor: null, nextPageCursor: null, data: me ? requestsTo(me).map((r) => ({ ...userEntry(r.from),
        friendRequest: { sentAt: r.sent, senderId: r.from, sourceUniverseId: null, originSourceType: "InGame", contactName: null } })) : [] }];
    }
    if (method === "GET" && (m = /^\/v1\/users\/(\d+)\/friends\/statuses$/.exec(path))) {
      const ids = (url.searchParams.get("userIds") ?? "").split(",").map(Number).filter(Boolean);
      return [200, { data: ids.map((id) => ({ id, status: status(m[1], id) })) }];
    }
    const action = /^\/v1\/users\/(\d+)\/(request-friendship|accept-friend-request|decline-friend-request|unfriend)$/.exec(path);
    if (method === "POST" && action) {
      if (!me) return [401, { errors: [{ code: 0, message: "Sign in on this server's site to add friends." }] }];
      const other = Number(action[1]);
      const result = { "request-friendship": request, "accept-friend-request": accept, "decline-friend-request": decline, unfriend }[action[2]](me, other);
      if (result.error) return [result.code ?? 400, { errors: [{ code: 0, message: result.error }] }];
      return [200, action[2] === "request-friendship" ? { success: true, isCaptchaRequired: false } : {}];
    }
    if (method === "POST" && path === "/v1/presence/users") {
      const ids = (body?.userIds ?? []).map(Number).filter(Boolean);
      return [200, { userPresences: ids.map((id) => {
        const p = presence(id);
        return { userPresenceType: p.type, lastLocation: p.type ? "Playing" : "", placeId: p.placeId ?? null, rootPlaceId: p.placeId ?? null,
          gameId: p.gameId ?? null, universeId: p.placeId ?? null, userId: id, lastOnline: new Date().toISOString() };
      }) }];
    }
    return null;
  }

  /** The portal's view of one account: friends (with presence) and requests both ways. */
  function overview(me) {
    return {
      friends: friendsOf(me).map((id) => ({ ...userEntry(id), online: !!presenceOf(id), placeId: presenceOf(id)?.placeId ?? null, gameId: presenceOf(id)?.gameId ?? null })),
      incoming: requestsTo(me).map((r) => ({ ...userEntry(r.from), sent: r.sent })),
      outgoing: requestsFrom(me).map((r) => ({ ...userEntry(r.to), sent: r.sent }))
    };
  }

  const count = (id) => listOf(id).length;
  /** Someone's friends as a profile shows them. */
  const listFor = (id) => friendsOf(id).map((other) => ({ ...userEntry(other), online: !!presenceOf(other), placeId: presenceOf(other)?.placeId ?? null, gameId: presenceOf(other)?.gameId ?? null }));
  /**
   * What a player who just joined is told about the others in the game: for each of them who is a friend (or has a request with them),
   * the statuses both clients keep (`quiet`: no request / acceptance notice), strangers included (the engine's friend cache must know every pair). The client does not use the statuses it asked the web
   * for when the player list was made, so the server says them, as Roblox's does.
   */
  function joinChanges(userId, others) {
    const out = [];
    for (const other of others) {
      if (Number(other) === Number(userId)) continue;
      // Strangers too: the client's friend cache needs a status for a pair before its "Friend request" button sends anything.
      out.push({ a: Number(userId), b: Number(other), statusForA: status(userId, other), statusForB: status(other, userId), quiet: true });
    }
    return out;
  }

  return { api, status, count, request, accept, decline, cancel, unfriend, overview, listFor, joinChanges };
}
