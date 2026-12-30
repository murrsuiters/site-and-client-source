// The game server (server/gameserver/) in a web worker, for one place and one
// player: the page's messages stand in for the player's WebSocket.
import { EventEmitter } from "events";
import { put, saves, readFileSync } from "./shims/fs.js";
import { setCompiler } from "./compiler.js";
import { setHost } from "./child.js";
import { robloxAssets } from "./roblox.js";

const NOOB = { headColor3: "F5CD30", leftArmColor3: "F5CD30", rightArmColor3: "F5CD30", torsoColor3: "0D69AC", leftLegColor3: "A4BD47", rightLegColor3: "A4BD47" };
const PLACE = 1818; // (the id whose file is PLACE_FILE: server/gameserver/place-files.mjs)
let parts = null, host = null, socket = null;
const tickets = new Map();
for (const level of ["log", "warn", "error"]) { const own = console[level].bind(console); console[level] = (...a) => { own(...a); postMessage({ log: a.map((v) => v?.stack ?? String(v)).join(" ").slice(0, 2000), level }); }; }

/** Roblox's assets for the server's own use, into its asset store (assets/). */
function assetStore(from) {
  const roblox = robloxAssets(from.relay, from.cookie);
  return async (id) => {
    const index = () => { try { return JSON.parse(readFileSync("/r/server/assets/index.json", "utf8")); } catch { return { ids: {} }; } };
    if (index().ids[id]) return true;
    const bytes = await roblox.asset(id);
    if (!bytes) return false;
    const hash = String(id).padStart(32, "0"), now = index(); // (a name of the right form: nothing here checks it)
    put(`/r/server/assets/blobs/${hash}`, bytes);
    now.ids[id] = { hash, size: bytes.length };
    put("/r/server/assets/index.json", new TextEncoder().encode(JSON.stringify(now)));
    return true;
  };
}
/** What the server needs before the place starts: the shapes of unions saved without them, and modules its scripts require by id. */
async function needed(path) {
  const { readPlace } = await import("../../../server/gameserver/place-reader.mjs"), ids = new Set(), seen = new Set(), stack = [...readPlace(path).result];
  while (stack.length) {
    const e = stack.pop();
    if (!e || seen.has(e)) continue;
    seen.add(e);
    const value = (key) => e.Properties?.[key]?.value;
    if (/Operation$/.test(e.ClassName) && !String(value("MeshData") ?? "").length) { const id = /(\d{3,})/.exec(String(value("AssetId") ?? ""))?.[1]; if (id) ids.add(id); }
    else if (/Script$/.test(e.ClassName)) for (const m of String(value("Source") ?? "").matchAll(/require\s*\(?\s*(\d{4,})/g)) ids.add(m[1]);
    for (const child of e.Children ?? []) stack.push(child);
  }
  return [...ids];
}

async function start({ files, modules, name, place, build, roblox }) {
  for (const [path, bytes] of files) put(path, bytes);
  setCompiler(await WebAssembly.compile(modules.compiler));
  setHost(await WebAssembly.compile(modules.server));
  const path = `/r/place/${name.replace(/[^\w.-]+/g, "_")}`;
  put(path, place);
  process.env.PLACE_FILE = path;
  saves((file, bytes) => postMessage({ save: file, bytes: bytes.slice() }));
  const [game, rna, session, control, datagrams] = await Promise.all([import("../../../server/gameserver/game-host.mjs"), import("../../../server/gameserver/rna.mjs"), import("../../../server/gameserver/rna-game.mjs"), import("../../../server/gameserver/rna-control.mjs"), import("../../../server/gameserver/datagrams.mjs")]);
  let fetchRoblox = null;
  if (roblox) {
    const store = assetStore(roblox);
    fetchRoblox = async (kind, key) => (kind === "asset" ? ((await store(String(key))) ? { value: true } : { error: "Roblox didn't give out this asset" }) : { error: "not in the offline client" });
    const ids = await needed(path).catch((error) => { console.warn(error); return []; });
    let here = 0;
    if (ids.length) await Promise.all(ids.map((id) => store(id).then(() => { postMessage({ step: `${++here} of ${ids.length} shapes and modules from Roblox` }); })));
  }
  parts = { rna, session, control, datagrams };
  host = game.createGameHost({ root: "/r", tickets, fetchRoblox });
  const prepared = await host.preparePlace(String(PLACE), build);
  if (!prepared) throw new Error("The file could not be read as a Roblox place.");
  await prepared.runtime()?.scriptsStarted;
  await prepared.warmed;
  postMessage({ ready: true, summary: prepared.summary });
}
function connect(userName, build) {
  const { rna, session: game, control, datagrams } = parts;
  tickets.set("local", { placeId: PLACE, origin: "local", expiresAt: Date.now() + 60_000, userId: 1, userName, displayName: userName, avatar: { bodyColor3s: NOOB, assets: [], models: [] } });
  socket = Object.assign(new EventEmitter(), { req: { headers: { origin: "local" }, url: "/rna?lite=1" }, remoteAddress: "local", socket: { writableLength: 0, destroy() {} },
    send(bytes) { const own = new Uint8Array(bytes); postMessage({ frame: own.buffer }, [own.buffer]); },
    close(code = 1000, reason = "") { if (!socket) return; const s = socket; socket = null; s.emit("close", code, reason); postMessage({ closed: true }); } });
  const session = new rna.RnaSession(socket, { log: () => {} });
  game.attachRnaGame(session, { acceptTicket: host.acceptRnaJoinTicket, preparePlace: (key) => host.preparePlace(key, build) });
  datagrams.attachDatagramPing(session);
  control.attachRnaControl(session);
}
let build = null;
onmessage = ({ data }) => {
  if (data.frame) socket?.emit("message", new Uint8Array(data.frame), true);
  else if (data.start) { build = data.start.build; start(data.start).catch((error) => { console.error(error); postMessage({ fail: String(error.message ?? error) }); }); }
  else if (data.connect) connect(data.connect, build);
  else if (data.close) { socket?.close(); host?.saveDataStores(); }
};
