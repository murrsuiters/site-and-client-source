// One process per game server (GAME_PROCESSES=1; Host Online turns it on).
//
// A game server (a place's DataModel, its scripts and its players'
// sessions) runs on one thread. In one process every server shared that
// thread, so a busy server slowed the others and only one CPU core was
// used. With this, the main process keeps what is not a game: the pages,
// the web APIs, sign-in, the address the tunnel points at. Each game server
// is a child process (gameserver/game-worker.mjs with GAME_WORKER=<server
// key>), listening on a loopback port of its own; it loads only the game.
//
//   join      the main process picks the server, tells its process about the
//             join ticket, and puts a routing number in the join (the
//             "port" the engine connects to; client/web/wt-polyfill.js passes it
//             on as /rna?port=);
//   connect   the player's WebSocket arrives at the main process, which
//             checks its token and passes the bytes through to the server's
//             process (a plain TCP pipe: it works the same on Windows);
//   in game   the process reports who joined and left; bans, friend changes
//             and shutdown are sent to it.
// An extra server ("<placeId>:2", ...) that has been empty for ten minutes
// is stopped, which frees its memory. Servers of one place share a process
// (K.9, below) when there is no memory for one each.
//
// A place's first server that has had players and then stays empty for
// fifteen minutes is restarted, as Roblox starts a new server once everyone
// has left: a fresh one loads in the background, takes over once it is
// ready, and the old one saves and stops, so nobody waits. Should a player
// join the old one meanwhile, it stays and the fresh one is let go. A first
// server whose process ends unexpectedly is started again at once (at most
// three times in ten minutes).
import { fork, spawn as spawnProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// Linux (glibc): a fixed mmap threshold for game server processes. By
// default glibc raises it to the size of the large buffers a place's load
// frees, so later allocations below that land in the C heap, which can only
// shrink from its top: GOATED(ECH)'s server kept about 340 MB of such
// fragments after loading (settled 990 MB, 650 MB with this). No effect on
// Windows and macOS; MALLOC_MMAP_THRESHOLD_ set by the user wins.
const MALLOC_ENV = process.platform === "linux" && !process.env.MALLOC_MMAP_THRESHOLD_ ? { MALLOC_MMAP_THRESHOLD_: "131072" } : {};
import { connect } from "node:net";
import { randomBytes } from "node:crypto";
import { freemem } from "node:os";

const IDLE_MS = Number(process.env.SERVER_IDLE_MS ?? 10 * 60e3);
const RESTART_MS = Number(process.env.SERVER_RESTART_EMPTY_MS ?? 15 * 60e3);
const SWEEP_MS = Math.max(1000, Math.min(30_000, IDLE_MS / 4, RESTART_MS / 4));
const FIRST_ROUTE = 53700;
const minutes = (ms) => (ms >= 60e3 ? `${Math.round(ms / 60e3)} minutes` : `${Math.round(ms / 1000)} s`);
// Servers of one place share one process (K.9): the place is read once and
// each further server adds its own DataModel, scripts and players (GOATED(ECH):
// about 100 MB instead of another whole process). SHARED_SERVERS=0: a
// process per server, as before (each server then has a CPU core of its own).
//
// Only when memory is short, though: a server that starts in a process holds up the players of the servers already in it while the place's
// scripts run for the first time (over a minute for GOATED(ECH) in December 2026: each private server someone opened dropped everyone on
// the public one). With OWN_PROCESS_FREE_MB (default 3000) of memory free, a further server gets a process of its own; 0 always shares.
const SHARED = process.env.SHARED_SERVERS !== "0";
const OWN_PROCESS_FREE_MB = Number(process.env.OWN_PROCESS_FREE_MB ?? 3000);
const roomForProcess = () => OWN_PROCESS_FREE_MB > 0 && freemem() / 1048576 >= OWN_PROCESS_FREE_MB;
const placeOf = (key) => String(key).split(":")[0];

// The Rust game server (native/) instead of
// gameserver/game-worker.mjs: same environment, same messages.
//   GAME_ENGINE=rust            for every place
//   RUST_PLACES=1,...           for these places (Host Online's default: GOATED(ECH), place 1)
// It's found at RUST_GAME_BIN, or as built (native/target/release), or as
// shipped (tools/game-server). Without it the Node.js game server runs. A
// place whose Rust process fails (won't start, or ends unexpectedly) runs
// on the Node.js game server from then on, until the server restarts.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXE = process.platform === "win32" ? ".exe" : "";
const rustFailed = new Set(); // places whose Rust process failed
// Client scripts every server of a place gets besides the stock ones (tools/client-scripts):
// BODY_CLIP_PLACES=1,... turns on body-clip, which crops a rod that would come out the back of a body and stretches the
// stomach where it pushes. On for GOATED(ECH) again since 2026-12-09, cropping only: the stomach bulge stays off
// (ReplicatedStorage BodyClipBulge true turns it on). It was off from 2026-12-08 (the owner took both out then).
const placeList = (name, fallback = "1") => new Set((process.env[name] ?? fallback).split(",").map((p) => p.trim()).filter(Boolean));
const bodyClipPlaces = () => placeList("BODY_CLIP_PLACES", "1");
// MENU_EXTRAS_PLACES=1,... (default: GOATED(ECH)): tools/client-scripts/menu-extras adds an Anchor button to the Animations
// tab and the stomach bulge / rod cropping switches to the Settings tab. "" turns it off.
const menuExtrasPlaces = () => placeList("MENU_EXTRAS_PLACES");
// MOBILE_LAYOUT_PLACES=1,... (default: GOATED(ECH)): tools/client-scripts/mobile-layout moves the game's button column off the jump
// button on a touch screen and shrinks the chat window. A computer is not changed. "" turns it off.
const mobileLayoutPlaces = () => placeList("MOBILE_LAYOUT_PLACES");
// ROOMS_PLACES=1,... (default: GOATED(ECH)): rooms made from the maps, public or invite-only (tools/server-scripts/rooms runs
// as the server's extra script, the engines' SERVER_TEST_SCRIPT slot, unless one is set; tools/client-scripts/rooms-ui is its
// panel). "" turns it off.
const roomsPlaces = () => placeList("ROOMS_PLACES");
// HIDE_SEATS_PLACES=1,... (default: GOATED(ECH)): tools/server-scripts/hide-seats hides the animation seats ("" turns it off).
const hideSeatsPlaces = () => placeList("HIDE_SEATS_PLACES");
// SPAWN_POINTS_PLACES=9000021,... (default: none yet; OHIO needs its menu flow understood first): tools/server-scripts/spawn-points puts each character on one of the game's own
// SpawnLocations (found anywhere under Workspace), for games that make their map and spawns with a script. "" turns it off.
const spawnPointsPlaces = () => placeList("SPAWN_POINTS_PLACES", "");
// ACCESSORY_QUALITY_PLACES=1,... (default: GOATED(ECH)): tools/client-scripts/accessory-quality takes each R6 accessory's handle out of its
// Accessory so the engine keeps its full texture (back accessories were blurry). "" turns it off.
// FPS_COUNTER_PLACES=1,... (default: GOATED(ECH)): tools/client-scripts/fps-counter shows the frame rate right of the game's clock. "" turns it off.
const fpsCounterPlaces = () => placeList("FPS_COUNTER_PLACES");
const accessoryQualityPlaces = () => placeList("ACCESSORY_QUALITY_PLACES");
const minutesPlaces = () => placeList("MINUTES_PLACES", "1");
// CMDR_PLACES=1,... (default: GOATED(ECH)): Cmdr, the command console, for @reggie only (tools/server-scripts/cmdr is the
// server half, a second extra server script; tools/client-scripts/cmdr-client opens it with F2 or ;). "" turns it off.
const cmdrPlaces = () => placeList("CMDR_PLACES");
// CHATLOG_PLACES=1,... (default: GOATED(ECH)): tools/server-scripts/chatlog prints every chat message, public, room and private; this pool
// hands them to onChat (server.mjs sends them to the public site's admin panel). "" turns it off.
const chatLogPlaces = () => placeList("CHATLOG_PLACES");
/** The message a "[chatlog] {json}" line carries (the chat logger prints it), or null. */
function chatLine(line) {
  const at = line.indexOf("[chatlog] {");
  if (at < 0) return null;
  try { const entry = JSON.parse(line.slice(at + 10)); return entry && typeof entry === "object" ? entry : null; } catch { return null; }
}
/** The report a "[fpsreport] {json}" line carries (tools/server-scripts/fps-report prints it), or null. */
function fpsLine(line) {
  const at = line.indexOf("[fpsreport] {");
  if (at < 0) return null;
  try { const entry = JSON.parse(line.slice(at + 12)); return entry && typeof entry === "object" ? entry : null; } catch { return null; }
}
/** The lag report a "[lagreport] {json}" line carries (tools/server-scripts/fps-report prints it), or null. */
function lagLine(line) {
  const at = line.indexOf("[lagreport] {");
  if (at < 0) return null;
  try { const entry = JSON.parse(line.slice(at + 12)); return entry && typeof entry.text === "string" ? entry : null; } catch { return null; }
}
/** The two players an "[agegap] {json}" line names (tools/server-scripts/age-gap prints it), or null. */
function ageGapLine(line) {
  const at = line.indexOf("[agegap] {");
  if (at < 0) return null;
  try { const entry = JSON.parse(line.slice(at + 9)); return entry && Array.isArray(entry.players) ? entry : null; } catch { return null; }
}
/** The flag a "[reggieflag] {json}" line carries (age-gap request, unsynced pair), or null. Flag only: nobody is removed. */
function flagLine(line) {
  const at = line.indexOf("[reggieflag] {");
  if (at < 0) return null;
  try { const entry = JSON.parse(line.slice(at + 13)); return entry && Array.isArray(entry.players) && typeof entry.kind === "string" ? entry : null; } catch { return null; }
}
/** A line that is a message for the pool (a chat message, an FPS report, an age gap), or null. */
function poolMessage(line) {
  const gap = ageGapLine(line);
  if (gap) return { type: "agegap", entry: gap };
  const flag = flagLine(line);
  if (flag) return { type: "reggieflag", entry: flag };
  const lag = lagLine(line);
  if (lag) return { type: "lagreport", entry: lag };
  const chat = chatLine(line);
  if (chat) return { type: "chatlog", entry: chat };
  const fps = fpsLine(line);
  return fps ? { type: "fpsreport", entry: fps } : null;
}
// SETTINGS_PERSIST_PLACES=1,... (default: GOATED(ECH)): the Settings tab's toggles (hide seats, autoseat, sound type, hover sounds, arousal meter), the
// theme, Tags and Collide stay as set between visits (tools/client-scripts/settings-store + tools/server-scripts/settings-persist). "" turns it off.
const settingsPersistPlaces = () => placeList("SETTINGS_PERSIST_PLACES");
// MORPH_EDIT_PLACES=1,... (default: GOATED(ECH)): tools/client-scripts/morph-edit adds an "Edit morph" window (drag it, resize it) with sliders for
// the size and position of each piece of the morph a player wears; tools/server-scripts/morph-edit applies and keeps them. "" turns it off.
const morphEditPlaces = () => placeList("MORPH_EDIT_PLACES");
// MOBILE_FREECAM_PLACES=1,... (default: GOATED(ECH)): tools/client-scripts/mobile-freecam adds a "Freecam" button (touch screens only) at the top
// centre: a free camera with an on-screen thumbstick, a drag-to-look area, up/down, zoom, speed, hide UI and exit. "" turns it off.
const mobileFreecamPlaces = () => placeList("MOBILE_FREECAM_PLACES");
// MORPH_PERSIST_PLACES=1,... (default: GOATED(ECH)): tools/server-scripts/morph-persist saves each player's picked morphs and colours (the Menu's
// StringValues) in a DataStore and puts them back when the player rejoins and on every reset. "" turns it off.
const morphPersistPlaces = () => placeList("MORPH_PERSIST_PLACES");
// CHESS_SEATS_PLACES=1,... (default: GOATED(ECH)): tools/server-scripts/chess-seats gives the chess tables the White Seat and Black Seat their handler needs.
const chessSeatsPlaces = () => placeList("CHESS_SEATS_PLACES");
// ANIM_GROUPS_PLACES=1,... (default: GOATED(ECH)): tools/server-scripts/anim-groups syncs the animations in the Emote and Lunar folders that come in
// sets (rocat9f / rocat9m, 2PNormalDoggy / 2PNormalDoggy2, Spitroast F / Spitroast1 M / Spitroast2 M ...) and has the Threesome setting;
// tools/client-scripts/threesome is its button in the Animations tab. "" turns it off.
const animGroupsPlaces = () => placeList("ANIM_GROUPS_PLACES");
// BOT_SIZE_PLACES=1,... (default: GOATED(ECH)): a size box (0.8 to 1.5) in the BOT Morph panel (tools/client-scripts/bot-size + tools/server-scripts/bot-size).
// "" turns it off.
const botSizePlaces = () => placeList("BOT_SIZE_PLACES");
// NO_CUM_CUSTOMISATION_PLACES=1,... (default: GOATED(ECH)): tools/client-scripts/hide-cum-customisation takes out the "cum customisation"
// button. "" turns it off.
const noCumCustomisationPlaces = () => placeList("NO_CUM_CUSTOMISATION_PLACES");
// RF_RELAY_PLACES=9000021,... (default: OHIO): the instances below a ReplicatedFirst child never reach the web client, so
// tools/server-scripts/rf-relay holds those items in ReplicatedStorage and tools/client-scripts/rf-relay puts them back on
// the client. "" turns it off.
const rfRelayPlaces = () => placeList("RF_RELAY_PLACES", "9000021");
// OHIO_PLACES=9000021 (default): tools/server-scripts/ohio, OHIO's fixes (map scramble off, LoadingWK__ out), run before
// the game's own scripts. "" turns it off.
const ohioPlaces = () => placeList("OHIO_PLACES", "9000021");
const rustPlaces = () => new Set((process.env.RUST_PLACES ?? "").split(",").map((p) => p.trim()).filter(Boolean));
const rustBinary = () => [process.env.RUST_GAME_BIN, join(ROOT, "native", "target", "release", `reggie-game${EXE}`), join(ROOT, "tools", "game-server", `reggie-game${EXE}`)]
  .find((path) => path && existsSync(path)) ?? null;
/** Whether server `key`'s place should run on Rust (no key: whether every place does). */
const wantsRust = (key) => key === undefined ? process.env.GAME_ENGINE === "rust"
  : !rustFailed.has(placeOf(key)) && (process.env.GAME_ENGINE === "rust" || rustPlaces().has(placeOf(key)));
/** The Rust program for server `key` (see above), or null for the Node.js game server. */
export function rustGameServer(key) {
  return wantsRust(key) ? rustBinary() : null;
}

/**
 * Starts the Rust game server. Node's IPC channel is a Node.js thing (a
 * named pipe with its own handshake on Windows), so the messages go as one
 * JSON object per line: to it on its stdin, from it on its stdout; its logs
 * on stderr. The child looks like a forked one: send(), "message", "exit".
 */
function spawnRust(binary, env) {
  const child = spawnProcess(binary, [], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  // Its logs (stderr) as they were, except the chat logger's lines, which are messages for the pool (chatLine).
  createInterface({ input: child.stderr }).on("line", (line) => {
    const message = poolMessage(line);
    if (message) child.emit("message", message);
    else process.stderr.write(line + "\n");
  });
  child.stdin.on("error", () => {}); // it ended: "exit" follows
  // It couldn't be started at all: as an exit, once (the pool falls back to Node.js).
  let exited = false;
  child.on("exit", () => { exited = true; });
  child.on("error", (error) => {
    console.log(`[rust] ${binary}: ${error.message}`);
    if (!exited && child.exitCode === null) { exited = true; child.emit("exit", -1); }
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message = null;
    if (line.startsWith("{")) { try { message = JSON.parse(line); } catch {} }
    const forPool = message ? null : poolMessage(line);
    if (message) child.emit("message", message);
    else if (forPool) child.emit("message", forPool);
    else if (line.trim()) console.log(line);
  });
  child.send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  return child;
}
/** A Node.js game server's process: forked as ever, but its output is read here so the chat logger's lines can be told apart. */
function forkNode(entry, args, options) {
  const child = fork(entry, args, { ...options, stdio: ["ignore", "pipe", "inherit", "ipc"] });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = poolMessage(line);
    if (message) child.emit("message", message);
    else console.log(line);
  });
  return child;
}
let warnedNoRust = false;

// isBusy(key): a join for this server is on its way (server.mjs: tickets not used yet).
// onFetch(kind, key): a game server asks Roblox for something while it runs
// (gameserver/roblox-fetch.mjs: a catalog item, a Roblox user): { value } or { error }.
export function createServerPool({ entry, log = console.log, onJoined = () => {}, onLeft = () => {}, onStopped = () => {}, isBusy = () => false, onFetch = null, onChat = () => {}, onFps = () => {}, onAgeGap = () => {}, onFlag = () => {}, onLag = () => {} }) {
  const secret = randomBytes(24).toString("hex");
  const workers = new Map(); // server key -> the process that takes its joins
  const routes = new Map(); // routing number -> process (each has its own)
  const crashes = new Map(); // server key -> times its process ended unexpectedly
  let nextRoute = FIRST_ROUTE;
  let stopping = false;

  function start(key) {
    const worker = spawn(key);
    workers.set(key, worker);
    log(`[server ${key}] starting its own process (pid ${worker.child.pid}${worker.engine === "rust" ? ", Rust" : ""})`);
    return worker;
  }

  /** A server of a process: its readiness and players. */
  function serverState(worker, key) {
    let state = worker.servers.get(key);
    if (!state) {
      state = { key, players: new Set(), emptySince: Date.now(), used: false, ready: null, gotReady: null };
      state.ready = new Promise((resolve) => { state.gotReady = resolve; });
      worker.servers.set(key, state);
    }
    return state;
  }

  /** A server's own random id ("4c35-43a6-0b9e"): new each time its process starts, so it names that one server, as Roblox's job ids do. */
  function randomJobId() {
    const hex = randomBytes(6).toString("hex");
    return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8)}`;
  }

  function spawn(key) {
    const route = nextRoute++;
    const worker = { key, route, jobs: new Map(), child: null, players: new Map(), servers: new Map(), stats: null, emptySince: Date.now(), used: false, outbox: [], hello: false, port: null, ready: null, stopped: false, retiring: false };
    routes.set(route, worker);
    const env = { ...process.env, ...MALLOC_ENV, GAME_WORKER: key, GAME_INTERNAL_SECRET: secret, GAME_PROCESSES: "0", PREPARE_PLACES: "", GAME_PORT: "0", PORT: "0", HOST: "127.0.0.1", LAN: "0",
      // Phones and Performance mode get the whole map again: only sending the map parts within 130 studs (native live.rs Near,
      // taken away again past about 140) left some players with missing floors and parts. NEAR_RADIUS=130 turns it back on.
      NEAR_RADIUS: process.env.NEAR_RADIUS ?? "0" };
    {
      const extra = [];
      // Every game: shadows only on the lights nearest the camera, lights far beyond their range off (tools/client-scripts/light-budget).
      if (process.env.LIGHT_BUDGET !== "0") extra.push("light-budget");
      // Phones and Performance mode: Low detail, Plain materials, far effects off (tools/client-scripts/perf-detail; PERF_DETAIL=0: none).
      if (process.env.PERF_DETAIL !== "0") extra.push("perf-detail");
      // Every game: Ctrl+Shift+L records a lag report the player downloads (tools/client-scripts/lag-report; LAG_REPORT=0: none).
      if (process.env.LAG_REPORT !== "0") extra.push("lag-report");
      if (bodyClipPlaces().has(placeOf(key))) extra.push("body-clip");
      if (accessoryQualityPlaces().has(placeOf(key))) extra.push("accessory-quality");
      if (fpsCounterPlaces().has(placeOf(key))) extra.push("fps-counter");
      if (menuExtrasPlaces().has(placeOf(key))) extra.push("menu-extras");
      if (noCumCustomisationPlaces().has(placeOf(key))) extra.push("hide-cum-customisation");
      if (mobileFreecamPlaces().has(placeOf(key))) extra.push("mobile-freecam");
      if (settingsPersistPlaces().has(placeOf(key))) extra.push("settings-store");
      if (morphEditPlaces().has(placeOf(key))) extra.push("morph-edit", "morph-throb", "morph-presets");
      if (mobileLayoutPlaces().has(placeOf(key))) extra.push("mobile-layout");
      if (roomsPlaces().has(placeOf(key))) {
        extra.push("rooms-ui", "rooms-chat", "chat-safety", "chat-markdown", "anim-favorites", "morph-favorites", "collide-toggle", "notif-size", "free-use", "seat-adjust", "freecam-bubbles", "extra-teleports");
        if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = join(ROOT, "tools", "server-scripts", "rooms", "Rooms.server.luau");
      }
      if (chatLogPlaces().has(placeOf(key))) {
        const chatlog = join(ROOT, "tools", "server-scripts", "chatlog", "ChatLog.server.luau");
        const rooms = join(ROOT, "tools", "server-scripts", "rooms", "Rooms.server.luau");
        // Appended to the rooms script (or alone); a script a test named stays alone.
        if (env.SERVER_TEST_SCRIPT === rooms) env.SERVER_TEST_SCRIPT += "|" + chatlog;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = chatlog;
      }
      if (hideSeatsPlaces().has(placeOf(key))) {
        // The animation seats (a bot's, a sync's) hidden: tools/server-scripts/hide-seats. Appended to the scripts before it, or alone.
        const hide = join(ROOT, "tools", "server-scripts", "hide-seats", "HideSeats.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + hide;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = hide;
      }
      if (spawnPointsPlaces().has(placeOf(key))) {
        const spawn = join(ROOT, "tools", "server-scripts", "spawn-points", "SpawnPoints.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + spawn;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = spawn;
      }
      if (minutesPlaces().has(placeOf(key))) {
        // Saved minutes and the leaderboards by the chess tables (tools/server-scripts/minutes).
        const minutes = join(ROOT, "tools", "server-scripts", "minutes", "Minutes.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + minutes;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = minutes;
      }
      if (animGroupsPlaces().has(placeOf(key))) {
        // (the Beach stand's dancing figure is deleted: tools/server-scripts/teto-anim)
        const teto = join(ROOT, "tools", "server-scripts", "teto-anim", "TetoAnim.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + teto;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = teto;
        // (the Threesome setting is off for now: its button, tools/client-scripts/threesome, isn't added, and anim-groups ignores the setting)
        // Cum that lands on other characters and the Precum switch (tools/client-scripts/cum-physics, tools/server-scripts/precum).
        extra.push("cum-physics");
        const precum = join(ROOT, "tools", "server-scripts", "precum", "Precum.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + precum;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = precum;
        // The AI bot chat is taken out (tools/server-scripts/no-ai-bots); morphs never collide except body types (tools/server-scripts/morph-collision).
        for (const [dir, file] of [["no-ai-bots", "NoAiBots.server.luau"], ["morph-collision", "MorphCollision.server.luau"]]) {
          const path = join(ROOT, "tools", "server-scripts", dir, file);
          if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + path;
          else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = path;
        }
        // The Morph tab's Coloring menu: its colour squares and a hex box (tools/client-scripts/morph-colors, tools/server-scripts/morph-colors).
        extra.push("morph-colors");
        const morphColors = join(ROOT, "tools", "server-scripts", "morph-colors", "MorphColors.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + morphColors;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = morphColors;
        // (the maps' fixes: the Sauna's see-through wall that lagged with the camera in it: tools/server-scripts/map-fixes)
        const mapFixes = join(ROOT, "tools", "server-scripts", "map-fixes", "MapFixes.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + mapFixes;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = mapFixes;
        // (rods without a tip, Particle1, get one at their end: tools/server-scripts/rod-tip)
        const rodTip = join(ROOT, "tools", "server-scripts", "rod-tip", "RodTip.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + rodTip;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = rodTip;
        const groups = join(ROOT, "tools", "server-scripts", "anim-groups", "AnimGroups.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + groups;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = groups;
      }
      if (botSizePlaces().has(placeOf(key))) {
        extra.push("bot-size");
        const botSize = join(ROOT, "tools", "server-scripts", "bot-size", "BotSize.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + botSize;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = botSize;
      }
      if (chessSeatsPlaces().has(placeOf(key))) {
        // The chess tables' missing seats (tools/server-scripts/chess-seats). Appended to the scripts before it, or alone (see hide-seats).
        const chess = join(ROOT, "tools", "server-scripts", "chess-seats", "ChessSeats.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + chess;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = chess;
      }
      if (morphPersistPlaces().has(placeOf(key))) {
        // Appended to the scripts before it, or alone (see hide-seats).
        const persist = join(ROOT, "tools", "server-scripts", "morph-persist", "MorphPersist.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + persist;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = persist;
      }
      if (settingsPersistPlaces().has(placeOf(key))) {
        // Before any player's GUI is copied: the scripts are patched at the start. Appended to the scripts before it, or alone.
        const patcher = join(ROOT, "tools", "server-scripts", "settings-persist", "SettingsPersist.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + patcher;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = patcher;
      }
      if (morphEditPlaces().has(placeOf(key))) {
        const edit = join(ROOT, "tools", "server-scripts", "morph-edit", "MorphEdit.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + edit;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = edit;
      }
      if (cmdrPlaces().has(placeOf(key))) {
        extra.push("cmdr-client");
        const cmdr = join(ROOT, "tools", "server-scripts", "cmdr", "Cmdr.server.luau");
        // Only after the rooms script (or none): a script a test named stays alone.
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + cmdr;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = cmdr;
      }
      // Every game: the admin panel's FPS reports (tools/client-scripts/fps-report + tools/server-scripts/fps-report; FPS_REPORT=0: none).
      if (process.env.FPS_REPORT !== "0") {
        extra.push("fps-report");
        const fps = join(ROOT, "tools", "server-scripts", "fps-report", "FpsReport.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + fps;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = fps;
      }
      // Every game: two synced players more than 2 years apart in age are kicked and both accounts flagged (tools/server-scripts/age-gap; AGE_GAP=0: off).
      if (process.env.AGE_GAP !== "0") {
        const gap = join(ROOT, "tools", "server-scripts", "age-gap", "AgeGap.server.luau");
        if (env.SERVER_TEST_SCRIPT?.startsWith(join(ROOT, "tools", "server-scripts"))) env.SERVER_TEST_SCRIPT += "|" + gap;
        else if (!env.SERVER_TEST_SCRIPT) env.SERVER_TEST_SCRIPT = gap;
      }
      // Every game: adaptive quality (tools/client-scripts/adaptive-quality: a client that stays under 27 fps takes the cheapest things away
      // step by step and gives them back; ADAPTIVE_QUALITY=0: off).
      if (process.env.ADAPTIVE_QUALITY !== "0") extra.push("adaptive-quality");
      // Every game: the jiggle physics (SmartBone morphs) updates less often and less far when this client's frame rate is low
      // (tools/client-scripts/jiggle-budget; does nothing without jiggly parts; JIGGLE_BUDGET=0: off).
      if (process.env.JIGGLE_BUDGET !== "0") extra.push("jiggle-budget");
      // Every game: the jiggle itself, one loop for every jiggly part in place of SmartBone's Actor per part (tools/client-scripts/jiggle;
      // GOATED's SmartBone runtime waits for it, tools/places/goatedech-jiggle-rewrite.json; JIGGLE_REWRITE=0: SmartBone as before).
      if (process.env.JIGGLE_REWRITE !== "0") extra.push("jiggle");
      // Scripts that run BEFORE the game's own (SERVER_FIRST_SCRIPT, "|"-separated; a test's own list stays alone).
      if (!env.SERVER_FIRST_SCRIPT) {
        const first = [];
        if (ohioPlaces().has(placeOf(key))) first.push(join(ROOT, "tools", "server-scripts", "ohio", "Ohio.server.luau"));
        if (rfRelayPlaces().has(placeOf(key))) first.push(join(ROOT, "tools", "server-scripts", "rf-relay", "RFRelay.server.luau"));
        if (first.length) env.SERVER_FIRST_SCRIPT = first.join("|");
      }
      if (rfRelayPlaces().has(placeOf(key))) extra.push("rf-relay");
      if (extra.length) env.STARTER_PLAYER_SCRIPTS = [env.STARTER_PLAYER_SCRIPTS, ...extra].filter(Boolean).join(",");
    }
    const rust = rustGameServer(key);
    if (wantsRust(key) && !rust && !warnedNoRust) { warnedNoRust = true; log("the Rust game server isn't here (native/README.md: native/build.sh): using the Node.js one"); }
    worker.engine = rust ? "rust" : "node";
    worker.child = rust ? spawnRust(rust, env) : forkNode(entry, [], {
      // --expose-gc: the server hands back its loading memory once ready (game-host.mjs releaseMemory).
      execArgv: [...process.execArgv.filter((arg) => arg !== "--expose-gc"), "--expose-gc"],
      env,
      stdio: ["ignore", "inherit", "inherit", "ipc"]
    });
    let gotPort, failed;
    worker.port = new Promise((resolve, reject) => { gotPort = resolve; failed = reject; });
    worker.port.catch(() => {});
    worker.ready = serverState(worker, key).ready; // its first server
    worker.child.on("message", (message) => {
      if (!message || typeof message !== "object") return;
      if (message.type === "hello") { worker.hello = true; for (const queued of worker.outbox.splice(0)) worker.child.send(queued); }
      else if (message.type === "listening") gotPort(message.port);
      else if (message.type === "ready") {
        const state = serverState(worker, message.key ?? key);
        log(`[server ${state.key}] ready in ${message.seconds} s`);
        state.up = true;
        state.gotReady(true);
      } else if (message.type === "joined") {
        worker.players.set(message.userId, message); worker.emptySince = null; worker.used = true;
        const state = serverState(worker, message.server ?? key);
        state.players.add(message.userId); state.emptySince = null; state.used = true;
        onJoined(worker, message);
      } else if (message.type === "left") {
        const joined = worker.players.get(message.userId);
        // The account joined again since (a newer ticket): this was its old session; the new one stays.
        if (message.ticket && joined?.ticket && joined.ticket !== message.ticket) { onLeft(worker, { ...message, stale: true }); return; }
        worker.players.delete(message.userId);
        if (!worker.players.size) worker.emptySince = Date.now();
        const state = worker.servers.get(joined?.server ?? key);
        if (state) { state.players.delete(message.userId); if (!state.players.size) state.emptySince = Date.now(); }
        onLeft(worker, message);
      } else if (message.type === "stats") worker.stats = { ...worker.stats, ...message, at: Date.now() };
      else if (message.type === "chatlog") onChat(worker, { ...message.entry, place: Number(placeOf(key)), server: key });
      else if (message.type === "agegap") onAgeGap(worker, { ...message.entry, place: Number(placeOf(key)) });
      else if (message.type === "reggieflag") onFlag(worker, { ...message.entry, place: Number(placeOf(key)) });
      else if (message.type === "lagreport") onLag(worker, { ...message.entry, place: Number(placeOf(key)) });
      else if (message.type === "fpsreport") onFps(worker, { ...message.entry, place: Number(placeOf(key)), server: key });
      else if (message.type === "fetch") {
        const { kind, key } = message;
        Promise.resolve(onFetch ? onFetch(kind, key) : { error: "this server can't reach Roblox" })
          .catch((error) => ({ error: String(error?.message ?? error) }))
          .then((result) => { if (!worker.stopped) sendTo(worker, { type: "fetched", kind, key, ...result }); });
      }
    });
    worker.child.on("exit", (code) => {
      worker.stopped = true;
      const hosted = [...workers].filter(([, w]) => w === worker).map(([k]) => k);
      for (const k of hosted) workers.delete(k);
      const current = hosted.includes(key);
      routes.delete(route);
      failed(new Error(`server ${key} stopped`));
      for (const state of worker.servers.values()) state.gotReady(false);
      onStopped(worker);
      if (stopping || worker.retiring) return;
      log(`[server ${key}] its process ended (code ${code})${worker.players.size ? `; ${worker.players.size} player(s) were in it` : ""}`);
      // The Rust game server failed: this place uses the Node.js one from now on.
      if (worker.engine === "rust" && !rustFailed.has(placeOf(key))) {
        rustFailed.add(placeOf(key));
        log(`[server ${key}] the Rust game server failed${worker.hello ? "" : " to start"}: place ${placeOf(key)} runs on the Node.js game server until this server restarts`);
      }
      // A place's first server comes back at once, unless it keeps failing.
      if (current && !key.includes(":")) {
        const recent = (crashes.get(key) ?? []).filter((at) => Date.now() - at < 10 * 60e3);
        recent.push(Date.now());
        crashes.set(key, recent);
        if (recent.length <= 3) setTimeout(() => { if (!stopping && !workers.has(key)) { log(`[server ${key}] starting it again`); start(key); } }, 2000);
        else log(`[server ${key}] ended ${recent.length} times in 10 minutes: not starting it again until a player joins`);
      }
    });
    return worker;
  }

  /** Message to one particular process. */
  function sendTo(worker, message) {
    if (!worker || worker.stopped) return false;
    if (worker.hello) { try { worker.child.send(message); } catch { return false; } } else worker.outbox.push(message);
    return true;
  }

  /** A fresh process for a first server that has been empty a while; it takes over once loaded. */
  function restart(old) {
    if (old.replacing) return;
    old.replacing = true;
    log(`[server ${old.key}] empty for ${minutes(RESTART_MS)}: loading a fresh server in the background`);
    const fresh = spawn(old.key);
    fresh.ready.then((ok) => {
      old.replacing = false;
      if (!ok || stopping) return;
      if (old.stopped) { if (!workers.has(old.key)) workers.set(old.key, fresh); return; }
      if (old.players.size || isBusy(old.key)) {
        log(`[server ${old.key}] a player joined meanwhile: keeping the running server`);
        fresh.retiring = true;
        sendTo(fresh, { type: "shutdown" });
        return;
      }
      for (const [k, w] of [...workers]) if (w === old) workers.delete(k);
      workers.set(old.key, fresh);
      old.retiring = true;
      log(`[server ${old.key}] the fresh server (pid ${fresh.child.pid}) takes the joins now; the old one saves and stops`);
      sendTo(old, { type: "shutdown" });
    });
  }

  /** The process that runs server key (started for it if needed). */
  function ensure(key) {
    key = String(key);
    const known = workers.get(key);
    if (known) return known;
    if (SHARED && !roomForProcess()) {
      // Another server of the place already has a process: this one runs there too.
      const host = workers.get(placeOf(key)) ?? [...workers.values()].find((w) => placeOf(w.key) === placeOf(key) && !w.stopped && !w.retiring);
      if (host && !host.stopped && !host.retiring) {
        workers.set(key, host);
        serverState(host, key);
        log(`[server ${key}] starting in the process of server ${host.key} (pid ${host.child.pid}), sharing the place (${Math.round(freemem() / 1048576)} MB of memory free)`);
        sendTo(host, { type: "start", key });
        return host;
      }
    }
    return start(key);
  }
  const send = (key, message) => sendTo(workers.get(String(key)), message);

  // Extra servers that stay empty are stopped; first servers that had
  // players and then stayed empty are restarted.
  const sweep = setInterval(() => {
    for (const worker of new Set(workers.values())) {
      if (worker.retiring || worker.stopped) continue;
      // An extra server sharing a process: stopped on its own.
      for (const state of [...worker.servers.values()]) {
        if (state.key === worker.key || state.players.size || !state.emptySince || isBusy(state.key)) continue;
        if (Date.now() - state.emptySince < IDLE_MS) continue;
        log(`[server ${state.key}] empty for ${minutes(IDLE_MS)}: stopping it (its process keeps server ${worker.key})`);
        worker.servers.delete(state.key);
        if (workers.get(state.key) === worker) workers.delete(state.key);
        sendTo(worker, { type: "stop-server", key: state.key });
      }
      if (worker.players.size || !worker.emptySince || isBusy(worker.key) || worker.servers.size > 1) continue;
      const empty = Date.now() - worker.emptySince;
      if (worker.key.includes(":")) {
        if (empty < IDLE_MS) continue;
        log(`[server ${worker.key}] empty for ${minutes(IDLE_MS)}: stopping it`);
        worker.retiring = true;
        sendTo(worker, { type: "shutdown" });
      } else if (worker.used && empty >= RESTART_MS) restart(worker);
    }
  }, SWEEP_MS);
  sweep.unref?.();

  /**
   * Passes a player's WebSocket (an HTTP upgrade that the main process has
   * already checked) through to the server's process.
   */
  async function proxy(target, req, socket, head) {
    // A process (from its routing number), or the server that takes joins now.
    const worker = typeof target === "object" ? target : workers.get(String(target));
    const fail = (status) => { try { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); } catch {} };
    if (!worker) return fail("503 Service Unavailable");
    let port;
    try { port = await Promise.race([worker.port, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 20000))]); }
    catch { return fail("503 Service Unavailable"); }
    if (socket.destroyed) return;
    const upstream = connect(port, "127.0.0.1");
    upstream.setNoDelay(true);
    socket.setNoDelay(true);
    upstream.once("connect", () => {
      // The request again, as the browser sent it, plus the proof that it came through the main process.
      // Only ?lite=1 (a phone's connection: it gets the lite initial data) and its ?perfopts= (the Performance mode switches: letters
      // and commas) go on; the token and the routing number were checked here.
      const perfopts = /[?&]perfopts=((?:[a-z]|%2C|,){1,64})(&|$)/i.exec(req.url ?? "")?.[1]?.replace(/%2C/gi, ",").toLowerCase();
      const lite = /[?&]lite=1(&|$)/.test(req.url ?? "") ? `?lite=1${perfopts && /^[a-z,]+$/.test(perfopts) ? `&perfopts=${perfopts}` : ""}` : "";
      const lines = [`${req.method} /rna${lite} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (/^x-game-internal$/i.test(req.rawHeaders[i])) continue;
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`X-Game-Internal: ${secret}`);
      upstream.write(lines.join("\r\n") + "\r\n\r\n");
      if (head?.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    const close = () => { socket.destroy(); upstream.destroy(); };
    upstream.on("error", close);
    socket.on("error", close); // the game process logs why each session ended (native/net socket.rs)
    upstream.on("close", close);
    socket.on("close", close);
  }

  return {
    secret, ensure, send, proxy,
    /** The random id of the process now serving server key (null when there is none). */
    jobIdOf: (key) => {
      key = String(key);
      const worker = workers.get(key);
      if (!worker) return null;
      let id = worker.jobs.get(key); // (made when first asked for, new with each process)
      if (!id) { id = randomJobId(); worker.jobs.set(key, id); }
      return id;
    },
    /** True while server key's process runs and its server is ready for players (false while it starts, or with no process). */
    isUp: (key) => Boolean(workers.get(String(key))?.servers.get(String(key))?.up),
    /** Resolves true once server key is ready for players (false if its process ended). */
    ready: (key) => serverState(ensure(key), String(key)).ready,
    /** The process a routing number from /rna?port= belongs to, or null. */
    workerOfRoute: (route) => routes.get(Number(route)) ?? null,
    routeOf: (key) => ensure(key).route,
    broadcast(message) { for (const worker of new Set(workers.values())) sendTo(worker, message); },
    /** Players per server key, for choosing a server. */
    loads() { const out = new Map(); for (const [key, worker] of workers) out.set(key, worker.servers.get(key)?.players.size ?? 0); return out; },
    list: () => [...new Set(workers.values())].map((w) => ({ server: w.key, servers: [...w.servers.keys()], pid: w.child.pid, engine: w.engine, players: w.players.size, restarting: Boolean(w.replacing), ...(w.stats ?? {}) })),
    /** Every server runs its BindToClose handlers, saves and ends. */
    shutdown(timeoutMs = 32000) {
      stopping = true;
      clearInterval(sweep);
      const all = [...new Set(routes.values())].map((worker) => new Promise((resolve) => {
        if (worker.stopped) return resolve();
        worker.child.once("exit", resolve);
        if (!sendTo(worker, { type: "shutdown" })) { try { worker.child.kill(); } catch {} }
      }));
      return Promise.race([Promise.all(all), new Promise((resolve) => setTimeout(resolve, timeoutMs))])
        .then(() => { for (const worker of new Set(routes.values())) { try { worker.child.kill(); } catch {} } });
    }
  };
}
