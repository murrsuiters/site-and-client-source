// Tells the public site which assets a game uses (POST /__host/place-assets).
// The site keeps an asset's files from anyone who hasn't passed the age check
// while the asset belongs to a game marked 18+ and to no open game
// (website/src/age.js, host.js rebuildAdultAssets). Marking a game 18+, or
// taking the mark off (Admin → Places), closes or opens its assets at once;
// nothing else to run. Run this once per game, and again after its assets
// change.
//
//   node tools/places/place-assets.mjs <place.rbxl | placeId> [--place <placeId>] [--apply] [--adult] [--upload]
//   node tools/places/place-assets.mjs --ids <ids.json> --place <placeId> [...]
//
// Ids: everything the place file refers to (rbxassetid://, ?id=, require(),
// *Id properties), and what the models among them refer to, two levels deep,
// from this PC's asset store (assets/). Without --apply it only says what it
// would do.
//   --place <id>   the game's place id (not needed when the place id is given)
//   --adult        also marks the game 18+ on the site first (a game the
//                  site doesn't list yet can be marked too)
//   --upload       also puts this game's assets on the site, and only these,
//                  not the rest of assets/: the list first (an 18+ game's
//                  assets are closed from then on), their index rows, the
//                  list again (now the site knows their files), a minute's
//                  wait, then the files
//   --save <file>  writes the ids found (for --ids next time: no need to read
//                  a big place again)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../../gameserver/rbx-binary.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const apply = flag("--apply"), upload = flag("--upload"), adult = flag("--adult");
const taken = new Set(["--ids", "--save", "--place"].map((n) => args.indexOf(n)).filter((i) => i >= 0).map((i) => i + 1));
const target = args.find((a, i) => !a.startsWith("--") && !taken.has(i));
const usage = () => { console.log("usage: node tools/places/place-assets.mjs <place.rbxl | placeId> [--place <placeId>] [--apply] [--adult] [--upload]   (or --ids <ids.json> --place <placeId>)"); process.exit(2); };
if (!target && !value("--ids")) usage();
if ((upload || adult) && !apply) { console.log("--upload and --adult need --apply"); process.exit(2); }

const registry = existsSync(join(ROOT, "places", "places.json")) ? JSON.parse(readFileSync(join(ROOT, "places", "places.json"), "utf8")) : {};
let placeId = Number(value("--place")) || (/^\d+$/.test(target ?? "") ? Number(target) : null);
if (!placeId && target) placeId = Number(Object.entries(registry).find(([, file]) => file === basename(target))?.[0]) || null;
if (!placeId) { console.log("which game? give --place <placeId>"); process.exit(2); }

const PATTERNS = [/rbxassetid:\/\/(\d{3,})/gi, /[?&]id=(\d{3,})/gi, /require\(\s*(\d{3,})\s*\)/g, /rbxthumb:\/\/type=Asset&id=(\d{3,})/gi];
const ID_PROPERTY = /^(MeshId|TextureI[dD]|SoundId|AnimationId|Image|Texture|Graphic|Skybox(Bk|Dn|Ft|Lf|Rt|Up)|LinkedSource|ShirtTemplate|PantsTemplate|Face|Head|Torso|LeftArm|RightArm|LeftLeg|RightLeg)$/;
function idsIn(roots, out) {
  const seen = new Set();
  const walk = (e) => {
    if (!e || seen.has(e)) return;
    seen.add(e);
    for (const [key, property] of Object.entries(e.Properties ?? {})) {
      const v = property?.value;
      const text = typeof v === "string" ? v : typeof v?.uri === "string" ? v.uri : null;
      if (!text || text.length > 5_000_000) continue;
      for (const pattern of PATTERNS) for (const m of text.matchAll(pattern)) out.add(m[1]);
      if (ID_PROPERTY.test(key) && /^\d{3,}$/.test(text.trim())) out.add(text.trim());
    }
    for (const child of e.Children ?? []) walk(child);
  };
  roots.forEach(walk);
}

const ids = new Set();
if (value("--ids")) {
  for (const id of JSON.parse(readFileSync(resolve(value("--ids")), "utf8"))) ids.add(String(id));
} else {
  const file = /^\d+$/.test(target) ? (registry[target] ? join(ROOT, "places", registry[target]) : null) : resolve(target);
  if (!file || !existsSync(file)) { console.log(`no place file for ${target} (places/places.json)`); process.exit(1); }
  console.log(`reading ${file} ...`);
  idsIn(parse(readFileSync(file)).result.filter((e) => !e.Parent), ids);
}
// What the models among them refer to (accessories, packages, modules), from the local store.
const index = existsSync(join(ROOT, "assets", "index.json")) ? JSON.parse(readFileSync(join(ROOT, "assets", "index.json"), "utf8")) : { ids: {} };
let level = [...ids];
for (let depth = 0; depth < 2 && level.length; depth++) {
  const next = [];
  for (const id of level) {
    const entry = index.ids?.[id];
    const blob = entry && join(ROOT, "assets", "blobs", entry.hash);
    if (!blob || !existsSync(blob) || !readFileSync(blob).subarray(0, 8).toString("latin1").startsWith("<roblox")) continue;
    const found = new Set();
    try { idsIn(parse(readFileSync(blob)).result.filter((e) => !e.Parent), found); } catch { continue; }
    for (const f of found) if (!ids.has(f)) { ids.add(f); next.push(f); }
  }
  level = next;
}
console.log(`place ${placeId}: ${ids.size} asset ids`);
if (value("--save")) { writeFileSync(resolve(value("--save")), JSON.stringify([...ids])); console.log(`saved to ${value("--save")}`); }

const site = (process.env.PUBLIC_ORIGIN || JSON.parse(readFileSync(join(ROOT, "..", "website", "site.json"), "utf8")).url).replace(/\/+$/, "");
const key = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt"), "utf8").trim();
async function call(path, body, type = "application/json") {
  const response = await fetch(site + path, { method: type === "application/json" ? "POST" : "PUT", headers: { "Content-Type": type, "X-Reggie-Key": key },
    body: type === "application/json" ? JSON.stringify(body) : body, signal: AbortSignal.timeout(300_000) });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path}: ${answer.error ?? `HTTP ${response.status}`}`);
  return answer;
}
const list = [...ids].map(Number);
const said = (a) => `${a.adult ? "18+" : "open to everyone"}; ${a.ids} ids${a.removedBefore ? `, ${a.removedBefore} of them taken off the site by an earlier purge (they come back)` : ""}`;
const gateLine = (g) => g ? `18+ only now, over all 18+ games: ${g.ids} ids and ${g.files} files (left open: ${g.sharedWithOpenGames} also in open games, ${g.usedBySite} the site uses itself)` : "";

if (!apply) {
  const a = await call("/__host/place-assets", { placeId, ids: list, dryRun: true });
  console.log(`would register place ${placeId} (${said(a)}); run again with --apply`);
  process.exit(0);
}
if (adult) { await call("/__host/place", { placeId, adult: true }); console.log(`place ${placeId} marked 18+`); }
let a = await call("/__host/place-assets", { placeId, ids: list, dryRun: false });
console.log(`registered place ${placeId} (${said(a)}). ${gateLine(a.gate)}`);
if (upload) {
  const rows = {}, reps = {};
  for (const id of ids) {
    if (index.ids?.[id]) rows[id] = index.ids[id];
    if (index.reps?.[id]) reps[id] = index.reps[id];
  }
  const missing = (await call("/__host/assets", { ids: rows, hashes: {}, reps })).missing ?? [];
  console.log(`${Object.keys(rows).length} of the ids are in assets/ here; the site lacks ${missing.length} of their files`);
  a = await call("/__host/place-assets", { placeId, ids: list, dryRun: false });
  console.log(gateLine(a.gate));
  const todo = missing.filter((hash) => existsSync(join(ROOT, "assets", "blobs", hash)));
  if (todo.length && a.adult) { console.log("waiting a minute for every copy of the site to know which files are 18+ ..."); await new Promise((r) => setTimeout(r, 65_000)); }
  let done = 0, failed = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (todo.length) {
      const hash = todo.shift();
      // One file the site refuses (or a hiccup) must not stop the other thousands: try twice, then count it as failed.
      let sent = false;
      for (let attempt = 0; attempt < 2 && !sent; attempt++) {
        try { await call(`/__host/blob/${hash}`, readFileSync(join(ROOT, "assets", "blobs", hash)), "application/octet-stream"); sent = true; } catch { /* retry */ }
      }
      if (!sent) failed++;
      if (++done % 200 === 0) console.log(`  ${done} files sent`);
    }
  }));
  console.log(`files sent: ${done - failed}${failed ? `, ${failed} refused by the site` : ""}`);
}
