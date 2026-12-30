// A place's join as the Node.js server builds it, without a server process
// (place-source.mjs loadPlaceSource + world-replication.mjs
// buildWorldReplication, SERVER_SCRIPTS=0): the records the first player
// gets, in rna-game.mjs's order (world packets, terrain, the prebuilt
// character, completion, service properties), one hex line each, for
// native/replication/tests/join.rs.
//
//   node tools/rust/join-vectors.mjs <placeId>
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.env.SERVER_SCRIPTS = "0";
process.env.JOIN_DUMP = "0";
const gs = (f) => join(ROOT, "gameserver", f);
const log = console.log;
console.log = () => {};
console.warn = () => {};
const { loadPlaceSource } = await import(gs("place-source.mjs"));
const { buildWorldReplication } = await import(gs("world-replication.mjs"));
const { placeFileFor } = await import(gs("place-files.mjs"));
const { legacyPhysics } = await import(gs("game-host.mjs"));
const place = Number(process.argv[2] ?? 9000100);
const source = await loadPlaceSource(await placeFileFor(place));
const world = await buildWorldReplication(source, "version-1ef59424f70d4932", { canary: false, dropHeight: 0, legacyPhysics: legacyPhysics(place) });
const out = [...world.packets, ...world.terrainPackets(), world.character, world.completion];
const items = world.serviceItems();
for (let i = 0; i < items.length; i += 64) out.push(world.liveItems(items.slice(i, i + 64)));
log(out.map((p) => Buffer.from(p).toString("hex")).join("\n"));
