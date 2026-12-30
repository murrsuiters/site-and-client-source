// Publishes PrivateServerTest.rbxlx to an experience you own with Roblox Open
// Cloud (Place Publishing API: universe-places, write).
//   node tools/capture/test-place/publish.mjs <universeId> <placeId> [--saved]
// --saved saves a version without publishing it live.
// The API key is never read here: this environment's network secret for
// apis.roblox.com adds the x-api-key header to the request. For a local run
// elsewhere, set ROBLOX_API_KEY in your own shell instead.
import { readFileSync } from "node:fs";

const [universeId, placeId] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!/^\d+$/.test(universeId ?? "") || !/^\d+$/.test(placeId ?? "")) {
  console.log("usage: node tools/capture/test-place/publish.mjs <universeId> <placeId> [--saved]");
  process.exit(1);
}
const versionType = process.argv.includes("--saved") ? "Saved" : "Published";
const body = readFileSync(new URL("./PrivateServerTest.rbxlx", import.meta.url));
const headers = { "Content-Type": "application/xml" };
if (process.env.ROBLOX_API_KEY) headers["x-api-key"] = process.env.ROBLOX_API_KEY;
const url = `https://apis.roblox.com/universes/v1/${universeId}/places/${placeId}/versions?versionType=${versionType}`;
const response = await fetch(url, { method: "POST", headers, body });
const text = await response.text();
console.log(`HTTP ${response.status}: ${text.slice(0, 300)}`);
process.exit(response.ok ? 0 : 1);
