// Avatar import: downloads a Roblox user's avatar (accessories, clothing,
// face, body colours) so the server dresses every character in it.
//
//   node tools/avatar/fetch-avatar.mjs <userId> [--retry]
//
// Writes avatars/<userId>/avatar.json (avatar.roblox.com v1 + v2) and
// avatars/active.json, then downloads the assets with tools/assets/extract.mjs
// (--ids, --deep 2: the accessory models and the meshes and textures inside).
// Most catalog items need a login to download: set ROBLOX_COOKIE to an
// account's .ROBLOSECURITY value on your own machine first (an alt is fine);
// it is passed to the extractor only and never printed. --retry tries again
// the items that failed before. --cookie-clipboard reads the cookie from
// the clipboard instead of ROBLOX_COOKIE. The server reads avatars/active.json at
// start (or AVATAR_USER=<userId>; AVATAR_USER=none turns it off).
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { robloxCookie } from "../assets/cookie.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const userId = process.argv.slice(2).find((a) => /^\d+$/.test(a));
if (!userId) { console.log("usage: node tools/avatar/fetch-avatar.mjs <userId> [--retry]"); process.exit(1); }

// Asset types worn by the R6 rig: T-shirt 2, Hat 8, Shirt 11, Pants 12,
// Head 17, Face 18, body parts 27-31 (their R6 CharacterMesh), accessories
// 41-47 (hair, face, neck, shoulder, front, back, waist).
// Dynamic heads (79) carry an R6 form (head mesh and attachment positions).
// Not imported: animations, layered clothing
// (64-72, needs WrapLayer cages).
const WORN = new Set([2, 8, 11, 12, 17, 18, 27, 28, 29, 30, 31, 41, 42, 43, 44, 45, 46, 47, 79]);

const get = async (url) => {
  const response = await fetch(url, { headers: { "User-Agent": "rblx-private-server" } });
  if (!response.ok) throw new Error(`${url.split("?")[0]}: HTTP ${response.status}`);
  return response.json();
};
const v1 = await get(`https://avatar.roblox.com/v1/users/${userId}/avatar`);
let v2 = {};
try { v2 = await get(`https://avatar.roblox.com/v2/avatar/users/${userId}/avatar`); } catch {}
const worn = (v1.assets ?? []).filter((a) => WORN.has(a.assetType?.id));
const avatar = {
  userId: Number(userId),
  playerAvatarType: v1.playerAvatarType,
  bodyColors: v1.bodyColors,
  bodyColor3s: v2.bodyColor3s ?? null,
  // meta: the user's accessory adjustment (position, rotation in degrees,
  // scale), from the v2 avatar API.
  assets: worn.map((a) => ({ id: a.id, name: a.name, assetTypeId: a.assetType.id,
    meta: (v2.assets ?? []).find((b) => b.id === a.id)?.meta ?? null })),
  skipped: (v1.assets ?? []).filter((a) => !WORN.has(a.assetType?.id)).map((a) => `${a.assetType?.name} ${a.id}`)
};
const dir = join(ROOT, "avatars", userId);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "avatar.json"), JSON.stringify(avatar, null, 1));
writeFileSync(join(ROOT, "avatars", "active.json"), JSON.stringify({ userId: Number(userId) }, null, 1));
console.log(`user ${userId}: ${worn.length} items to wear, ${avatar.skipped.length} skipped (dynamic head, animations, layered clothing)`);
const cookie = robloxCookie();
console.log(cookie ? `using the cookie (${cookie.length} characters)` : "no cookie: catalog items that need a login will fail");

const extract = ["tools/assets/extract.mjs", "--ids", worn.map((a) => a.id).join(","), "--deep", "2"];
if (process.argv.includes("--retry")) extract.push("--retry");
spawnSync(process.execPath, extract, { cwd: ROOT, stdio: "inherit", env: process.env });

// Report per item.
const { readFileSync } = await import("node:fs");
const index = JSON.parse(readFileSync(join(ROOT, "assets", "index.json"), "utf8"));
let ok = 0;
for (const a of avatar.assets) {
  const have = Boolean(index.ids?.[a.id]);
  if (have) ok++;
  console.log(`  ${have ? "ok    " : "FAILED"} ${a.id} ${a.name}${have ? "" : ` (${index.failed?.[a.id] ?? "?"})`}`);
}
console.log(`${ok}/${avatar.assets.length} items downloaded; avatars/active.json now selects user ${userId}`);

// What the server will do with each item.
console.log("\nchecking the items:");
spawnSync(process.execPath, ["tools/avatar/check.mjs"], { cwd: ROOT, stdio: "inherit" });
