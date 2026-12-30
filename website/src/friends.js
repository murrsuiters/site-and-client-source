// Friends on the public site: server/gameserver/friends.mjs's own logic, with its
// store in D1 (state "friends", encrypted) instead of data/friends.json. Each request
// loads the store, runs the change, and writes it back only if nobody
// else wrote in between (else it runs again). Changes go to the host's PC
// too, so players in a game see requests and new friends right away.
import { createFriends } from "../../server/gameserver/friends.mjs";
import { namesOfMany, accountFor, accountIds, idOfName } from "./accounts.js";
import { all, casState, getState } from "./db.js";
import { bodyJson, json } from "./http.js";
import { check } from "./ratelimit.js";
import { tellHost, hooks } from "./host.js";

async function presenceMap(env) {
  const map = new Map();
  for (const p of await all(env, "SELECT user_id, place_id, game_id FROM online WHERE updated > ?", Date.now() - 15 * 60e3)) map.set(p.user_id, { placeId: p.place_id, gameId: p.game_id });
  return map;
}

/** Runs fn(friends) against the stored friends; retries if the store changed meanwhile. */
export async function withFriends(c, extraIds, fn) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { value, version } = await getState(c.env, "friends", { friends: {}, requests: [] });
    const ids = new Set(extraIds.map(Number));
    for (const [id, list] of Object.entries(value.friends ?? {})) { ids.add(Number(id)); list.forEach((x) => ids.add(Number(x))); }
    for (const r of value.requests ?? []) { ids.add(r.from); ids.add(r.to); }
    const names = await namesOfMany(c.env, [...ids]);
    // Only accounts have friends; guests (presence names) don't.
    const accounts = await accountIds(c.env);
    const presence = await presenceMap(c.env);
    let dirty = false;
    const changes = [];
    const friends = createFriends({
      namesOf: (id) => (accounts.has(Number(id)) ? names.get(Number(id)) ?? null : null),
      presenceOf: (id) => presence.get(Number(id)) ?? null,
      onChange: (_ids, change) => changes.push(change),
      log: () => {},
      store: value,
      persist: () => { dirty = true; }
    });
    const result = await fn(friends);
    if (!dirty) return result;
    if (await casState(c.env, "friends", value, version)) {
      for (const change of changes) c.ctx.waitUntil(tellHost(c.env, "/__game/friend-event", change));
      return result;
    }
  }
  return json(503, { error: "Busy, try again." });
}

// A player joined a game: they are told, quietly (the statuses only), which of the players already there are their friends or have a
// request with them, and those players are told about them. Twice (6 s and 22 s after the join): the new player's objects reach the
// others' clients a little after the join. The host's PC says the statuses to the game server (/__game/friend-event, "quiet").
hooks.presence = (c, userId, gameId) => {
  if (!userId || !gameId) return;
  c.ctx.waitUntil((async () => {
    for (const wait of [6000, 16000]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        const ids = (await all(c.env, "SELECT user_id FROM online WHERE game_id = ? AND updated > ?", gameId, Date.now() - 15 * 60e3)).map((r) => Number(r.user_id));
        if (ids.length < 2 || !ids.includes(userId)) return;
        const changes = await withFriends(c, ids, (friends) => friends.joinChanges(userId, ids));
        if (!Array.isArray(changes)) continue;
        if (changes.length) await tellHost(c.env, "/__game/friend-event", changes);
      } catch {}
    }
  })());
};

export async function handle(c) {
  const { path, method } = c;
  if (/^\/v1\/(users\/\d+\/(friends|request-friendship|accept-friend-request|decline-friend-request|unfriend)|my\/friends|user\/friend-requests|presence\/users)/.test(path)) {
    const body = method === "POST" ? await bodyJson(c.request) : {};
    const me = (await accountFor(c))?.id ?? null;
    const extra = [me, ...path.match(/\d+/g) ?? [], ...(c.url.searchParams.get("userIds") ?? "").split(","), ...(body.userIds ?? [])].filter(Boolean);
    const answer = await withFriends(c, extra, (friends) => friends.api(method, path, c.url, body, me));
    if (answer instanceof Response) return answer;
    if (answer) return json(answer[0], answer[1]);
    return null;
  }
  if (path.startsWith("/api/friends")) {
    const me = await accountFor(c);
    if (!me) return json(401, { error: "Sign in first." });
    if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
    if (path === "/api/friends" && method === "GET") return json(200, await withFriends(c, [me.id], (friends) => friends.overview(me.id)));
    const action = /^\/api\/friends\/(request|accept|decline|cancel|unfriend)$/.exec(path);
    if (action && method === "POST") {
      const slowed = await check(c, "that", [["soft", `friends:${me.id}`, 40, 60]], { me });
      if (slowed) return slowed;
      const body = await bodyJson(c.request);
      let target = Number(body.userId);
      if (!target && body.username) target = (await idOfName(c.env, String(body.username))) ?? 0;
      if (!target) return json(404, { error: "No player with that username on this site." });
      const result = await withFriends(c, [me.id, target], (friends) => {
        const r = friends[action[1]](me.id, target);
        return r.error ? json(r.code ?? 400, { error: r.error }) : json(200, friends.overview(me.id));
      });
      return result;
    }
  }
  return null;
}
