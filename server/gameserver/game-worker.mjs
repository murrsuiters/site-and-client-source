// A game server's own process (GAME_PROCESSES=1; gameserver/server-pool.mjs
// starts it with GAME_WORKER=<server key>). It runs that one server: the
// place, its scripts and its players' sessions (gameserver/game-host.mjs).
// Players' WebSockets come from the main process only, which checked them;
// the pages, the web APIs, the site, the engine files and the asset store
// stay in the main process, so this one loads only the game.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGameHost, memoryReport, releaseMemory } from "./game-host.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER_KEY = process.env.GAME_WORKER;
if (!WORKER_KEY) throw new Error("game-worker.mjs runs as a game server's process (GAME_WORKER=<server key>)");

// Presence on the public site (who is in which game), as the main process would send it.
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN ?? "").replace(/\/+$/, "");
const HOST_KEY = (() => {
  if (!PUBLIC_ORIGIN) return null;
  try { return readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt"), "utf8").trim() || null; } catch { return null; }
})();
function toSite(path, body) {
  if (!PUBLIC_ORIGIN || !HOST_KEY) return Promise.resolve();
  return fetch(PUBLIC_ORIGIN + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Reggie-Key": HOST_KEY }, body: JSON.stringify(body) })
    .then((r) => r.text()).catch((error) => console.log(`[site] ${path}: ${error.message}`));
}

// Catalog items and Roblox users the scripts ask for: the main process gets
// them (gameserver/roblox-fetch.mjs) and answers with "fetched".
const fetches = new Map(); // "kind:key" -> [resolve, ...]
function fetchRoblox(kind, key) {
  if (!process.send) return Promise.resolve({ error: "this server can't reach Roblox" });
  const id = `${kind}:${key}`;
  return new Promise((resolve) => {
    const waiting = fetches.get(id);
    if (waiting) return void waiting.push(resolve);
    fetches.set(id, [resolve]);
    process.send({ type: "fetch", kind, key: String(key) });
  });
}

// Join tickets the main process issued for this server.
const tickets = new Map();
const host = createGameHost({
  root: ROOT, tickets, toSite, fetchRoblox,
  onJoined: (ticket, entry) => process.send?.({ type: "joined", ticket, userId: entry.userId, placeId: Number(entry.placeId), server: entry.server, userName: entry.userName }),
  // The ticket says which join left: the same account may have joined again since (server.mjs).
  onLeft: (entry, ticket) => process.send?.({ type: "left", userId: entry.userId, ticket })
});

/** Connections come through the main process, which checked the player's token and adds this secret. */
function authorizeRna(req) {
  const given = String(req.headers["x-game-internal"] ?? ""), secret = process.env.GAME_INTERNAL_SECRET ?? "";
  return secret.length > 0 && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

// Players leave and game:BindToClose handlers run before the process ends.
let closing = null;
function shutdownAll() {
  closing ??= Promise.race([host.shutdown(), new Promise((done) => setTimeout(done, 34000))]).then(() => { host.saveDataStores(); });
  return closing;
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.once(signal, () => { void shutdownAll().then(() => process.exit(0)); });
process.once("exit", () => host.saveDataStores());

process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "ticket") {
    const now = Date.now();
    for (const [ticket, entry] of tickets) if (entry.expiresAt <= now) tickets.delete(ticket);
    tickets.set(message.ticket, message.entry);
  } else if (message.type === "fetched") {
    const id = `${message.kind}:${message.key}`;
    const waiting = fetches.get(id) ?? [];
    fetches.delete(id);
    for (const resolve of waiting) resolve("value" in message ? { value: message.value } : { error: message.error ?? "no answer" });
  } else if (message.type === "kick") host.kickPlayer(message.userId, message.reason);
  else if (message.type === "friend") host.friendNotify(message.change);
  else if (message.type === "shutdown") void shutdownAll().then(() => process.exit(0));
  // Another server of this place, in this process (K.9: it shares the place as read).
  else if (message.type === "start") void startServer(String(message.key)).catch((error) => console.error(`[server ${message.key}] could not start: ${error.stack ?? error.message}`));
  else if (message.type === "stop-server") void host.stopServer(String(message.key)).then(() => console.log(`[server ${message.key}] stopped`));
  // /api/servers?gc=1 (this PC only): memory after a full collection, to compare like with like.
  else if (message.type === "gc") void (async () => {
    try { globalThis.gc?.({ type: "major", execution: "sync", flavor: "last-resort" }); } catch { globalThis.gc?.(); }
    const m = process.memoryUsage();
    const latest = host.latestPlace;
    const model = latest?.runtime?.()?.model;
    let destroyed = 0;
    for (const node of model?.nodes.values() ?? []) if (node.destroyed) destroyed++;
    // Leftovers of players who left (MEMORY_REPORT): connection objects still alive.
    const counts = {};
    if (process.env.MEMORY_REPORT) {
      const v8 = await import("node:v8");
      const { RnaSession } = await import("./rna.mjs");
      try { counts.sessionsAlive = v8.queryObjects(RnaSession, { format: "count" }); } catch {}
    }
    process.send?.({ type: "stats", memoryMb: Math.round(m.rss / 1048576), heapMb: Math.round(m.heapUsed / 1048576),
      buffersMb: Math.round(m.arrayBuffers / 1048576), collected: true, nodes: model?.nodes.size ?? 0, destroyed,
      listeners: model?.listeners?.length ?? 0, changeListeners: model?.changeListeners?.size ?? 0, clients: latest?.runtime?.()?.clients?.size ?? 0,
      ...counts, relay: latest?.movement?.stats ?? null });
  })();
});
// The main process went away: this server ends with it.
process.on("disconnect", () => { void shutdownAll().then(() => process.exit(0)); });
process.send?.({ type: "hello" });
setInterval(() => {
  const m = process.memoryUsage();
  process.send?.({ type: "stats", memoryMb: Math.round(m.rss / 1048576), heapMb: Math.round(m.heapUsed / 1048576), relay: host.latestPlace?.movement?.stats ?? null });
}, 10_000).unref();

/** Loads a server of this process and tells the main process when it is ready for players. */
let manifest = null;
async function startServer(key, started = Date.now()) {
  const prepared = await host.preparePlace(key, manifest?.upload);
  await prepared?.runtime?.()?.scriptsStarted;
  await prepared?.warmed;
  releaseMemory(`server ${key}`);
  if (process.env.MEMORY_REPORT) memoryReport(key, prepared);
  process.send?.({ type: "ready", key, seconds: ((Date.now() - started) / 1000).toFixed(1) });
}

await mkdir(join(ROOT, "logs"), { recursive: true });
// Only the game: the main process sends players' connections here (plain HTTP gets nothing).
const server = createServer((req, res) => { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("game server"); });
server.listen(0, "127.0.0.1", async () => {
  process.send?.({ type: "listening", port: server.address().port });
  const started = Date.now();
  try {
    manifest = await host.readManifest();
    await host.start({ port: 0, host: "127.0.0.1", httpServer: server, authorizeRna,
      preparePlace: (key) => host.preparePlace(key, manifest?.upload), logPath: null, captureDir: null, onLog: (line) => console.log(line) });
    await startServer(WORKER_KEY, started);
  } catch (error) {
    console.error(`[server ${WORKER_KEY}] could not start: ${error.stack ?? error.message}`);
    process.exit(1);
  }
});
