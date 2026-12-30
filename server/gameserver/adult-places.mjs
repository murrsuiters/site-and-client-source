// Games for verified adults only (18+), as the public site's admin panel
// marks them (website/src/age.js). The list is places/adult.json
// ([placeId, ...]): website/tools/site-sync.mjs (pullPlaces) writes it at
// start, and the site sends every change (POST /__game/adult, server.mjs).
//
// This PC lets players into those games only when the public site vouches
// that the account passed the age check (its join carries adultOk for that
// place). Joins on the local network or on this PC itself never do, and the
// PC's own portal doesn't list those games.
import { readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "places", "adult.json");

/** The 18+ place ids (a Set); empty when the file is missing or broken. */
export function adultPlaces() {
  try {
    const ids = JSON.parse(readFileSync(FILE, "utf8"));
    return new Set(Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : []);
  } catch {
    return new Set();
  }
}

/** Replaces the list (ids from the site). */
export function setAdultPlaces(ids) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(`${FILE}.tmp`, JSON.stringify(clean));
  renameSync(`${FILE}.tmp`, FILE);
  return new Set(clean);
}

export const ADULT_ONLY_MESSAGE = "This game is for verified adults (18+). Join it on the site after verifying your age in Settings.";
