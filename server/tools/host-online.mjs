// Hosts the game servers on this PC for the public site
// (website/site.json, "Host Online.bat").
//
//   node tools/host-online.mjs
//
// 1. Starts server.mjs with PUBLIC_ORIGIN set to the site.
// 2. Opens a Cloudflare quick tunnel to it (cloudflared; downloaded into
//    tools/bin the first time). The tunnel gets a new random
//    *.trycloudflare.com address every time it starts.
// 3. Tells the site where this PC is (POST /__host with the host key from
//    cloudflare-host-key.txt) and which games it runs, again every 10
//    minutes and after a tunnel restart, and that it went offline when this
//    stops.
// 4. The first time: moves this PC's portal data (accounts, outfits,
//    friends, catalog) to the site; every time: sends the site the asset
//    files it doesn't have yet (website/tools/site-sync.mjs).
// 5. Updates (tools/host-update.mjs): checks the site for a new release of
//    the program files at the start, every 10 minutes and on "update";
//    downloads what changed, then restarts the game servers with it when
//    nobody is playing (or at once: "update now"). The tunnel stays open.
//    Type "help" in this window for the commands.
// The site itself (accounts, avatars, catalog, friends) runs on Cloudflare
// and stays up while this PC is off; only the games need it. Players only
// ever use the site's address.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { hostInfo, migratePortal, pullAssets, pullPlaces, renamePlaces, renumberSaves, syncAssets } from "../../website/tools/site-sync.mjs";
import { apply as applyUpdate, installedVersion, stage as stageUpdate } from "./host-update.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const INSTALL = join(ROOT, ".."); // client/, server/ and website/: what an update changes
const PORT = Number(process.env.PORT || 8080);
const site = JSON.parse(readFileSync(join(ROOT, "..", "website", "site.json"), "utf8"));
const SITE = (process.env.PUBLIC_ORIGIN || site.url).replace(/\/+$/, "");
const KEY_FILE = process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt");

const say = (text) => console.log(`[online] ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fail(text) {
  console.error(`\n${text}\n`);
  process.exit(1);
}

if (!existsSync(KEY_FILE)) fail(`cloudflare-host-key.txt is missing. It came with the download of this folder; copy it here from the old folder (it is the key that lets this PC answer for ${SITE}).`);
const key = readFileSync(KEY_FILE, "utf8").trim();

// An update downloaded earlier goes in now, before any server runs. When it changed this program itself, it starts again
// ("Host Online.bat" runs it again on code 75).
const SELF = new Set(["server/tools/host-online.mjs", "server/tools/host-update.mjs", "website/tools/site-sync.mjs"]);
const RELAUNCH = 75;
{
  const changed = applyUpdate(INSTALL, (text) => say(text));
  if (changed.some((path) => SELF.has(path))) {
    say("Host Online itself was updated: starting it again ...");
    process.exit(RELAUNCH);
  }
}
say(`program version: ${installedVersion(INSTALL) ?? "from the zip"}`);

// ---- cloudflared ---------------------------------------------------------------
async function cloudflaredPath() {
  if (process.env.CLOUDFLARED) return process.env.CLOUDFLARED;
  const exe = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const local = join(ROOT, "tools", "bin", exe);
  if (existsSync(local)) return local;
  const asset = { win32: "cloudflared-windows-amd64.exe", linux: "cloudflared-linux-amd64" }[process.platform];
  if (!asset) fail("Install cloudflared (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and set CLOUDFLARED to its path.");
  say("downloading cloudflared (Cloudflare's tunnel program, about 60 MB) into tools/bin ...");
  const response = await fetch(`https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`);
  if (!response.ok) fail(`Could not download cloudflared: HTTP ${response.status}`);
  mkdirSync(dirname(local), { recursive: true });
  writeFileSync(local, Buffer.from(await response.arrayBuffer()));
  if (process.platform !== "win32") chmodSync(local, 0o755);
  return local;
}

// ---- the server ------------------------------------------------------------------
async function serverUp() {
  try { return (await fetch(`http://127.0.0.1:${PORT}/api/state`)).ok; } catch { return false; }
}
if (await serverUp()) fail(`A server is already running on port ${PORT}. Close it (or run "Stop Server.bat"), then run this again: it starts its own.`);

const children = new Set();
let stopping = false;
// What the game servers read from the asset store (union geometry, models,
// clothing) comes from the site first, before any place is loaded.
// Places uploaded on the site come first too.
// A game that got another id on the site: its copy here and its saves follow first.
await renamePlaces(SITE, key, say).catch((error) => say(`could not follow the site's new game ids (${error.message})`));
await pullPlaces(SITE, key, say).catch((error) => say(`could not get places from the site (${error.message})`));
await pullAssets(SITE, key, say).catch((error) => say(`could not get assets from the site (${error.message})`));
// The site's accounts got new ids: the game saves follow, before any game starts.
await renumberSaves(SITE, key, say).catch((error) => say(`could not move the game saves to the new account ids (${error.message})`));

// The listed games are loaded (and their scripts started) before anyone
// joins; big places (NepGame) need more memory than Node's default.
const { listGames } = await import("../gameserver/portal.mjs");
// Which ones: the games the site's Games page lists (others on this PC may be
// hidden there), else the first ones installed here.
const mine = listGames().map((g) => g.placeId).filter((id) => id !== 9000100);
let onSite = [];
try { onSite = ((await (await fetch(`${SITE}/api/games`, { headers: { "X-Reggie-Key": key } })).json()).games ?? []).map((g) => Number(g.placeId)).filter((id) => mine.includes(id)); } catch {}
// Games uploaded to the site but hidden from the public list (in playtesting: admins and playtesters only) are prepared too: OHIO's own setup
// takes about 40 s after its server starts, which the first player would otherwise sit through on "LOADING FRAMEWORK" (2026-12-16).
try {
  const listed = ((await (await fetch(`${SITE}/__host/places`, { headers: { "X-Reggie-Key": key } })).json()).places ?? []).filter((p) => p.listed !== false).map((p) => Number(p.placeId));
  for (const id of listed) if (mine.includes(id) && !onSite.includes(id)) onSite.push(id);
} catch {}
const prepare = process.env.PREPARE_PLACES ?? (onSite.length ? onSite : mine).slice(0, 3).join(",");
say(`preparing ${prepare ? `place ${prepare.split(",").join(", ")}` : "no places"} before players join`);
const rustPlaces = (process.env.RUST_PLACES ?? "1,9000021").split(",").filter(Boolean);
if (rustPlaces.length) say(`on the Rust game server: place ${rustPlaces.join(", ")} (the others on the Node.js one)`);
const serverArgs = ["--max-old-space-size=8192", "--max-semi-space-size=64", "--expose-gc", join(ROOT, "server.mjs")];
// GAME_PROCESSES: each game server in a process of its own, so they use separate CPU cores (GAME_PROCESSES=0 turns it off).
// RUST_PLACES: these places run on the Rust game server (tools\game-server\reggie-game.exe): GOATED(ECH)
// and OHIO by default. A place whose Rust server fails falls back to the Node.js one by itself. RUST_PLACES= (empty) runs every place on Node.js.
const serverEnv = { ...process.env, PUBLIC_ORIGIN: SITE, HOST_KEY_FILE: KEY_FILE, PREPARE_PLACES: prepare, GAME_PROCESSES: process.env.GAME_PROCESSES ?? "1",
  RUST_PLACES: process.env.RUST_PLACES ?? "1,9000021" };
let server = null;
let restarting = false;
let startedAt = Date.now(); // when the game servers last came up (the scheduled restart below counts from it)
async function startServer() {
  // stdin stays with this window (the commands below); the server's output shows here.
  server = spawn(process.execPath, serverArgs, { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"], env: serverEnv });
  children.add(server);
  const mine = server;
  server.on("exit", (code) => {
    children.delete(mine);
    if (!stopping && !restarting) { say(`the server stopped (code ${code})`); stop(1); }
  });
  for (let i = 0; !(await serverUp()); i++) {
    if (i > 90) fail("The server did not start; look above for its error.");
    await sleep(1000);
  }
  startedAt = Date.now();
}
// Closes the game servers cleanly (players leave, games save their data): up to 35 s.
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  say("closing the game servers (games save their data) ...");
  const gone = new Promise((resolve) => server.once("exit", resolve));
  await fetch(`http://127.0.0.1:${PORT}/api/shutdown`, { method: "POST" }).catch(() => {});
  await Promise.race([gone, sleep(35000)]);
  if (server.exitCode === null) server.kill();
}
await startServer();

// ---- tunnel + registration -----------------------------------------------------
let origin = null;
async function register(value) {
  const payload = value ? { key, origin: value, ...hostInfo() } : { key, origin: null };
  const response = await fetch(`${SITE}/__host`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

let currentTunnel = null; // the cloudflared process now running (the tunnel watchdog below closes it when it stops answering)
// A named tunnel (the site's POST /__host/tunnel, for this host key: { token, hostname }): a fixed address (host.reggies-client.com) on
// the site's own Cloudflare account, instead of a quick tunnel's random trycloudflare.com address, which Cloudflare gives no guarantee
// for (2026-12-16: quick tunnels connected but answered 530, and the game was unreachable). Without one, a quick tunnel as before.
async function namedTunnel() {
  try {
    const response = await fetch(`${SITE}/__host/tunnel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }), signal: AbortSignal.timeout(15000) });
    const body = await response.json().catch(() => ({}));
    return response.ok && body.token && body.hostname ? body : null;
  } catch { return null; }
}
async function openTunnel() {
  const binary = await cloudflaredPath();
  const named = process.env.QUICK_TUNNEL === "1" ? null : await namedTunnel();
  if (named) say(`using the named tunnel for ${named.hostname}`);
  return new Promise((resolve) => {
    // The tunnel's connection to Cloudflare: HTTP/2 over TCP. On QUIC (UDP) one of the tunnel's 4 links to Cloudflare broke every
    // 10-15 minutes on the VPS (2026-12-16 01:45, 01:57, 02:02, 02:07 UTC), each time cutting off every player on it; the players are on
    // TCP (WebSockets) anyway. The owner chose to try TCP. TUNNEL_PROTOCOL=quic (or auto) puts UDP back.
    const protocol = ["--protocol", process.env.TUNNEL_PROTOCOL || "http2"];
    // (a named tunnel's token goes in the environment, not the command line, so it isn't in the process list)
    const tunnel = named
      ? spawn(binary, ["tunnel", "--no-autoupdate", ...protocol, "run"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TUNNEL_TOKEN: named.token } })
      : spawn(binary, ["tunnel", "--no-autoupdate", ...protocol, "--url", `http://127.0.0.1:${PORT}`], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    children.add(tunnel);
    currentTunnel = tunnel;
    let found = false;
    // cloudflared's warnings and errors (a lost connection, a retry) go in the log as "[tunnel] ...", so the next time players are all cut
    // off at once it says why. At most 20 lines a minute.
    let logged = 0, logWindow = Date.now();
    const scan = (chunk) => {
      const text = chunk.toString();
      if (process.env.TUNNEL_LOG === "1") process.stdout.write(text);
      for (const line of text.split(/\r?\n/)) {
        if (!/\b(ERR|WRN)\b|Unregistered tunnel connection|Registered tunnel connection|Retrying connection|connection.*(lost|closed|failed)/i.test(line)) continue;
        if (Date.now() - logWindow > 60000) { logWindow = Date.now(); logged = 0; }
        if (++logged <= 20) say(`[tunnel] ${line.replace(/^\S+Z\s+/, "").slice(0, 300)}`);
      }
      if (named) {
        if (!found && /Registered tunnel connection/.test(text)) { found = true; resolve(`https://${named.hostname}`); }
      } else {
        const match = !found && /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text);
        if (match) { found = true; resolve(match[0]); }
      }
    };
    tunnel.stdout.on("data", scan);
    tunnel.stderr.on("data", scan);
    tunnel.on("exit", (code) => {
      children.delete(tunnel);
      if (stopping) return;
      say(`the tunnel closed (code ${code}); opening a new one ...`);
      origin = null;
      if (!found) resolve(null);
      else connect();
    });
  });
}

async function connect() {
  for (let attempt = 1; !stopping; attempt++) {
    const address = await openTunnel();
    if (!address) { await sleep(Math.min(30, attempt * 5) * 1000); continue; }
    say(`tunnel open: ${address}`);
    // A new quick tunnel takes a few seconds to answer.
    for (let i = 0; i < 24 && !stopping; i++) {
      try {
        await register(address);
        origin = address;
        console.log(`\n  Reggie's Client is online at  ${SITE}\n  Share that link. Keep this window open; close it to go offline.\n`);
        sendData();
        return;
      } catch (error) {
        if (/host key/i.test(error.message)) fail(`The site refused this PC's host key (${error.message}). Is cloudflare-host-key.txt the one that came with this folder?`);
        if (i % 4 === 3) say(`waiting for the site to reach the tunnel (${error.message})`);
        await sleep(5000);
      }
    }
    say("the site could not reach this tunnel; trying a new one");
    for (const child of children) if (child !== server) child.kill();
    return; // the tunnel's exit handler reconnects
  }
}

let sentData = false;
async function sendData() {
  if (sentData) return;
  sentData = true;
  try {
    await migratePortal(SITE, key, say);
    await syncAssets(SITE, key, say);
  } catch (error) {
    sentData = false;
    say(`could not send data to the site (${error.message}); trying again later`);
  }
}

// The game saves (data/datastores) go to the site after the games saved them, so the next host (a new server or PC) starts with
// them (website/app/vps-install.client.sh fetches them). Also on the command "saves".
async function uploadSaves() {
  const dir = join(ROOT, "data", "datastores");
  if (!existsSync(dir)) return;
  const files = {};
  for (const name of readdirSync(dir)) if (name.endsWith(".json")) files[name] = readFileSync(join(dir, name)).toString("base64");
  if (!Object.keys(files).length) return;
  const response = await fetch(`${SITE}/__host/saves`, { method: "PUT", headers: { "X-Reggie-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ at: new Date().toISOString(), from: hostname(), files }), signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  say(`game saves sent to the site (${Object.keys(files).length} file(s))`);
}

// The other way: take the saves the site holds (sent by another host) in place of this one's, with the game servers stopped
// meanwhile (their own copies are kept as .before-load). The command "load saves".
async function loadSaves() {
  const response = await fetch(`${SITE}/__host/saves`, { headers: { "X-Reggie-Key": key }, signal: AbortSignal.timeout(60000) });
  if (response.status === 404) return say("the site holds no game saves");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const saves = await response.json();
  if (restarting || stopping) return;
  restarting = true;
  try {
    say(`loading the game saves from ${saves.from ?? "the site"} (${saves.at}); restarting the game servers ...`);
    await stopServer();
    const dir = join(ROOT, "data", "datastores");
    mkdirSync(dir, { recursive: true });
    let n = 0;
    for (const [name, b64] of Object.entries(saves.files ?? {})) {
      if (!/^[\w.() -]+$/.test(name)) continue;
      const file = join(dir, name);
      if (existsSync(file)) writeFileSync(`${file}.before-load`, readFileSync(file));
      writeFileSync(file, Buffer.from(b64, "base64"));
      n++;
    }
    await startServer();
    say(`${n} save file(s) loaded; the game servers are back`);
  } finally {
    restarting = false;
  }
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  if (origin) {
    say("telling the site this PC is offline ...");
    await register(null).catch(() => {});
  }
  await stopServer();
  await uploadSaves().catch((error) => say(`could not send the game saves to the site (${error.message})`));
  for (const child of children) child.kill();
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => stop(0));

// (not waited for: the commands below, "reggie update now" among them, must work while a tunnel is still trying to connect: they
// waited up to 2 minutes behind it on 2026-12-16)
connect();
// Heartbeat: the site keeps the address fresh (and gets it back if it was cleared).
setInterval(() => {
  if (!origin || stopping) return;
  register(origin).catch((error) => say(`could not refresh the site: ${error.message}`));
  sendData();
  checkUpdate(false);
}, 10 * 60 * 1000);

// Tunnel watchdog: the quick tunnel's address can stop answering while cloudflared keeps running (Cloudflare answers 530: nothing
// is connected behind it), and then every player is cut off and nobody can join until it comes back (the heartbeat only logged
// "The site can't reach https://....trycloudflare.com yet (530)"). Every 30 s the address is asked from outside, through Cloudflare;
// after 3 failures in a row (about 90 s) the tunnel is closed, and its exit handler opens a new one and gives the site the new address.
let tunnelFailures = 0;
setInterval(async () => {
  if (!origin || stopping || restarting || !currentTunnel) { tunnelFailures = 0; return; }
  let status;
  try {
    const response = await fetch(`${origin}/api/state`, { signal: AbortSignal.timeout(10000) });
    status = response.status;
  } catch (error) { status = error.name === "TimeoutError" ? "timeout" : "unreachable"; }
  if (status !== 530 && status !== 502 && status !== 1033 && status !== "timeout" && status !== "unreachable") { tunnelFailures = 0; return; }
  tunnelFailures++;
  say(`[tunnel] ${origin} does not answer (${status}, ${tunnelFailures} time(s) in a row)`);
  if (tunnelFailures >= 3) {
    tunnelFailures = 0;
    say("[tunnel] opening a new tunnel (players rejoin) ...");
    try { currentTunnel.kill(); } catch {}
  }
}, 30 * 1000);

// A restart with players in the game is announced first: the play page shows a bar with a 5-minute countdown (client/web/boot.js asks the
// site's GET /__host/restart, which this sets), and the servers restart when it reaches 0. A restart that happens anyway before then (nobody
// left, "update now", "restart") ends it. Players rejoin by themselves afterwards (client/web/boot.js).
const COUNTDOWN_MS = 5 * 60e3;
let countdown = null; // { at, why, timer }
async function announceRestart(at) {
  try {
    const r = await fetch(`${SITE}/__host/restart`, { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": key }, body: JSON.stringify({ at }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (error) { say(`could not tell the site about the restart (${error.message})`); }
}
function restartAfterCountdown(why) {
  if (countdown || restarting || stopping) return;
  const at = Date.now() + COUNTDOWN_MS;
  countdown = { at, why, timer: setTimeout(() => { countdown = null; restartServers(why); }, COUNTDOWN_MS) };
  announceRestart(at);
  say(`players see a 5-minute countdown: the game servers restart at ${new Date(at).toLocaleTimeString()} (${why}). Type "update now" or "restart" to restart at once.`);
}

// A restart every few hours for quality (a long-running game server slows down, leaks memory and keeps stale state): after
// RESTART_HOURS (default 4; 0 turns it off) of running, restart once nobody is playing; after RESTART_GRACE_MIN more (default 15)
// restart anyway, after the 5-minute countdown (players rejoin by themselves: client/web/boot.js).
const RESTART_HOURS = Number(process.env.RESTART_HOURS ?? 4);
const RESTART_GRACE_MIN = Number(process.env.RESTART_GRACE_MIN ?? 15);
let scheduledEmpty = 0;
setInterval(async () => {
  if (!(RESTART_HOURS > 0) || restarting || stopping) { scheduledEmpty = 0; return; }
  const age = Date.now() - startedAt;
  if (age < RESTART_HOURS * 3.6e6) { scheduledEmpty = 0; return; }
  const joining = Date.now() - (await lastJoin()) < 2 * 60 * 1000;
  scheduledEmpty = (await players()) === 0 && !joining ? scheduledEmpty + 1 : 0;
  if (scheduledEmpty >= 2) { scheduledEmpty = 0; restartServers(`scheduled restart after ${Math.round(age / 3.6e5) / 10} h`); }
  else if (age > RESTART_HOURS * 3.6e6 + RESTART_GRACE_MIN * 6e4) { scheduledEmpty = 0; restartAfterCountdown(`scheduled restart after ${Math.round(age / 3.6e5) / 10} h, players rejoin`); }
}, 60 * 1000);

// ---- updates and restarts ----------------------------------------------------------
/** The server's own list of its game servers, or null when it can't be read (busy or restarting: that is NOT "nobody is playing"). */
async function serversNow() {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/api/servers`, { signal: AbortSignal.timeout(8000) });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}
/** Players in all game servers; null when that can't be read. */
async function players() {
  const list = await serversNow();
  return list ? (list.servers ?? []).reduce((sum, s) => sum + (Number(s.players) || 0), 0) : null;
}
/** When a player last asked to join (server.mjs /api/servers lastJoinAt); now when it can't be read (treated as a join just now). */
async function lastJoin() {
  const list = await serversNow();
  return list ? Number(list.lastJoinAt) || 0 : Date.now();
}
/** Restarts the game servers (the tunnel and the site's address stay): installs a downloaded update on the way. */
async function restartServers(why) {
  if (restarting || stopping) return;
  restarting = true;
  // (a countdown still running ends here: this restart is the one it announced, or comes first)
  const announced = Boolean(countdown);
  if (countdown) { clearTimeout(countdown.timer); countdown = null; }
  try {
    say(`restarting the game servers (${why}) ...`);
    // A game file (place) changed on the site: fetched before the servers stop, so they come back with it (2026-12-13: "update now"
    // said "no new update" after a place upload, because only Host Online's own start looked for places).
    await pullPlaces(SITE, key, say).catch((error) => say(`could not get places from the site (${error.message})`));
    await stopServer();
    const changed = applyUpdate(INSTALL, (text) => say(text));
    // Installed: nothing waits any more. (Until 2026-12-12 it stayed "waiting", and the check below restarted the servers every minute
    // while nobody was counted as playing, for up to 10 minutes after each update: a player still joining isn't counted yet, so their
    // join was cut off and they were left floating.)
    pending = null;
    if (changed.some((path) => SELF.has(path))) {
      say("Host Online itself was updated: starting it again (the tunnel gets a new address; players rejoin) ...");
      restarting = false;
      return stop(RELAUNCH);
    }
    await startServer();
    say(`the game servers are back (version ${installedVersion(INSTALL) ?? "from the zip"})`);
  } catch (error) {
    say(`restart failed: ${error.message}`);
  } finally {
    restarting = false;
    if (announced) announceRestart(null);
  }
}
let pending = null;
let checking = false;
/** Downloads a new release if there is one; restarts now (now=true or the release says so) or once nobody is playing. */
async function checkUpdate(now) {
  if (checking || stopping) return;
  checking = true;
  try {
    // What an earlier check found and hasn't installed yet stays pending: a game file the hourly check already downloaded still
    // restarts the servers (2026-12-16: "update" right after a place upload said "no new update", the file already fetched).
    const earlier = pending;
    pending = (await stageUpdate(INSTALL, SITE, key, (text) => say(text))) ?? (earlier?.version === "new game file" ? earlier : null);
    // A changed game file (place) counts as an update too: downloaded now, the servers load it when they restart.
    const newPlaces = await pullPlaces(SITE, key, say).catch((error) => { say(`could not get places from the site (${error.message})`); return 0; });
    if (!pending && newPlaces > 0) pending = { version: "new game file", files: [], restart: null };
    if (!pending) { if (now !== false) say(`no new update (version ${installedVersion(INSTALL) ?? "from the zip"})`); return; }
    // Only "now" restarts here. Otherwise the check below (every minute) does it once nobody is playing: a single look that says
    // "0 players" (or that failed) must not restart a server with players in it (2026-12-13: five players were sent out at once).
    if (now === true || pending.restart === "now") return restartServers(`update ${pending.version}`);
    const count = await players();
    // Typed "update" with players in the game: the 5-minute countdown, then the restart. (The automatic check waits for nobody playing.)
    if (now === null && count > 0) return restartAfterCountdown(`update ${pending.version}`);
    say(`update ${pending.version} is downloaded (${pending.files.length} file(s)); the servers restart with it when nobody is playing (${count ?? "unknown"} playing now). Type "update now" to restart now.`);
  } catch (error) {
    say(`could not check for updates: ${error.message}`);
  } finally {
    checking = false;
  }
}
// A downloaded update waits for the servers to be empty: checked every minute. Empty means nobody playing twice in a row a minute
// apart and no join in the last 2 minutes (a player still loading isn't counted as playing yet).
let emptyChecks = 0;
setInterval(async () => {
  if (!pending || restarting || stopping) { emptyChecks = 0; return; }
  const joining = Date.now() - (await lastJoin()) < 2 * 60 * 1000;
  emptyChecks = (await players()) === 0 && !joining ? emptyChecks + 1 : 0;
  if (emptyChecks >= 2) { emptyChecks = 0; restartServers(`update ${pending.version}`); }
}, 60 * 1000);
checkUpdate(false);

// Commands: typed in this window, or written to data/command.txt (a server without a window: the "reggie" command,
// website/app/vps-install.client.sh).
const help = [
  "Commands:",
  "  update       check the site for a new version or game file now (with players in the game: a 5-minute countdown for them, then the restart)",
  "  update now   check, and restart the game servers with it right away (players are disconnected and rejoin)",
  "  restart      get any new game file from the site and restart the game servers (players are disconnected and rejoin)",
  "  status       version, players, the tunnel's address",
  "  saves        send the game saves to the site now (for moving the games to another PC or server)",
  "  load saves   replace this host's game saves with the ones on the site (restarts the game servers)",
  "  stop         close the game servers and go offline",
].join("\n");
async function command(line) {
  const words = line.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  if (words[0] === "update") return checkUpdate(words[1] === "now" ? true : null);
  if (words[0] === "restart") return restartServers("asked");
  if (words[0] === "status") {
    say(`version ${installedVersion(INSTALL) ?? "from the zip"}${pending ? `, update ${pending.version} waiting` : ""}; game servers up ${Math.floor((Date.now() - startedAt) / 6e4)} min${RESTART_HOURS > 0 ? ` (restart after ${RESTART_HOURS} h)` : ""}; ${(await players()) ?? "unknown"} playing; tunnel ${origin ?? "not connected"}`);
    return;
  }
  if (words[0] === "load" && words[1] === "saves") return loadSaves().catch((error) => say(`could not load the game saves (${error.message})`));
  if (words[0] === "saves") return uploadSaves().catch((error) => say(`could not send the game saves (${error.message})`));
  if (words[0] === "stop" || words[0] === "exit" || words[0] === "quit") return stop(0);
  console.log(help);
}
if (process.stdin.isTTY) {
  createInterface({ input: process.stdin }).on("line", command);
  say('type "help" for commands (update, restart, status, saves, stop)');
}
const commandFile = join(ROOT, "data", "command.txt");
setInterval(() => {
  if (!existsSync(commandFile)) return;
  let line = "";
  try { line = readFileSync(commandFile, "utf8"); rmSync(commandFile, { force: true }); } catch { return; }
  command(line);
}, 1000);
