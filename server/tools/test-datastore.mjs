// DataStore persistence check: runs a Luau script against a
// fresh runtime twice with the same data file; the second run must see what
// the first saved; then a file in the format from before (data/datastores of
// older servers: no version, plain values) must load.
//   node tools/test-datastore.mjs
//   GAME_ENGINE=rust node tools/test-datastore.mjs   (the Rust runtime: native/target/release/run-script)
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlaceSource } from "../gameserver/place-source.mjs";
import { ServerDataModel, LuauRuntime } from "../gameserver/server-runtime.mjs";

const SCRIPT = `
local store = game:GetService("DataStoreService"):GetDataStore("Test")
local visits = store:UpdateAsync("visits", function(old) return (old or 0) + 1 end)
store:SetAsync("profile", { name = "local", items = { "sword", "trowel" } })
local board = game:GetService("DataStoreService"):GetOrderedDataStore("Wins")
board:SetAsync("a", 3) board:SetAsync("b", 7) board:SetAsync("c", 5)
local top = board:GetSortedAsync(false, 2):GetCurrentPage()
local profile = store:GetAsync("profile")
print("[ds] visits", visits, "profile", profile.name, #profile.items, "top", top[1].key, top[1].value, top[2].key)
`;
const dir = mkdtempSync(join(tmpdir(), "datastore-"));
const dataFile = join(dir, "test.json");
const PLACE = fileURLToPath(new URL("./capture/test-place/PrivateServerTest.rbxlx", import.meta.url));
const RUST = process.env.GAME_ENGINE === "rust";
const source = RUST ? null : await loadPlaceSource(PLACE);
/** The Rust runtime: one script against the place, its log lines. */
function runRust(script, file) {
  const bin = fileURLToPath(new URL(`../native/target/release/run-script${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
  const scriptFile = join(dir, "script.luau");
  writeFileSync(scriptFile, script);
  const r = spawnSync(bin, [PLACE, scriptFile, "--data", file, "--until", "[ds]", "--seconds", "8"], { encoding: "utf8" });
  const lines = (r.stdout ?? "").split("\n");
  return lines.find((l) => l.includes("[ds]") || l.includes("error")) ?? `no output ${r.error?.message ?? r.stderr ?? ""}`;
}
async function run(script = SCRIPT, file = dataFile) {
  if (RUST) return runRust(script, file);
  const lines = [];
  const model = new ServerDataModel([source.roots.find((r) => r.ClassName === "Workspace")]);
  const runtime = new LuauRuntime(model, { log: (l) => lines.push(l), dataFile: file });
  await runtime.start();
  const node = model.newInstance("Script");
  node.props.set("Source", script);
  model.setParent(node, model.service("Workspace"));
  runtime.runScript(node);
  for (let i = 0; i < 40 && !lines.some((l) => l.includes("[ds]") || l.includes("error")); i++) await new Promise((r) => setTimeout(r, 100));
  runtime.stop();
  return lines.find((l) => l.includes("[ds]") || l.includes("error")) ?? "no output";
}
const first = await run(), second = await run();
// The format from before (no version: { id: { key: value } }), as older servers wrote data/datastores.
const legacyFile = join(dir, "legacy.json");
writeFileSync(legacyFile, JSON.stringify({ "standard/TestStore/global": { key: 123 }, "standard/localStats/global": {} }, null, 1));
const legacy = await run(`print("[ds] legacy", game:GetService("DataStoreService"):GetDataStore("TestStore"):GetAsync("key"))`, legacyFile);
rmSync(dir, { recursive: true, force: true });
console.log(first);
console.log(second);
console.log(legacy);
const ok = /visits 1 profile local 2 top b 7 c/.test(first) && /visits 2 profile local 2 top b 7 c/.test(second);
console.log(ok ? "PASS  datastore    values survive a restart" : "FAIL  datastore");
const okLegacy = /\[ds\] legacy 123/.test(legacy);
console.log(okLegacy ? "PASS  datastore    a file in the format from before loads" : "FAIL  datastore    legacy file");
process.exit(ok && okLegacy ? 0 : 1);
