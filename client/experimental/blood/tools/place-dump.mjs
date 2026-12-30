// node client/experimental/blood/tools/place-dump.mjs <engine.wasm> <place> : the dump server/tools/rust/place-dump.mjs prints, by the Blood reader.
import { readFileSync, writeSync, readdirSync } from "node:fs";
import { loadEngine } from "./engine.mjs";
const dir = new URL("../../../../server/gameserver/schema/", import.meta.url);
const engine = await loadEngine(readFileSync(process.argv[2]));
const file = readFileSync(process.argv[3]), schema = readFileSync(new URL(readdirSync(dir).find((f) => f.endsWith(".bin")), dir));
const t = performance.now(), place = engine.openPlace(file, schema);
console.error(`${engine.countPlace(place)} instances in ${Math.round(performance.now() - t)} ms, ${Math.round(engine.memory() / 1048576)} MB`);
for (const piece of engine.dumpPlace(place)) for (let at = 0; at < piece.length;) { try { at += writeSync(1, piece, at); } catch (error) { if (error.code !== "EAGAIN") throw error; } }
