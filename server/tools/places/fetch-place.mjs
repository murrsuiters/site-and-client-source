// Downloads test places from the public "Biggest Uncopylocked Roblox Games
// Library" (github.com/KH0DIN/Biggest_Uncopylocked_Roblox_Games_Library) into
// places/ (gitignored: third-party games are not committed here), and
// registers each under a local place id in places/places.json (3.7).
//   node tools/places/fetch-place.mjs [name ...]     (default: mansion)
// Then start the server and open http://localhost:8080/?placeId=<id>.
// The ids are local (the library doesn't record the games' Roblox ids).
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";

const BASE = "https://raw.githubusercontent.com/KH0DIN/Biggest_Uncopylocked_Roblox_Games_Library/main/";
const PLACES = {
  mansion: { id: 9000001, path: "2014/InfinitePears - Mansion Tycoon.rbxl" },
  obby: { id: 9000002, path: "2017/Florianne10 - Run Fast To Win.rbxl" },
  retail: { id: 9000003, path: "2015/Haggie125 - Retail Tycoon.rbxl" },
  mm2: { id: 9000004, path: "2014/Nikilis - Murder Mystery 2.rbxl" }
};
const dir = new URL("../../places/", import.meta.url);
mkdirSync(dir, { recursive: true });
for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ["mansion"]) {
  const place = PLACES[name];
  if (!place) { console.log(`unknown place ${name} (known: ${Object.keys(PLACES).join(", ")})`); process.exitCode = 1; continue; }
  const path = place.path;
  const fileName = path.split("/").pop();
  const file = new URL(fileName, dir);
  const registryFile = new URL("places.json", dir);
  const register = () => {
    let registry = {};
    try { registry = JSON.parse(readFileSync(registryFile, "utf8")); } catch {}
    registry[place.id] = fileName;
    writeFileSync(registryFile, JSON.stringify(registry, null, 1) + "\n");
    console.log(`  place id ${place.id}: http://localhost:8080/?placeId=${place.id}`);
  };
  if (existsSync(file)) { console.log(`have places/${fileName}`); register(); continue; }
  const response = await fetch(BASE + path.split("/").map(encodeURIComponent).join("/"));
  if (!response.ok) { console.log(`${name}: HTTP ${response.status}`); process.exitCode = 1; continue; }
  const bytes = Buffer.from(await response.arrayBuffer());
  writeFileSync(file, bytes);
  console.log(`saved places/${fileName} (${bytes.length} bytes)`);
  register();
}
