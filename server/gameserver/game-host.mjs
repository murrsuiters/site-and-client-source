// The game side of the server: places loaded into a DataModel, their server
// scripts, and the players' sessions in them. server.mjs uses it in its own
// process (the default), and each game server's own process
// (gameserver/game-worker.mjs, GAME_PROCESSES=1) uses it alone, without the
// site, the engine files or the web APIs, so that process holds only what a
// game server needs.
import { readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startGameServer } from "./index.mjs";
import { loadPlaceSource } from "./place-source.mjs";
import { buildWorldReplication } from "./world-replication.mjs";
import { prepareUnionsLater } from "./unions.mjs";
import { ServerDataModel, LuauRuntime } from "./server-runtime.mjs";
import { placeFileFor } from "./place-files.mjs";

// Places built before network ownership, whose server scripts set velocities
// on player characters. VELOCITY_RELAY=1/0 forces legacy physics on or off.
const LEGACY_PHYSICS_PLACES = new Set([1818]);
export function legacyPhysics(placeId) {
  if (process.env.VELOCITY_RELAY === "1") return true;
  if (process.env.VELOCITY_RELAY === "0") return false;
  return LEGACY_PHYSICS_PLACES.has(Number(placeId)) && !(Number(placeId) === 1818 && process.env.PLACE_FILE);
}

// A server of a place (5.18): "<placeId>" is its first server, "<placeId>:<n>"
// the n-th, started when the ones before it are full. Each has its own
// DataModel and scripts.
export const placeOfServer = (key) => Number(String(key).split(":")[0]);

/**
 * After a place is loaded, the memory the load needed and no longer does
 * goes back to the system now instead of a minute or two later (V8's
 * last-resort collection; needs node --expose-gc, which Host Online and the
 * game server processes use).
 */
export function releaseMemory(label) {
  if (typeof globalThis.gc !== "function") return;
  const before = process.memoryUsage().rss;
  try { globalThis.gc({ type: "major", execution: "sync", flavor: "last-resort" }); } catch { try { globalThis.gc(); } catch {} }
  console.log(`[memory] ${label}: ${Math.round(before / 1048576)} MB -> ${Math.round(process.memoryUsage().rss / 1048576)} MB after loading`);
}
/** MEMORY_REPORT=1: memory after each stage of loading a place (after a collection, with node --expose-gc). */
function memoryStage(placeId, label) {
  if (!process.env.MEMORY_REPORT) return;
  if (typeof globalThis.gc === "function") { globalThis.gc(); globalThis.gc(); }
  const m = process.memoryUsage(), mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
  console.log(`[memory] ${placeId} ${label}: rss ${mb(m.rss)}, heap ${mb(m.heapUsed)}, buffers ${mb(m.arrayBuffers)}`);
}

/**
 * root: the server's folder. tickets: join tickets by ticket (the main
 * process issues them). identitiesInUse, inGame, activeJoins, knownNames:
 * the players, shared with server.mjs when it runs the games itself.
 * toSite(path, body): presence calls to the public site. onJoined / onLeft:
 * a player's session started or ended here (the game server's own process
 * tells the main process).
 */
export function createGameHost({ root, tickets, identitiesInUse = new Set(), inGame = new Map(), activeJoins = new Map(), knownNames = new Map(),
  toSite = () => Promise.resolve(), onJoined = () => {}, onLeft = () => {}, fetchRoblox = null }) {
  const LOGS = join(root, "logs");
  // CANARY=1 adds a ReplicatedFirst LocalScript; DROP_HEIGHT spawns the rig in the air.
  // SCRIPT_SOURCE / SCRIPT_SOURCE_WIRE are read by gameserver/script-codec.mjs.
  const REPLICATION_OPTIONS = {
    canary: process.env.CANARY === "1",
    dropHeight: Number(process.env.DROP_HEIGHT || 0)
  };
  // Prepared places by server key (3.7): Promise of { summary, ...world, runtime() }.
  const preparedPlaces = new Map();
  // Server Scripts run in tools/luau-host when it is built (SERVER_SCRIPTS=0
  // disables), one runtime per place; serverRuntime is the latest (/api/game).
  let serverRuntime = null;
  let latestPlace = null;
  let game = null;
  // DataStores of every place are saved on exit.
  const allRuntimes = new Set();
  const saveDataStores = () => { for (const runtime of allRuntimes) runtime.saveDataStores(); };

  const readManifest = async () => {
    try { return JSON.parse(await readFile(join(root, "..", "client", "engine", "manifest.json"), "utf8")); } catch { return null; }
  };

  function startServerScripts(source, placeId) {
    if (process.env.SERVER_SCRIPTS === "0") return null;
    try {
      // The place's own roots plus the services the loader synthesized
      // (StarterPlayer, ReplicatedStorage, ...), as the same objects the
      // replicator binds, so live replication can find them.
      const synthesized = source.services.map((service) => service.instances[0].instance)
        .filter((rootInstance) => !source.roots.includes(rootInstance));
      // DataStores persist per place in data/datastores/ (3.10); DATASTORES=memory keeps them in memory.
      const dataFile = process.env.DATASTORES === "memory" ? null
        : join(root, "data", "datastores", `${String(placeId)}-${source.summary.file.replace(/[^\w.-]+/g, "_")}.json`);
      const runtime = new LuauRuntime(new ServerDataModel([...source.roots, ...synthesized], { packed: source.packed }), {
        log: (line) => console.log(Number(placeId) === 1818 ? line : line.replace(/^\[luau/, `[luau ${placeId}`)), dataFile, placeId: Number(placeId) });
      allRuntimes.add(runtime);
      serverRuntime = runtime;
      // Players:GetNameFromUserIdAsync / GetUserIdFromNameAsync for people who aren't in this game.
      runtime.lookupUser = (key) => typeof key === "number" ? knownNames.get(key) ?? null
        : [...knownNames].find(([, name]) => name.toLowerCase() === key.toLowerCase())?.[0] ?? null;
      // Catalog items and Roblox users the scripts ask for (gameserver/roblox-fetch.mjs, in the main process).
      runtime.fetchRoblox = fetchRoblox;
      // Players join only once the scripts have run long enough to connect
      // their handlers (LeaderboardV3 listens on Players.ChildAdded); joining
      // earlier fired the event before anything was listening.
      // Legacy physics (per place, see LEGACY_PHYSICS_PLACES): server velocity
      // writes on client-owned parts. Real Roblox ignores them (the owner keeps
      // its simulated velocity), and so does this server by default. Places
      // built before network ownership rely on them (Crossroads' trampolines set
      // Torso.Velocity on the server), so for those the server also drops a
      // short-lived __ServerVelocity / __ServerRotVelocity Vector3Value under the
      // part, which tools/client-scripts/velocity-relay (in PlayerScripts) applies.
      if (legacyPhysics(placeId)) {
        const relayKeys = { Velocity: "__ServerVelocity", AssemblyLinearVelocity: "__ServerVelocity",
          RotVelocity: "__ServerRotVelocity", AssemblyAngularVelocity: "__ServerRotVelocity" };
        runtime.model.onChange((change, node) => {
          const name = change.kind === "prop" && relayKeys[change.key];
          if (!name || !(Number(node.props.get("NetworkOwnerV3")) > 1)) return;
          const value = node.props.get(change.key);
          if (!Array.isArray(value)) return;
          const carrier = runtime.model.newInstance("Vector3Value");
          carrier.props.set("Name", name);
          carrier.props.set("Value", [...value]);
          runtime.model.setParent(carrier, node);
          setTimeout(() => runtime.externalTimer({ k: "carrier", node: carrier.id }, () => runtime.model.setParent(carrier, null)), 1000);
        });
      }
      // SERVER_SET=Name=Value,... overrides the Value of every place instance
      // with that name before the scripts run (tests, e.g. RegenerationTime=20).
      for (const pair of (process.env.SERVER_SET || "").split(",").filter(Boolean)) {
        const [name, value] = pair.split("=");
        for (const node of runtime.model.nodes.values()) {
          if (node.name === name && node.props.has("Value")) node.props.set("Value", Number.isNaN(Number(value)) ? value : Number(value));
        }
      }
      runtime.scriptsStarted = runtime.start()
        // SERVER_FIRST_SCRIPT=<file>|...: Luau sources run as server Scripts BEFORE the place's own scripts (a game's
        // fixes that must be in place before its scripts start: tools/server-scripts/ohio, rf-relay; server-pool.mjs).
        .then(async () => {
          const files = (process.env.SERVER_FIRST_SCRIPT || "").split("|").filter(Boolean);
          for (const [i, file] of files.entries()) {
            const source = await readFile(file, "utf8");
            runtime.addServerScript(i === 0 ? "FirstScript" : `FirstScript${i + 1}`, source, runtime.model.service("ServerScriptService") ?? runtime.model.service("Workspace"));
          }
        })
        .then(() => console.log(`[luau] running ${runtime.runServerScripts()} server scripts`))
        // The built-in server CoreScript (gameserver/core-server.luau).
        .then(async () => {
          const source = await readFile(join(root, "gameserver", "core-server.luau"), "utf8");
          runtime.addServerScript("PrivateServerCore", source, runtime.model.service("ServerScriptService") ?? runtime.model.service("Workspace"));
        })
        // SERVER_TEST_SCRIPT=<file>: also run this Luau source as a server Script
        // in ServerScriptService (tests).
        .then(async () => {
          if (!process.env.SERVER_TEST_SCRIPT) return;
          // Several files can be listed, separated by "|" (the rooms script and Cmdr, server-pool.mjs): TestScript, TestScript2, ...
          const files = process.env.SERVER_TEST_SCRIPT.split("|").filter(Boolean);
          for (const [i, file] of files.entries()) {
            const source = await readFile(file, "utf8");
            runtime.addServerScript(i === 0 ? "TestScript" : `TestScript${i + 1}`, source, runtime.model.service("ServerScriptService") ?? runtime.model.service("Workspace"));
          }
        })
        .then(() => runtime.settled())
        // game.Loaded, once every script has run to its first wait (as a client fires it once
        // loaded): GOATED(ECH)'s PlayerCollisionAndSounds starts with game.Loaded:Wait() and
        // otherwise never removes a leaving player's bot.
        .then(() => runtime.model.emit(runtime.model.root, "Loaded", []))
        .then(() => new Promise((done) => setTimeout(done, 500)))
        .catch((error) => console.log(`[luau] not started: ${error.message}`));
      return runtime;
    } catch (error) {
      console.log(`[luau] not started: ${error.message}`);
      return null;
    }
  }

  /** The server's place, loaded in this process (once per server key). */
  function preparePlace(key, build) {
    key = String(key);
    if (!preparedPlaces.has(key)) preparedPlaces.set(key, preparePlaceFile(placeOfServer(key), build, key));
    return preparedPlaces.get(key);
  }

  // Servers of one place in this process share the place as read (K.9):
  // the file's instances (whose values every server's DataModel shares copy
  // on write), the initial data for joining players and the packed
  // ServerStorage. Each server has its own DataModel, scripts (and
  // luau-host), sessions and later changes. placeId -> Promise of
  // { source, world, models } (models: every DataModel built from it).
  // SHARED_SERVERS=0 reads the place again for each server.
  const sharedPlaces = new Map();
  function readPlaceOnce(placeId, build, file, since) {
    const key = process.env.SHARED_SERVERS === "0" ? `${placeId}:${Math.random()}` : String(placeId);
    if (!sharedPlaces.has(key)) sharedPlaces.set(key, (async () => {
      const source = await loadPlaceSource(file);
      console.log(`[place] ${placeId}: file read in ${since()}`);
      memoryStage(placeId, "place file parsed");
      // PLAYER_TAGS: places whose players get name tags (the admin panel's switch; server.mjs).
      const playerTags = (process.env.PLAYER_TAGS ?? "").split(",").map((p) => p.trim()).includes(String(placeId));
      const world = await buildWorldReplication(source, build, { ...REPLICATION_OPTIONS, legacyPhysics: legacyPhysics(placeId), playerTags });
      console.log(`[place] ${placeId}: replication data at ${since()}`);
      memoryStage(placeId, "replication data built");
      // D1 join dump: every record we send, with the property names encoded.
      await writeFile(join(LOGS, "join-dump.json"), JSON.stringify({
        summary: source.summary, options: REPLICATION_OPTIONS, globals: world.globals,
        skippedClasses: world.skippedClasses, records: world.report
      }, null, 1)).catch(() => {});
      // Only that dump reads the report (GOATED(ECH): 49,000 entries, 20 MB).
      world.report.length = 0;
      // Encoder coverage (3.2): properties the client never gets, most common first.
      const { coverage } = await import("./world-replication.mjs");
      const rows = [...coverage].sort((a, b) => b[1].count - a[1].count)
        .map(([key, e]) => `${String(e.count).padStart(7)}  ${key.padEnd(48)} ${e.reason}`);
      await writeFile(join(LOGS, `encoder-report-${placeId}.txt`), `Properties not sent to the client (place ${placeId}, all places loaded so far)\n${rows.join("\n")}\n`).catch(() => {});
      const shared = { source, world, models: new Set(), servers: 0 };
      // Packed unions (ServerStorage, packed-storage.mjs): their shared-string
      // keys, in the background, before any copy of them is encoded.
      const packedPayloads = source.packed?.takeUnionPayloads() ?? [];
      shared.packedKeys = (async () => {
        for (let i = 0; i < packedPayloads.length; i += 200) { await world.prepareSharedKeys(packedPayloads.slice(i, i + 200)); await new Promise((r) => setImmediate(r)); }
      })().catch((error) => console.log(`[place] ${placeId}: packed unions: ${error.message}`));
      // Unions in ServerStorage etc. (maps, morphs): their geometry, in the
      // background, into the parsed instances and every server's copies, so a
      // map cloned into Workspace later has it. (The parsed instances stay:
      // their values are shared with the servers' DataModels, and a later
      // server of the place is built from them.)
      if (world.unionsLater?.length) {
        const started = Date.now();
        void prepareUnionsLater(world.unionsLater, {
          onFill: (instance, key, value) => { for (const model of shared.models) model.bySource.get(instance)?.props.set(key, value); }
        }).then((stats) => console.log(`[place] ${placeId}: ${stats.filled} more unions ready in ${((Date.now() - started) / 1000).toFixed(1)} s (${stats.missing} without geometry)`))
          .catch((error) => console.log(`[place] ${placeId}: unions: ${error.message}`));
      }
      return shared;
    })().catch((error) => { sharedPlaces.delete(key); throw error; }));
    return sharedPlaces.get(key);
  }

  async function preparePlaceFile(placeId, build, serverKey = String(placeId)) {
    const file = await placeFileFor(placeId);
    if (!file) return null; // unknown place: the join gets the empty join data
    let runtime = null;
    const t0 = Date.now();
    const since = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
    memoryStage(placeId, "before loading");
    return readPlaceOnce(placeId, build, file, since)
      .then(async (shared) => {
        const { source, world } = shared;
        const first = shared.servers++ === 0;
        if (!first) console.log(`[place] ${placeId}: server ${serverKey} shares the place already read in this process`);
        // Sessions read the runtime lazily: it starts asynchronously.
        const prepared = { placeId, summary: source.summary, ...world, looseParts: new Set(source.looseParts ?? []), runtime: () => runtime };
        // The prebuilt local character (world.prebuiltLocal) goes to the first server's first player only.
        if (!first) prepared.prebuiltTaken = true;
        runtime = startServerScripts(source, placeId);
        if (runtime) { serverRuntime = runtime; shared.models.add(runtime.model); }
        console.log(`[place] ${placeId}: server DataModel at ${since()}`);
        // Once the scripts have built what they build at startup (NepGame's
        // morph copies), its records are encoded once for every joining player.
        prepared.warmed = runtime?.scriptsStarted?.then(async () => {
          console.log(`[place] ${placeId}: server scripts started at ${since()}`);
          memoryStage(placeId, "server scripts started");
          await shared.packedKeys;
          if (process.env.LIVE_REPLICATION === "0" || process.env.WARM_RECORDS === "0") return;
          const { warmRecords } = await import("./live-replication.mjs");
          // The object sessions get (live state and caches hang off it).
          await warmRecords(prepared, runtime.model, { log: (line) => console.log(`[place] ${placeId}: ${line}`),
            trace: runtime.trace ? (entry) => runtime.trace({ t: "live", ...entry }) : null });
          memoryStage(placeId, "records for joining players encoded");
        });
        prepared.stop = () => { shared.models.delete(runtime?.model); shared.servers--; };
        console.log(`[place] ${placeId}: ${source.summary.file} (${source.summary.clientDescendants} client-visible instances)`);
        latestPlace = prepared;
        return prepared;
      })
      .catch((error) => {
        preparedPlaces.delete(serverKey);
        throw error;
      });
  }

  /** Ends one server of this process (its scripts and luau-host; players should have left). */
  async function stopServer(key) {
    key = String(key);
    const prepared = await preparedPlaces.get(key)?.catch(() => null);
    preparedPlaces.delete(key);
    const runtime = prepared?.runtime?.();
    if (runtime) {
      await runtime.shutdown().catch(() => {});
      runtime.stop(); // saves its DataStores and ends its luau-host
      allRuntimes.delete(runtime);
    }
    prepared?.stop?.();
    if (latestPlace === prepared) latestPlace = null;
    if (serverRuntime === runtime) serverRuntime = null;
  }

  /**
   * A player's join ticket is used: the session that presented it gets its
   * Player and character in the server's DataModel once the place is ready.
   */
  function acceptRnaJoinTicket(ticket, origin) {
    const entry = tickets.get(ticket);
    if (!entry || entry.origin !== origin) return null;
    tickets.delete(ticket);
    if (entry.expiresAt <= Date.now()) return null;
    // The server scripts see the player join (Players.ChildAdded / PlayerAdded).
    // The runtime starts with the place, so wait for it before adding the player.
    // On the first join the place (and with it the runtime) is not prepared
    // yet, so prepare it here rather than reading the not-yet-set globals.
    let runtime = null;
    // The session picks this player's Player and character (3.3: one per
    // session) and calls join(local) once the place is ready.
    let joined;
    const local = new Promise((done) => { joined = done; });
    entry.join = (made) => joined(made);
    entry.server ??= String(entry.placeId);
    activeJoins.set(entry.userId, entry);
    entry.player = readManifest().then((manifest) => preparePlace(entry.server, manifest?.upload)).then(async (source) => {
      runtime = source?.runtime?.() ?? null;
      const made = await local;
      await runtime?.ready;
      await runtime?.scriptsStarted;
      return runtime?.addPlayer({ name: made.name, userId: made.userId, character: made.model, playerInstance: made.player, loaded: made.loaded, outfit: made.outfit,
        // For RPC_TRACE only: who joined, so a replay makes the same character.
        identity: { userName: entry.userName ?? null, displayName: entry.displayName ?? null, userId: entry.userId ?? null, avatar: entry.avatar ?? null, verified: Boolean(entry.verified) } });
    })
      .catch((error) => { console.log(`[luau] addPlayer failed: ${error.stack ?? error.message}`); return null; });
    // The session closed (left, or timed out): the player leaves the game (3.9).
    inGame.set(entry.userId, { placeId: Number(entry.placeId), gameId: `local-${entry.server}`, server: entry.server });
    onJoined(ticket, entry);
    toSite("/__host/presence", { userId: entry.userId, online: true, placeId: Number(entry.placeId), gameId: `local-${entry.server}`,
      name: entry.userName, displayName: entry.displayName ?? entry.userName });
    entry.leave = () => entry.player.then((player) => {
      if (player) runtime?.removePlayer(player);
      identitiesInUse.delete(entry.userId);
      inGame.delete(entry.userId);
      if (activeJoins.get(entry.userId) === entry) activeJoins.delete(entry.userId);
      toSite("/__host/presence", { userId: entry.userId, online: false });
      onLeft(entry, ticket);
    });
    return entry;
  }

  /** Ends the session of a player in a game here (a ban); false if there is none. */
  function kickPlayer(userId, reason) {
    const join = activeJoins.get(Number(userId));
    if (!join?.session || join.session.closed) return false;
    console.log(`[site] ${join.userName} removed from the game: ${String(reason ?? "").slice(0, 120)}`);
    try { join.session.sendClose(0, String(reason ?? "Removed").slice(0, 120)); } catch {}
    try { join.session.ws.close(); } catch {}
    return true;
  }

  return {
    preparePlace, stopServer, acceptRnaJoinTicket, kickPlayer, saveDataStores, readManifest,
    get serverRuntime() { return serverRuntime; },
    get latestPlace() { return latestPlace; },
    get game() { return game; },
    runtimes: allRuntimes,
    /** In-game notices (4.6) for every game here. */
    friendNotify(change) { for (const runtime of allRuntimes) runtime.friendNotify?.(change); },
    /** Players leave and game:BindToClose handlers run in every place here. */
    shutdown() { return Promise.all([...allRuntimes].map((runtime) => runtime.shutdown().catch(() => {}))); },
    /** The game server (RakNet, and players' WebSockets on httpServer). */
    async start(options) {
      game = await startGameServer({ acceptRnaJoinTicket, ...options });
      return game;
    }
  };
}

/** MEMORY_REPORT=1: what a prepared place holds in memory (start node with --expose-gc for the figures after a collection). */
export async function memoryReport(id, prepared) {
  const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
  const show = (label) => { const m = process.memoryUsage(); console.log(`[memory] ${id} ${label}: rss ${mb(m.rss)}, heap used ${mb(m.heapUsed)} of ${mb(m.heapTotal)}, external ${mb(m.external)}, buffers ${mb(m.arrayBuffers)}`); };
  show("as prepared");
  if (typeof globalThis.gc === "function") { globalThis.gc(); globalThis.gc(); show("after a collection"); }
  const bytesOf = (list) => { let n = 0; for (const b of list ?? []) n += b?.length ?? 0; return n; };
  const runtime = prepared?.runtime?.();
  const cache = prepared?.live?.records;
  let cacheBytes = 0;
  let cached = 0, sharedBytes = 0, sharedCount = 0;
  const distinct = new Map(), pools = new Set(); let pooledBytes = 0;
  const note = (buffer) => { if (buffer?.buffer && !pools.has(buffer.buffer)) { pools.add(buffer.buffer); pooledBytes += buffer.buffer.byteLength; } };
  if (cache && runtime) for (const node of runtime.model.nodes.values()) {
    const entry = cache.get(node);
    if (!entry) continue;
    cached++;
    const record = entry.record;
    const bytes = Buffer.isBuffer(record) ? record : record?.bytes;
    cacheBytes += bytes?.length ?? 0; note(bytes);
    for (const item of record?.shared ?? []) { sharedCount++; sharedBytes += item.payload?.length ?? 0; distinct.set(String(item.key), item.payload?.length ?? 0); note(item.payload); }
  }
  let distinctBytes = 0; for (const n of distinct.values()) distinctBytes += n;
  console.log(`[memory] ${id} cached records: ${cached}, ${mb(cacheBytes)} of record bytes; shared strings ${sharedCount} (${mb(sharedBytes)}), ${distinct.size} different (${mb(distinctBytes)}); ` +
    `ArrayBuffers behind them ${pools.size}, ${mb(pooledBytes)}`);
  let props = 0;
  if (runtime) for (const node of runtime.model.nodes.values()) props += node.props.size;
  // Linux: the largest memory regions as the kernel sees them.
  try {
    const regions = [];
    let current = null;
    for (const line of readFileSync("/proc/self/smaps", "utf8").split("\n")) {
      const head = /^([0-9a-f]+)-([0-9a-f]+) \S+ \S+ \S+ \S+\s*(.*)$/.exec(line);
      if (head) { current = { size: (parseInt(head[2], 16) - parseInt(head[1], 16)) / 1048576, name: head[3] || "[anon]", rss: 0 }; regions.push(current); continue; }
      const rss = /^Rss:\s+(\d+) kB/.exec(line);
      if (rss && current) current.rss = Number(rss[1]) / 1024;
    }
    const byName = new Map();
    for (const r of regions) { const e = byName.get(r.name) ?? { rss: 0, n: 0 }; e.rss += r.rss; e.n++; byName.set(r.name, e); }
    const top = [...byName].sort((a, b) => b[1].rss - a[1].rss).slice(0, 4).map(([name, e]) => `${name} ${e.rss.toFixed(0)} MB in ${e.n}`);
    const big = regions.filter((r) => r.name === "[anon]").sort((a, b) => b.rss - a.rss).slice(0, 6).map((r) => `${r.rss.toFixed(0)}/${r.size.toFixed(0)}`);
    const v8 = (await import("node:v8")).getHeapSpaceStatistics().map((sp) => `${sp.space_name.replace("_space", "")} ${(sp.space_size / 1048576).toFixed(0)}`).join(", ");
    console.log(`[memory] ${id} regions: ${top.join("; ")}; largest anonymous (resident/size MB): ${big.join(", ")}; V8 spaces MB: ${v8}`);
  } catch (error) { console.log(`[memory] regions: ${error.message}`); }
  // MEMORY_REPORT=3: what kinds of property values the server holds, and how many repeat.
  if (process.env.MEMORY_REPORT === "3" && runtime) {
    const kinds = new Map(); // kind -> { n, bytes, distinct: Set|Map }
    const add = (kind, bytes, key) => {
      const e = kinds.get(kind) ?? kinds.set(kind, { n: 0, bytes: 0, distinct: new Map() }).get(kind);
      e.n++; e.bytes += bytes;
      if (key !== undefined && e.distinct.size < 3e6) e.distinct.set(key, (e.distinct.get(key) ?? 0) + bytes);
    };
    const seenObjects = new Set();
    for (const node of runtime.model.nodes.values()) {
      for (const [prop, value] of node.props) {
        if (value === null || value === undefined || typeof value === "boolean") continue;
        if (typeof value === "number") { if (!Number.isInteger(value) || Math.abs(value) > 2 ** 30) add("number (boxed)", 16); continue; }
        if (typeof value === "string") { add(value.length > 200 ? "string > 200 chars" : "string", 16 + value.length, value.length > 200 ? `${value.length}:${value.slice(0, 64)}:${value.slice(-64)}` : value); continue; }
        if (seenObjects.has(value)) { add("object shared with another node", 0); continue; }
        seenObjects.add(value);
        if (Buffer.isBuffer(value)) { add("Buffer", value.length + 80); continue; }
        if (Array.isArray(value)) { add(`array of ${value.length} (${prop === "CFrame" ? "CFrame" : value.length === 3 ? "3" : "other"})`, 32 + 16 + value.length * 8, value.join(",")); continue; }
        add(`object (${value.constructor?.name ?? "?"})`, 64, undefined);
      }
    }
    for (const [kind, e] of [...kinds].sort((a, b) => b[1].bytes - a[1].bytes)) {
      const distinctCount = e.distinct.size;
      console.log(`[memory] ${id} values: ${kind.padEnd(32)} ${String(e.n).padStart(9)} values, ~${mb(e.bytes).padStart(7)}${distinctCount ? `, ${distinctCount} different` : ""}`);
    }
  }
  // MEMORY_REPORT=2: what each part costs, by freeing it and measuring (the place is unusable afterwards).
  if (process.env.MEMORY_REPORT === "2" && typeof globalThis.gc === "function") {
    const heap = () => { globalThis.gc(); globalThis.gc(); return process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers; };
    let before = heap();
    const step = (label, free) => { free(); const after = heap(); console.log(`[memory] ${id} freeing ${label}: ${mb(before - after)}`); before = after; };
    step("the record cache for joins", () => { if (prepared.live) prepared.live.records = new WeakMap(); });
    step("stand-in instances", () => { if (prepared.live) { prepared.live.standIns = new WeakMap(); } });
    step("the parsed place's property tables", () => { for (const instance of runtime?.model.bySource.keys() ?? []) { instance.Properties = undefined; instance.Attributes = undefined; } });
    step("the server's property values", () => { for (const node of runtime?.model.nodes.values() ?? []) node.props.clear(); });
    step("the server's objects", () => { runtime.model.nodes.clear(); runtime.model.bySource.clear(); runtime.model.root.children = []; });
    console.log(`[memory] ${id} what is left: ${mb(before)}`);
  }
  const packed = runtime?.model.packed?.stats(runtime.model.blobs);
  if (packed) console.log(`[memory] ${id} packed ServerStorage: ${packed.objects} objects in ${packed.blobs} blobs, ${mb(packed.data)} (${mb(packed.raw)} unpacked); ` +
    `${packed.unpacked} blobs unpacked (${packed.unpackedObjects} objects), ${packed.decoded} decodes`);
  console.log(`[memory] ${id} parts: DataModel ${runtime?.model.nodes.size ?? 0} nodes with ${props} property values; record cache ${cached} records, ${mb(cacheBytes)}; ` +
    `initial packets ${prepared?.packets?.length ?? 0}, ${mb(bytesOf(prepared?.packets))}; report ${prepared?.report?.length ?? 0} entries; initial parents ${prepared?.initialParents?.size ?? 0}`);
}
