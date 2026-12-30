// Plays a game of the site on this PC only, to test it without touching the site's own game servers (Test Locally.bat).
//
//   node tools/local-test.mjs [placeId]        (default 9000021, OHIO)
//
// 0. Installs the latest published update (only the changed files), as Host Online does.
// 1. Gets the site's games and the files their game servers need (as Host Online does at its start: GET requests only).
// 2. Starts server.mjs here on http://localhost:8080, without PUBLIC_ORIGIN: no tunnel, the site isn't told anything
//    (no host registration, presence, logs or saves), and players of the site never reach it. SITE_ASSETS: a file the
//    game asks for that this PC doesn't have yet comes from the site the first time, and stays (server.mjs siteBlob).
// 3. Opens the game in the browser. Game saves stay in this folder (data/), apart from the site's. 18+ games (GOATED) only open to
//    accounts the site vouches for, so they can't be played this way.
//
// Needs cloudflare-host-key.txt in this folder (the same key Host Online uses), Node.js, and Setup.bat run once.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pullAssets, pullPlaces } from "../../website/tools/site-sync.mjs";
import { apply as applyUpdate, stage as stageUpdate } from "./host-update.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 8080);
const place = Number(process.argv[2] || process.env.PLACE || 9000021);
const keyFile = process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt");
const say = (line) => console.log(`[local test] ${line}`);
const fail = (line) => { say(line); process.exit(1); };

if (!existsSync(keyFile)) fail(`cloudflare-host-key.txt is missing: copy it into ${ROOT} (the same file Host Online uses), then run this again.`);
const key = readFileSync(keyFile, "utf8").trim();
const site = (process.env.PUBLIC_SITE || JSON.parse(readFileSync(join(ROOT, "..", "website", "site.json"), "utf8")).url).replace(/\/+$/, "");
const up = () => fetch(`http://localhost:${PORT}/api/state`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
if (await up()) fail(`something already runs on port ${PORT} (a "Private server" window?): close it first, or set PORT=8081.`);

// The latest published update first (what the VPS gets with "reggie update": only the files that changed), so a fix can be tried here
// without a new zip. Anything that fails leaves this version as it is.
try {
  if (await stageUpdate(join(ROOT, ".."), site, key, say)) say(`installed the latest update (${applyUpdate(join(ROOT, ".."), say).length} file(s) changed)`);
} catch (error) { say(`could not get the latest update (${error.message}); going on with this version`); }
say(`getting the games from ${site} ...`);
await pullPlaces(site, key, say);
say("getting the files the game servers need (only what this PC doesn't have yet) ...");
await pullAssets(site, key, say);

// GOATED(ECH) and OHIO run on the Rust game server, as on the site (tools/game-server/reggie-game.exe).
const env = { ...process.env, PORT: String(PORT), SITE_ASSETS: site, HOST_KEY_FILE: keyFile, GAME_PROCESSES: process.env.GAME_PROCESSES ?? "1",
  RUST_PLACES: process.env.RUST_PLACES ?? "1,9000021", PREPARE_PLACES: String(place) };
delete env.PUBLIC_ORIGIN;
say(`starting the game server here (place ${place}); close this window to stop it`);
const server = spawn(process.execPath, ["--max-old-space-size=8192", "--max-semi-space-size=64", "--expose-gc", join(ROOT, "server.mjs")],
  { cwd: ROOT, stdio: "inherit", env });
server.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
for (let i = 0; !(await up()); i++) {
  if (i > 120) fail("the server did not start; look above for its error");
  await new Promise((r) => setTimeout(r, 1000));
}
const page = `http://localhost:${PORT}/play/${place}`;
say(`ready: ${page}`);
if (process.env.OPEN !== "0") {
  const opener = process.platform === "win32" ? ["cmd", ["/c", "start", "", page]] : process.platform === "darwin" ? ["open", [page]] : ["xdg-open", [page]];
  spawn(opener[0], opener[1], { stdio: "ignore", detached: true }).on("error", () => say(`open ${page} in your browser`)).unref();
}
