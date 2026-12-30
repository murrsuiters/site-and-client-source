// Installs a place file as a game on this PC.
//
//   node tools/places/add-place.mjs <file.rbxl|.rbxlx> [--id <placeId>] [--only] [--site "<name>"] [--adult]
//
// Copies the file into places/, adds it to places/places.json (its place id
// is --id, or the next free one from 9000010) and, with --only, makes it
// the only game the site lists (places/public.json). Start "Host Online"
// afterwards: it gets the assets the game server needs from the site and
// prepares the listed games. With --site "<name>" the file is also put on the
// public site (website/site.json, with this PC's host key), as the admin
// panel's upload does: every PC that hosts gets it from there. --site with
// --only also hides this PC's other games on the site's Games page. --adult
// makes it an 18+ game on the site from the start (verified adults only:
// website/src/age.js), marked before it is listed.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLACES = join(ROOT, "places");
const args = process.argv.slice(2);
const only = args.includes("--only");
const adult = args.includes("--adult");
const idAt = args.indexOf("--id");
const wantedId = idAt >= 0 ? Number(args[idAt + 1]) : null;
const siteAt = args.indexOf("--site");
const siteName = siteAt >= 0 ? args[siteAt + 1] : null;
const file = args.find((a, i) => !a.startsWith("--") && !(idAt >= 0 && i === idAt + 1) && !(siteAt >= 0 && i === siteAt + 1));
if (!file || !/\.rbxlx?$/i.test(file) || !existsSync(resolve(file))) {
  console.log('usage: node tools/places/add-place.mjs <file.rbxl|.rbxlx> [--id <placeId>] [--only] [--site "<name>"] [--adult]');
  process.exit(1);
}
mkdirSync(PLACES, { recursive: true });
const registryFile = join(PLACES, "places.json");
const registry = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile, "utf8")) : {};
const name = basename(file);
let id = wantedId ?? Number(Object.entries(registry).find(([, f]) => f === name)?.[0]);
if (!id) { id = 9000010; while (registry[id]) id++; }
if (resolve(file) !== resolve(join(PLACES, name))) copyFileSync(resolve(file), join(PLACES, name));
registry[id] = name;
writeFileSync(registryFile, JSON.stringify(registry, null, 1));
console.log(`${name} is place ${id} (http://localhost:8080/play/${id})`);
if (only) {
  writeFileSync(join(PLACES, "public.json"), JSON.stringify([id]));
  console.log("it is now the only game the site lists (places/public.json; delete that file to list every game)");
}
if (siteName) {
  const site = (process.env.PUBLIC_ORIGIN || JSON.parse(readFileSync(join(ROOT, "..", "website", "site.json"), "utf8")).url).replace(/\/+$/, "");
  const key = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt"), "utf8").trim();
  const data = readFileSync(join(PLACES, name));
  console.log(`sending ${(data.length / 1e6).toFixed(1)} MB to ${site} ...`);
  const query = new URLSearchParams({ name: siteName, genre: process.env.PLACE_GENRE || "Game", max: process.env.PLACE_MAX || "12", ...(adult ? { adult: "1" } : {}) });
  const response = await fetch(`${site}/__host/place/${id}?${query}`, { method: "PUT", headers: { "X-Reggie-Key": key, "Content-Type": "application/octet-stream" }, body: data });
  const answer = await response.json().catch(() => ({}));
  console.log(response.ok ? `"${siteName}" is on the site as place ${id}${adult ? " (18+: verified adults only)" : ""}` : `the site refused it: ${answer.error ?? `HTTP ${response.status}`}`);
  if (!response.ok) process.exitCode = 1;
  else if (only) {
    // The site lists this game alone: the PC's other games are hidden there (the admin panel can list them again).
    const others = [...new Set([1818, 9000001, 9000002, 9000003, 9000004, 9000100, ...Object.keys(registry).map(Number)])].filter((n) => n !== id);
    const hide = await fetch(`${site}/__host/hidden`, { method: "POST", headers: { "X-Reggie-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ placeIds: others }) });
    console.log(hide.ok ? "the site hides this PC's other games" : `could not hide the other games on the site (HTTP ${hide.status})`);
  }
}
