// Profiles and the people search.
//
//   GET  /api/search?q=            people by username or display name
//                                  (items and games are searched in the page,
//                                  from the lists it already has)
//   GET  /api/profile/<id|name>    an account's profile: names, marks, bio,
//                                  age, what it wears, whether it is in a
//                                  game, how the viewer relates to it, and
//                                  its friends when it shows them
//   GET  /api/profile/<id>/scene   its avatar, for the page's renderer
//   POST /api/account/profile      { bio, age, gender, preference, friendsPublic, freeUse } of the signed-in account
//
// Bio, age and the friends switch are in the encrypted account record
// (accounts.js). Rules: server/gameserver/profile-rules.mjs. Signed-in people only.
import * as accounts from "./accounts.js";
import { all } from "./db.js";
import { check } from "./ratelimit.js";
import { canFreeUse } from "./age.js";
import { withFriends } from "./friends.js";
import { bodyJson, json } from "./http.js";
import { avatarOf, itemsByIds, scene, specOf } from "./portal.js";
import { audit } from "./admin.js";
import { addFlag } from "./flags.js";
import { bioAgeHits, checkProfile, profileOf, searchPeople, tagOf } from "../../server/gameserver/profile-rules.mjs";

// Usernames are stored encrypted, so a search reads every account; kept for half a minute.
let people = { at: 0, list: [] };
async function everyone(env) {
  if (Date.now() - people.at < 30_000) return people.list;
  const list = (await accounts.allUsers(env)).filter((u) => !accounts.banOf(u)).map((u) => accounts.publicUser(u));
  people = { at: Date.now(), list };
  return list;
}

const WEARABLE_NAMES = { 2: "T-Shirt", 8: "Hat", 11: "Shirt", 12: "Pants", 17: "Head", 18: "Face", 19: "Gear", 27: "Torso", 28: "Right Arm", 29: "Left Arm", 30: "Left Leg", 31: "Right Leg",
  41: "Hair", 42: "Face Accessory", 43: "Neck", 44: "Shoulder", 45: "Front", 46: "Back", 47: "Waist", 79: "Dynamic Head" };

export async function handle(c) {
  const { path, method, env } = c;
  if (path !== "/api/search" && path !== "/api/account/profile" && !path.startsWith("/api/profile/")) return null;
  const me = await accounts.accountFor(c);
  if (!me) return json(401, { error: "Sign in first." });
  if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });

  if (path === "/api/search" && method === "GET") {
    // (every search reads every account)
    const slowed = await check(c, "searching", [["soft", `search:${me.id}`, 40, 60]], { me });
    if (slowed) return slowed;
    return json(200, { people: searchPeople(await everyone(env), c.url.searchParams.get("q")) });
  }

  if (path === "/api/account/profile" && method === "POST") {
    const slowed = await check(c, "that", [["soft", `profile:${me.id}`, 20, 60]], { me });
    if (slowed) return slowed;
    const checked = checkProfile(await bodyJson(c.request));
    if (checked.error) return json(400, { error: checked.error });
    // Free use is for adults (age.js canFreeUse; it can always be turned off).
    if (checked.freeUse === true && !canFreeUse({ ...me, age: checked.age ?? me.age })) return json(403, { error: "Free use is for people 18 and over." });
    // Top / Switch / Bottom: the same check as free use (age.js canFreeUse).
    if (checked.preference && !(canFreeUse({ ...me, age: checked.age ?? me.age }) && Number(checked.age ?? me.age) >= 18)) return json(403, { error: "The preference is for people 18 and over." });
    const user = await accounts.updateUser(env, me.id, checked);
    // An age changed after it was set (16 -> 25 to get into an adult game, say) goes in the admin log.
    if (checked.age !== undefined && me.age && checked.age !== me.age) await audit(env, me, "age changed", `@${me.name} (id ${me.id}): ${me.age} -> ${checked.age}`);
    // A bio that says an age under 16, or one written backwards (51 for 15): flagged for the admin panel (flags.js).
    if (checked.bio) {
      const hits = bioAgeHits(checked.bio);
      if (hits.length) await addFlag(env, { kind: "bio-age", userId: me.id, name: me.name, detail: `${hits.map((h) => h.reversed ? `"${h.text}" (read backwards: ${h.age})` : `"${h.text}"`).join(", ")} in the bio: ${checked.bio.slice(0, 160)}` });
    }
    return json(200, { user: accounts.publicUser(user), profile: profileOf(user), freeUseOk: canFreeUse(user) });
  }

  const m = /^\/api\/profile\/([A-Za-z0-9_]{1,20})(\/scene)?$/.exec(path);
  if (!m || method !== "GET") return json(404, { error: "No such page." });
  // A number is an account id; anything else (or a number nobody has) a username.
  let id = /^\d+$/.test(m[1]) ? Number(m[1]) : 0;
  let user = id ? await accounts.userById(env, id) : null;
  if (!user) { id = (await accounts.idOfName(env, m[1])) ?? 0; user = id ? await accounts.userById(env, id) : null; }
  if (!user || (accounts.banOf(user) && !accounts.isStaff(me))) return json(404, { error: "No player with that name." });

  const slowed = await check(c, "that", [["soft", `profile-view:${me.id}`, 90, 60]], { me });
  if (slowed) return slowed;
  const avatar = await avatarOf(env, user.id);
  if (m[2]) {
    try { return json(200, await scene(env, avatar)); } catch (error) { return json(500, { error: error.message }); }
  }
  const spec = await specOf(env, avatar);
  const items = await itemsByIds(env, spec.assets.map((a) => a.id));
  const wearing = spec.assets.map((a) => ({ id: a.id, name: items.get(a.id)?.name ?? `Item ${a.id}`, type: WEARABLE_NAMES[a.assetTypeId] ?? "Item", assetTypeId: a.assetTypeId,
    thumb: items.get(a.id)?.has_thumb ? `/api/thumb/${a.id}` : null }));
  const where = (await all(env, "SELECT place_id FROM online WHERE user_id = ? AND updated > ?", user.id, Date.now() - 15 * 60e3))[0];
  const self = me.id === user.id;
  const showFriends = self || user.friendsPublic !== false;
  const social = await withFriends(c, [me.id, user.id], (friends) => ({
    relation: self ? "Self" : friends.status(me.id, user.id), count: friends.count(user.id), friends: showFriends ? friends.listFor(user.id) : null
  }));
  if (social instanceof Response) return social;
  return json(200, {
    user: accounts.publicUser(user), profile: { ...profileOf(user), created: user.created ?? null,
      // Free use is shown to every signed-in account, but only for an account that still may have it (18 and over).
      freeUse: user.freeUse === true && canFreeUse(user),
      // The preference only on an adult's profile (as on the name tag: server/gameserver/profile-rules.mjs tagOf).
      preference: tagOf(user).preference }, thumbs: user.thumbs ?? null, wearing,
    presence: { online: Boolean(where), placeId: where?.place_id ?? null },
    relation: social.relation, friendCount: showFriends ? social.count : null, friends: social.friends
  });
}
