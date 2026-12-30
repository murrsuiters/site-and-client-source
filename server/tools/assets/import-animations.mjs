// Puts animation files you exported yourself into the asset store (assets/), under their asset ids, so a game that asks for
// that id gets the file. The folder holds the files and a manifest.json: [{ id, name, file }].
//
//   node tools/assets/import-animations.mjs <folder> [--dry]
//
// Each file is checked (a Roblox model file that holds a KeyframeSequence) and stored by its md5 like every other asset
// (assetTypeId 24); the id leaves index.json "failed". Existing entries for the same id are replaced. Run
// place-assets.mjs --upload afterwards to send them to the site.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const folder = process.argv[2];
const dry = process.argv.includes("--dry");
if (!folder) { console.log("usage: node tools/assets/import-animations.mjs <folder> [--dry]"); process.exit(2); }
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const indexFile = join(ROOT, "assets", "index.json");
const index = JSON.parse(readFileSync(indexFile, "utf8"));
const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
let added = 0, replaced = 0, bad = 0;
for (const row of manifest) {
  const file = join(folder, row.file);
  if (!existsSync(file)) { bad++; console.log(`missing file for ${row.id}: ${row.file}`); continue; }
  const bytes = readFileSync(file);
  const text = bytes.subarray(0, 40000).toString("latin1");
  const isModel = text.startsWith("<roblox!") || text.startsWith("<roblox ");
  if (!isModel || !/KeyframeSequence/.test(bytes.toString("latin1"))) { bad++; console.log(`not an animation file: ${row.file}`); continue; }
  const hash = createHash("md5").update(bytes).digest("hex");
  if (!dry) {
    if (!existsSync(join(ROOT, "assets", "blobs", hash))) copyFileSync(file, join(ROOT, "assets", "blobs", hash));
  }
  const key = String(row.id);
  if (index.ids[key]) replaced++; else added++;
  index.ids[key] = { hash, assetTypeId: 24, size: statSync(file).size };
  delete index.failed?.[key];
}
if (!dry) writeFileSync(indexFile, JSON.stringify(index));
console.log(`${added} added, ${replaced} replaced, ${bad} skipped${dry ? " (dry run)" : ""}`);
