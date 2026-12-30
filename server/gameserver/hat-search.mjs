// The avatar page's hat search: Roblox's own public item search, for hats and
// other accessories (needs no login). Used by the site (website/src/portal.js)
// and this PC's portal (gameserver/portal.mjs).
const ACCESSORIES = new Map([[8, "Hat"], [41, "Hair"], [42, "Face Accessory"], [43, "Neck"], [44, "Shoulder"], [45, "Front"], [46, "Back"], [47, "Waist"]]);
const HEADERS = { "User-Agent": "Roblox/WinInet" };
// Answers are kept a while: Roblox allows few searches per address, and everyone here shares ours.
const KEEP_MS = 10 * 60e3, KEEP = 300;
const kept = new Map();

const getJson = async (url) => {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return response.json();
};

/** One page of results: { items: [{ id, name, creator, type, assetTypeId, thumb }], next } or { status, error }. */
export async function searchHats(query, cursor = "") {
  const q = String(query ?? "").replace(/\s+/g, " ").trim().slice(0, 50);
  const page = /^[\w=+/.-]{1,300}$/.test(cursor ?? "") ? cursor : "";
  if (q.length < 2) return { items: [], next: null };
  const key = `${q.toLowerCase()}\n${page}`, now = Date.now();
  const before = kept.get(key);
  if (before && before.until > now) return before.answer;
  let found;
  try {
    const params = new URLSearchParams({ Category: "11", Limit: "30", IncludeNotForSale: "true", Keyword: q, ...(page ? { Cursor: page } : {}) });
    found = await getJson(`https://catalog.roblox.com/v1/search/items/details?${params}`);
  } catch (error) {
    return error.status === 429 ? { status: 503, error: "Roblox is limiting searches right now. Try again in a minute." }
      : { status: 502, error: "Could not search Roblox. Try again in a moment." };
  }
  const items = (found.data ?? []).filter((i) => i.itemType === "Asset" && ACCESSORIES.has(i.assetType) && Number.isSafeInteger(i.id))
    .map((i) => ({ id: i.id, name: String(i.name ?? `Item ${i.id}`).slice(0, 100), creator: String(i.creatorName ?? ""), type: ACCESSORIES.get(i.assetType), assetTypeId: i.assetType, thumb: null }));
  let pictures = true;
  if (items.length) {
    try {
      const { data } = await getJson(`https://thumbnails.roblox.com/v1/assets?assetIds=${items.map((i) => i.id).join(",")}&size=150x150&format=Png`);
      const urls = new Map((data ?? []).filter((t) => t.state === "Completed").map((t) => [t.targetId, t.imageUrl]));
      for (const item of items) {
        const name = /^https:\/\/tr\.rbxcdn\.com\/(180DAY-[0-9a-f]{32})\/150\/150\/(\w+)\/Png\/noFilter$/.exec(urls.get(item.id) ?? "");
        if (name) item.thumb = `/api/avatar/hat-picture/${name[1]}/${name[2]}`;
      }
    } catch { pictures = false; } // (results without pictures are still results, but not worth keeping)
  }
  const answer = { items, next: found.nextPageCursor || null };
  if (pictures) {
    if (kept.size >= KEEP) kept.delete(kept.keys().next().value);
    kept.set(key, { answer, until: now + KEEP_MS });
  }
  return answer;
}

/** A result's picture, through the site (some networks block Roblox's own hosts): its Roblox address, or null. */
export function hatPictureUrl(path) {
  const m = /^\/api\/avatar\/hat-picture\/(180DAY-[0-9a-f]{32})\/(\w{1,30})$/.exec(path);
  return m && `https://tr.rbxcdn.com/${m[1]}/150/150/${m[2]}/Png/noFilter`;
}
