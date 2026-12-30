// Runs a place's server Scripts in the Luau runtime without the client.
//   node tools/run-server-scripts.mjs [vendor/places/Crossroads.rbxl] [seconds]
import { readFileSync } from "node:fs";
import reader from "rbx-reader";
import { ServerDataModel, LuauRuntime } from "../gameserver/server-runtime.mjs";
import { parse } from "../gameserver/rbx-binary.mjs";

const path = process.argv[2] ?? "vendor/places/Crossroads.rbxl";
const seconds = Number(process.argv[3] ?? 8);
const { result } = parse(readFileSync(path));
const model = new ServerDataModel(result.filter((instance) => !instance.Parent));
const runtime = new LuauRuntime(model);
await runtime.start();
const count = runtime.runServerScripts();
console.log(`started ${count} server scripts from ${path}`);
await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const kinds = {};
for (const change of model.changes) kinds[change.kind] = (kinds[change.kind] ?? 0) + 1;
console.log("stats", JSON.stringify(runtime.stats), "changes", JSON.stringify(kinds));
console.log("Lighting.TimeOfDay", model.service("Lighting")?.props.get("TimeOfDay"));
runtime.stop();
