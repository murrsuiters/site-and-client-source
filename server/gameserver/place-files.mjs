// Which file a place id is (3.7), for the main process (game info) and the
// game servers (gameserver/game-host.mjs). 1818 is Crossroads, or
// PLACE_FILE=<path> (tests):
//   PLACE_FILE=tools/capture/test-place/PrivateServerTest.rbxlx npm start
// Other ids come from places/places.json ({ "<placeId>": "<file in places/>" },
// written by tools/places/fetch-place.mjs) or a file named places/<placeId>.rbxl(x).
// Open one with /?placeId=<id>.
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PLACES = join(ROOT, "vendor", "places");
const LOCAL_PLACES = join(ROOT, "places");

/** The place file of placeId, or null. */
export async function placeFileFor(placeId) {
  const PLACE_FILE = process.env.PLACE_FILE ? resolve(ROOT, process.env.PLACE_FILE) : null;
  if (placeId === 1818) return PLACE_FILE ?? join(PLACES, "Crossroads.rbxl");
  // The capture test place: tools, pads, remotes, and a row of all 16 materials.
  if (placeId === 9000100) return join(ROOT, "tools", "capture", "test-place", "PrivateServerTest.rbxlx");
  try {
    const registry = JSON.parse(await readFile(join(LOCAL_PLACES, "places.json"), "utf8"));
    const file = registry[String(placeId)];
    if (file) return resolve(LOCAL_PLACES, file.file ?? file);
  } catch {}
  for (const ext of [".rbxl", ".rbxlx"]) {
    const file = join(LOCAL_PLACES, `${placeId}${ext}`);
    try { if ((await stat(file)).isFile()) return file; } catch {}
  }
  return null;
}
