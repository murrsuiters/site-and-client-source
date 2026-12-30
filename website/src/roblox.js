// Roblox's web APIs as the game client calls them, on the public site: the
// same answers server.mjs gives on the host's PC (fixtures from
// server/gameserver/fixtures, players and items from D1, files from R2).
import APP_POLICY from "../../server/gameserver/fixtures/app-policy.json";
import PLAYER_POLICY from "../../server/gameserver/fixtures/player-policy-client.json";
import VOICE from "../../server/gameserver/fixtures/voice-settings.json";
import EXPERIMENTATION from "../../server/gameserver/fixtures/experimentation.json";
import STOCK_ANSWERS from "../../server/gameserver/fixtures/stock-answers.json";
import { accountFor, namesOfMany, usersByIds } from "./accounts.js";
import { adultAssets, assetsBatch, blobById, blobResponse } from "./assets.js";
import { isAdult } from "./age.js";
import { fromHostPC } from "./host.js";
import { all, first, getState } from "./db.js";
import { bodyJson, bytes, json, text } from "./http.js";
import { itemById, outfitSpec } from "./portal.js";

const BRAND = {
  name: "Reggie's Client", creator: "reggie", icon: "/branding/logo-192.png", background: "/branding/thumbnail.png",
  engineImage: "https://tr.rbxcdn.com/180DAY-local-brand/768/432/Image/Png/noFilter"
};
const STOCK = Object.entries(STOCK_ANSWERS).map(([pattern, body]) => [new RegExp(pattern), body]);
const PLAYER_THUMB_TYPES = { AvatarHeadShot: "headshot", AvatarBust: "headshot", Avatar: "avatar", AvatarThumbnail: "avatar" };
const ROBLOX_CREATOR = { id: 1, name: "Roblox", type: "User", hasVerifiedBadge: true };

async function playerThumbUrls(env, ids, kind) {
  const versions = new Map();
  for (const [id, u] of await usersByIds(env, ids)) versions.set(id, u.thumbs);
  const size = kind === "headshot" ? "150/150/AvatarHeadshot" : "150/150/Avatar";
  return (id) => `https://tr.rbxcdn.com/180DAY-local-${kind}-${Number(id) || 0}-${versions.get(Number(id)) ?? "0"}/${size}/Png/noFilter`;
}

async function itemInfo(env, id) {
  const asset = await first(env, "SELECT type FROM assets WHERE id = ?", Number(id));
  const item = await itemById(env, id);
  if (!asset && !item) return null;
  return { name: item?.name ?? `Item ${id}`, creator: item?.creator || "Roblox", description: item?.description ?? "", assetTypeId: item?.asset_type ?? asset?.type ?? 0, hasThumb: Boolean(item?.has_thumb) };
}
const unknownItem = (id) => ({ name: `Item ${id}`, creator: "Roblox", description: "", assetTypeId: 0 });

/** avatar.roblox.com's avatar-fetch for a player (server.mjs avatarFetch). */
async function avatarFetch(env, userId) {
  const outfit = await outfitSpec(env, userId);
  const colors = { headColor3: "f8f8f8", torsoColor3: "f8f8f8", leftArmColor3: "f8f8f8", rightArmColor3: "f8f8f8", leftLegColor3: "f8f8f8", rightLegColor3: "f8f8f8", ...outfit.bodyColor3s };
  const assets = (outfit.assets ?? []).filter((a) => Number(a.id) && Number(a.assetTypeId));
  return {
    resolvedAvatarType: "R6", equippedGearVersionIds: [], backpackGearVersionIds: [],
    assetAndAssetTypeIds: assets.map((a) => ({ assetId: Number(a.id), assetTypeId: Number(a.assetTypeId) })),
    assets: assets.map((a) => ({ id: Number(a.id), name: a.name ?? String(a.id), assetType: { id: Number(a.assetTypeId), name: "" }, currentVersionId: 0, ...(a.meta ? { meta: { version: 1, ...a.meta } } : {}) })),
    animationAssetIds: {},
    bodyColor3s: Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, String(v).replace(/^#/, "").toUpperCase()])),
    scales: { height: 1, width: 1, head: 1, depth: 1, proportion: 0, bodyType: 0 }, emotes: []
  };
}

async function namesFor(env, userId) {
  const names = (await namesOfMany(env, [userId])).get(Number(userId));
  const name = names?.name ?? `Player${userId}`;
  return { name, displayName: names?.displayName ?? name };
}

export async function handle(c) {
  const { path, method, env, url } = c;
  // ---- platform policies and fixed answers -------------------------------------------
  if (path === "/guac-v2/v1/bundles/app-policy") return json(200, APP_POLICY);
  if (path === "/player-policy-service/v1/player-policy-client") return json(200, PLAYER_POLICY);
  if (path === "/v1/settings" || path === "/voice/v1/settings") return json(200, VOICE);
  if (path === "/access-management/v1/feature-access") {
    const names = (url.searchParams.get("featureNames") ?? "").split(",").filter(Boolean);
    return json(200, { features: names.map((featureName) => ({ featureName, access: /^CurrentUserRequires|Restrict/i.test(featureName) ? "Denied" : "Granted",
      recourse: null, recourses: null, v2Recourses: null, shouldPrompt: false })) });
  }
  if (/^\/product-experimentation-platform\/v1\/projects\/\d+\/values$/.test(path) && method === "POST") {
    const wanted = (await bodyJson(c.request)).layers ?? {};
    const { meta, layers } = EXPERIMENTATION;
    const answer = {};
    for (const [name, unit] of Object.entries(wanted)) {
      const unitValue = Number(Object.values(unit ?? {})[0]) || 1;
      answer[name] = layers[name] ? { ...layers[name], primaryUnitValue: unitValue }
        : { experimentName: null, isAudienceSpecified: false, isAudienceMember: null, segment: 0, experimentVariant: null, reassignedExperimentVariant: null,
          parameters: {}, primaryUnit: Object.keys(unit ?? {})[0] ?? "userid", primaryUnitValue: unitValue, holdoutGroupExperimentName: null };
    }
    return json(200, { layers: answer, ...meta, userAgent: c.request.headers.get("User-Agent") ?? "" });
  }
  for (const [pattern, body] of STOCK) if (pattern.test(path)) return json(200, body);
  if (path === "/player-hydration-service/v1/players/signed") {
    const me = await accountFor(c);
    return json(200, { playerInfo: { lastPerformed: String(Date.now()), userId: String(me?.id ?? 1), ageBracket: "Age18OrOver", gender: "Unknown",
      platform: "Computer", os: "Windows", isOriginalUser: true, originalAccountCreationTimestampMs: "1700000000000" }, signature: "" });
  }
  if (path === "/pe" && method === "GET") return text(202, "");
  if (method === "POST" && (/^\/(client|timespent)\/pbe$/.test(path) || path === "/experience-signals-ingest/public/v1/events/single"
    || /^\/v1\.\d\/(Counters|SequenceStatistics)\//.test(path) || path === "/v1/traces")) return text(200, "");

  // ---- avatars and items (Examine Avatar, profiles) -----------------------------------
  if (/^\/(v[12]\/avatar\/)?avatar-fetch\/?$/.test(path) || /^\/v1\/avatar-fetch\/?$/.test(path)) return json(200, await avatarFetch(env, Number(url.searchParams.get("userId"))));
  if (path === "/look-api/v1/looks/purchase-details" && method === "POST") {
    const body = await bodyJson(c.request);
    const items = [];
    for (const a of (Array.isArray(body.assets) ? body.assets : []).filter((a) => Number(a?.id)).slice(0, 60)) {
      const info = (await itemInfo(env, a.id)) ?? unknownItem(a.id);
      items.push({ itemType: "Asset", id: Number(a.id), name: info.name, description: info.description, assetType: info.assetTypeId, priceInRobux: null, productId: 0,
        collectibleItemId: null, quantityOwned: 0, isPurchasable: false, noPriceStatus: "OffSale", creator: { ...ROBLOX_CREATOR, name: info.creator }, itemRestrictions: [], ...(a.meta ? { meta: a.meta } : {}) });
    }
    return json(200, { look: { lookId: "0", lookType: "Avatar", name: "", items, totalPrice: 0, totalValue: 0 } });
  }
  const details = async (id) => {
    const info = (await itemInfo(env, id)) ?? unknownItem(id);
    return { id: Number(id), itemType: "Asset", assetType: info.assetTypeId, name: info.name, description: info.description, productId: 0, itemStatus: [], itemRestrictions: [],
      creatorHasVerifiedBadge: true, creatorType: "User", creatorTargetId: 1, creatorName: info.creator, price: null, priceStatus: "Off Sale", isPurchasable: false, isOffSale: true,
      hasResellers: false, favoriteCount: 0, offSaleDeadline: null, collectibleItemId: null, totalQuantity: null, saleLocationType: "NotApplicable",
      unitsAvailableForConsumption: 0, lowestResalePrice: null, timedOptions: null };
  };
  if (path === "/v1/catalog/items/details" && method === "POST") {
    const items = ((await bodyJson(c.request)).items ?? []).filter((i) => Number(i?.id) && [1, "Asset"].includes(i.itemType ?? 1)).slice(0, 60);
    return json(200, { data: await Promise.all(items.map((i) => details(i.id))) });
  }
  let m;
  if ((m = /^\/v1\/catalog\/items\/(\d+)\/details$/.exec(path))) return json(200, await details(m[1]));
  if (path === "/user-profile-api/v1/user/profiles/get-profiles" && method === "POST") {
    const body = await bodyJson(c.request);
    if (body.includePlatformProfile) return json(200, { profileDetails: [], errors: [] });
    const ids = (body.userIds ?? []).map(Number);
    const names = await namesOfMany(env, ids);
    return json(200, { errors: [], profileDetails: ids.map((userId) => {
      const name = names.get(userId)?.name ?? (userId === 1 ? "local" : `Player${userId}`);
      // Verified accounts: the check mark (Roblox's own character, U+E000) is part of the name
      // the game shows, because this client's player list doesn't draw one from isVerified.
      const displayName = `${names.get(userId)?.displayName ?? name}${names.get(userId)?.verified ? " \uE000" : ""}`;
      return { userId, names: { alias: null, username: name, displayName, contactName: null, combinedName: displayName, inExperienceCombinedName: displayName }, isVerified: Boolean(names.get(userId)?.verified), hasRobloxSubscription: false };
    }) });
  }
  if (path === "/profile-platform-api/v1/profiles/get" && method === "POST") {
    const body = await bodyJson(c.request);
    const userId = Number(body.profileId);
    if (body.profileType !== "User" || !userId) return json(400, { errors: [{ code: 0, message: "Only player profiles are here." }] });
    const { name: username, displayName } = await namesFor(env, userId);
    const viewer = (await accountFor(c))?.id ?? null;
    const friends = (await getState(env, "friends", { friends: {}, requests: [] })).value;
    const listOf = (id) => friends.friends?.[String(id)] ?? [];
    const relation = !viewer || viewer === userId ? "None" : listOf(viewer).includes(userId) ? "Friends"
      : friends.requests?.some((r) => r.from === viewer && r.to === userId) ? "RequestSent"
      : friends.requests?.some((r) => r.from === userId && r.to === viewer) ? "RequestReceived" : "None";
    const wearing = (await avatarFetch(env, userId)).assetAndAssetTypeIds;
    const every = {
      UserProfileHeader: { userId, isPremium: false, isVerified: Boolean((await namesOfMany(env, [userId])).get(userId)?.verified), isRobloxAdmin: false,
        counts: { friendsCount: listOf(userId).length, followersCount: 0, followingsCount: 0, mutualFriendsCount: 0, isFriendsCountEnabled: true, isFollowersCountEnabled: false, isFollowingsCountEnabled: false, isMutualFriendsCountEnabled: false },
        names: { primaryName: displayName, username, displayName }, school: null, contextualInformation: { context: "None" }, editName: null,
        viewerRelationship: { friendshipStatus: relation, trustedFriendStatus: "NotEligible" } },
      Actions: { buttons: viewer && viewer !== userId && relation === "None" ? [{ type: "AddFriend" }] : [], contextual: [] },
      CurrentlyWearing: { assets: wearing.map((a) => ({ assetId: a.assetId, itemType: "Asset" })) }
    };
    const wanted = (Array.isArray(body.components) ? body.components : []).map((x) => x?.component).filter((name) => every[name]);
    const ordering = wanted.length ? wanted : Object.keys(every);
    return json(200, { profileType: "User", profileId: String(userId), componentOrdering: ordering, components: Object.fromEntries(ordering.map((n) => [n, every[n]])),
      onlyEssentialComponents: body.onlyEssentialComponents ?? null, gracefulDegradationEnabled: false });
  }
  if ((m = /^\/v1\/users\/(\d+)\/currently-wearing$/.exec(path))) return json(200, { assetIds: (await avatarFetch(env, Number(m[1]))).assetAndAssetTypeIds.map((a) => a.assetId) });
  if (path === "/v1/users/authenticated") {
    const me = await accountFor(c);
    return json(200, me ? { id: me.id, name: me.name, displayName: me.display_name || me.name } : { id: 1, name: "local", displayName: "local" });
  }
  if (path === "/v1/locales/user-localization-locus-supported-locales") return json(200, { generalExperience: { locale: "en_us" }, ugc: { locale: "en_us" } });

  // ---- game info and branding ----------------------------------------------------------
  if ((m = /^\/v2\/assets\/(\d+)\/details$/.exec(path))) {
    const item = await itemInfo(env, m[1]);
    const common = { ProductId: 0, IconImageAssetId: 0, Created: "2026-12-01T00:00:00Z", Updated: "2026-12-01T00:00:00Z", PriceInRobux: null, Sales: 0, IsNew: false, IsForSale: false,
      IsPublicDomain: false, IsLimited: false, IsLimitedUnique: false, Remaining: null, MinimumMembershipLevel: 0, ContentRatingTypeId: 0, SaleAvailabilityLocations: null, SaleLocation: null, CollectibleItemId: null };
    if (item) return json(200, { AssetId: Number(m[1]), Name: item.name, Description: item.description, AssetTypeId: item.assetTypeId,
      Creator: { Id: 1, Name: item.creator, CreatorType: "User", CreatorTargetId: 1, HasVerifiedBadge: true }, ...common });
    const places = (await getState(env, "places", [])).value;
    const game = places.find((p) => p.placeId === Number(m[1]))?.name ?? "";
    return json(200, { AssetId: Number(m[1]), Name: BRAND.name, Description: game ? `Playing ${game} on ${BRAND.name}.` : BRAND.name, AssetTypeId: 9,
      Creator: { Id: 1, Name: BRAND.creator, CreatorType: "User", CreatorTargetId: 1, HasVerifiedBadge: false }, ...common });
  }
  if ((m = /^\/universes\/v1\/places\/(\d+)\/universe$/.exec(path))) return json(200, { universeId: Number(m[1]) });
  if (path === "/v1/games/icons") {
    const ids = (url.searchParams.get("universeIds") ?? "").split(",").filter(Boolean);
    return json(200, { data: ids.map((id) => ({ targetId: Number(id), state: "Completed", imageUrl: BRAND.icon, version: "1" })) });
  }
  if (path === "/v1/games/multiget/thumbnails") {
    const ids = (url.searchParams.get("universeIds") ?? "").split(",").filter(Boolean);
    return json(200, { data: ids.map((id) => ({ universeId: Number(id), error: null, thumbnails: [{ targetId: Number(id), state: "Completed", imageUrl: BRAND.background, version: "1" }] })) });
  }
  if (path === "/v1/batch" && method === "POST") {
    let body = [];
    try { body = JSON.parse(await c.request.text()); } catch {}
    const list = Array.isArray(body) ? body : [];
    const headshot = await playerThumbUrls(env, list.map((r) => r.targetId), "headshot");
    const avatar = await playerThumbUrls(env, list.map((r) => r.targetId), "avatar");
    const data = [];
    for (const r of list) {
      const kind = PLAYER_THUMB_TYPES[r.type];
      let imageUrl = BRAND.engineImage;
      if (kind) imageUrl = (kind === "headshot" ? headshot : avatar)(r.targetId);
      else if (/^(Asset|AssetThumbnail)$/.test(r.type) && (await itemInfo(env, r.targetId))?.hasThumb) imageUrl = `https://tr.rbxcdn.com/180DAY-local-asset-${Number(r.targetId)}-0/420/420/Image/Png/noFilter`;
      data.push({ requestId: r.requestId, errorCode: 0, errorMessage: "", targetId: r.targetId, state: "Completed", imageUrl, version: "1" });
    }
    return json(200, { data });
  }
  const userThumbs = { "/v1/users/avatar-headshot": "headshot", "/v1/users/avatar-bust": "headshot", "/v1/users/avatar": "avatar" };
  if (userThumbs[path]) {
    const ids = (url.searchParams.get("userIds") ?? "").split(",").map(Number).filter(Boolean);
    const urlOf = await playerThumbUrls(env, ids, userThumbs[path]);
    return json(200, { data: ids.map((id) => ({ targetId: id, state: "Completed", imageUrl: urlOf(id), version: "1" })) });
  }
  // The new client's pictures (client/experimental/): what its rbxthumb:// addresses and its own menus ask for.
  if (path === "/lite/thumb" && (method === "GET" || method === "HEAD")) {
    const type = url.searchParams.get("type") ?? "", id = Number(url.searchParams.get("id")) || 0, kind = PLAYER_THUMB_TYPES[type], keep = { "Cache-Control": "max-age=600" };
    const object = kind ? await env.FILES.get(`headshots/${id}-${kind}.png`) : /^Asset(Thumbnail)?$/.test(type) ? await env.FILES.get(`thumbs/${id}.png`) : null;
    return object ? bytes(object.body, "image/png", keep) : c.asset(kind ? `/branding/default-${kind}.png` : "/branding/thumbnail.png");
  }
  if (path.startsWith("/tr/180DAY-local-brand/")) return c.asset("/branding/thumbnail.png");
  if ((m = /^\/tr\/180DAY-local-asset-(\d+)-/.exec(path))) {
    const object = await env.FILES.get(`thumbs/${Number(m[1])}.png`);
    return object ? bytes(object.body, "image/png", { "Cache-Control": "max-age=86400" }) : c.asset("/branding/thumbnail.png");
  }
  if ((m = /^\/tr\/180DAY-local-(headshot|avatar)-(\d+)-/.exec(path))) {
    const object = await env.FILES.get(`headshots/${Number(m[2])}-${m[1]}.png`);
    return object ? bytes(object.body, "image/png", { "Cache-Control": "max-age=86400" }) : c.asset(`/branding/default-${m[1]}.png`);
  }

  // ---- asset delivery --------------------------------------------------------------------
  // 18+ games' files (assets.js adultAssets) go only to verified adults and the host's PC.
  const gateFor = async () => {
    const adult = await adultAssets(env);
    if (!adult.any) return { gate: null, adult };
    const allowed = isAdult(await accountFor(c)) || (await fromHostPC(c));
    return { gate: allowed ? null : adult, adult };
  };
  if ((m = /^\/(v[123])\/assets\/batch$/.exec(path)) && method === "POST") {
    let body = null;
    try { body = JSON.parse(await c.request.text()); } catch {}
    return json(200, await assetsBatch(env, body, m[1], (await gateFor()).gate));
  }
  if (path === "/v3/assets/prewarm") return json(200, {});
  if (path.startsWith("/local-asset/")) { const { gate, adult } = await gateFor(); return blobResponse(env, path.slice("/local-asset/".length), gate, adult); }
  if (path.startsWith("/assetdelivery/") || path.startsWith("/asset/") || path.startsWith("/v1/asset")) {
    const id = url.searchParams.get("id") ?? url.searchParams.get("ID");
    const { gate, adult } = await gateFor();
    if (id) return blobById(env, id, gate, adult);
    if (url.searchParams.get("hash")) return blobResponse(env, url.searchParams.get("hash"), gate, adult);
    return text(404, "asset not local");
  }
  return null;
}
