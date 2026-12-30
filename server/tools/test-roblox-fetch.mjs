// Catalog items and Roblox users fetched while a game runs
// (gameserver/roblox-fetch.mjs), on the Node.js and the Rust game server: a
// server Script loads catalog items the asset store doesn't have
// (InsertService:LoadAsset, with the id as a string as GOATED(ECH)'s menus
// send it), looks up Roblox users (GetUserIdFromNameAsync,
// GetNameFromUserIdAsync), puts a Roblox user's avatar on a player's
// character (GetHumanoidDescriptionFromUserId + ApplyDescription), and
// parents a loaded Accessory to the character (worn: welded on). A raw
// RNA player provides the character: a guest with user id 1, which is also
// Roblox's "Roblox" (the latest name lookup decides whose avatar an id
// means). Needs Roblox's public APIs (no login).
//   node tools/test-roblox-fetch.mjs [--engine node|rust|both] [--fresh]
// --fresh: forgets the test's items in assets/index.json first, so they are
// downloaded again.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
// ROBLOX Jacket (Shirt), Roblox Baseball Cap (Hat), and user 1's avatar items.
const SHIRT = 607785314, HAT = 607702162, PANTS = 301811432;

const SCRIPT = `
local InsertService = game:GetService("InsertService")
local Players = game:GetService("Players")
local function say(...) print("[fetchtest]", ...) end
local description
task.spawn(function()
	local ok, model = pcall(InsertService.LoadAsset, InsertService, "${SHIRT}")
	local item = ok and model:GetChildren()[1]
	say("shirt", ok, ok and model.ClassName, ok and #model:GetChildren(), item and item.ClassName, item and item.ShirtTemplate ~= "" and "template" or "none")
	local bad, err = pcall(InsertService.LoadAsset, InsertService, "not a number")
	say("bad", bad, err)
	local id = Players:GetUserIdFromNameAsync("Roblox")
	say("userid", id)
	say("name", Players:GetNameFromUserIdAsync(156))
	local okNo = pcall(Players.GetUserIdFromNameAsync, Players, "zz_no_such_user_" .. "qq81x7")
	say("nosuchuser", okNo)
	description = Players:GetHumanoidDescriptionFromUserId(id)
	say("desc", description.ClassName, description.Shirt > 0, description.Pants > 0, description.HatAccessory ~= "")
end)
local seen = {}
local function onCharacter(chr)
	if seen[chr] then return end
	seen[chr] = true
	while not description do task.wait(0.2) end
	local hum = chr:WaitForChild("Humanoid")
	-- GOATED(ECH)'s Avatar box (CharUser) on a player wearing their own
	-- avatar: clothes off, then Roblox's avatar applied twice.
	for _, c in ipairs(chr:GetChildren()) do if c:IsA("Shirt") or c:IsA("Pants") or c:IsA("ShirtGraphic") then c:Destroy() end end
	hum:ApplyDescription(Players:GetHumanoidDescriptionFromUserId(Players:GetUserIdFromNameAsync("Roblox")))
	task.wait()
	hum:ApplyDescription(Players:GetHumanoidDescriptionFromUserId(Players:GetUserIdFromNameAsync("Roblox")))
	say("charuser", chr:FindFirstChildWhichIsA("Shirt") ~= nil, chr:FindFirstChildWhichIsA("Pants") ~= nil)
	-- The player (a guest: user id 1, as Roblox's "Roblox") looked up by their own name: their own outfit.
	local me = Players:GetPlayerFromCharacter(chr)
	say("own", Players:GetHumanoidDescriptionFromUserId(Players:GetUserIdFromNameAsync(me.Name)).Shirt ~= ${SHIRT})
	hum:ApplyDescription(description)
	local found = {}
	for _, c in ipairs(chr:GetChildren()) do found[c.ClassName] = true end
	say("applied", found.Shirt == true, found.Pants == true, found.Accessory == true or found.Hat == true)
	local model = InsertService:LoadAsset(${HAT})
	local hat = model:GetChildren()[1]
	for _, c in ipairs(chr:GetChildren()) do if c:IsA("Accoutrement") then c:Destroy() end end
	hat.Parent = chr
	local weld = hat:FindFirstChild("Handle") and hat.Handle:FindFirstChild("AccessoryWeld")
	say("hat", hat.ClassName, weld and weld.Part1 and weld.Part1.Name or "no weld")
	say("done")
end
Players.PlayerAdded:Connect(function(p)
	p.CharacterAdded:Connect(onCharacter)
	if p.Character then onCharacter(p.Character) end
end)
`;

if (process.argv.includes("--child")) {
  // One engine, in this process: the pool, the fetcher, a player.
  const engine = arg("engine", "node");
  const dir = mkdtempSync(join(tmpdir(), "roblox-fetch-"));
  const script = join(dir, "test.server.luau");
  writeFileSync(script, SCRIPT);
  process.env.SERVER_TEST_SCRIPT = script;
  process.env.SERVER_IDLE_MS = "600000";
  process.env.DATASTORES = "memory";
  delete process.env.SERVER_SCRIPTS;
  if (engine === "rust") process.env.GAME_ENGINE = "rust"; else delete process.env.GAME_ENGINE;
  delete process.env.RUST_PLACES;
  const { createServerPool } = await import("../gameserver/server-pool.mjs");
  const { createRobloxFetcher } = await import("../gameserver/roblox-fetch.mjs");
  const { joinPlayer } = await import("./rust/join-capture.mjs");
  const fetcher = createRobloxFetcher({ root: ROOT, log: (line) => console.log(line) });
  const pool = createServerPool({ entry: "gameserver/game-worker.mjs", log: (line) => console.log(`  | ${line}`), onFetch: (kind, key) => fetcher.fetch(kind, key) });
  const key = "1818";
  const ok = await pool.ready(key);
  console.log(`[child] ready ${ok} on ${pool.workerOfRoute(pool.routeOf(key))?.engine}`);
  const front = createServer();
  front.on("upgrade", (req, socket, head) => pool.proxy(key, req, socket, head));
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  const player = await joinPlayer(pool, key, front.address().port, { userId: 1, userName: "local" }, { afterCompleteMs: 1000 });
  console.log(`[child] player joined (${player.records.length} records)`);
  // The script reports "done" (the parent watches the output); 90 s at most.
  await new Promise((r) => setTimeout(r, Number(arg("seconds", "90")) * 1000));
  player.destroy();
  front.close();
  await pool.shutdown(20000).catch(() => {});
  process.exit(0);
}

const fresh = process.argv.includes("--fresh");
if (fresh) {
  const file = join(ROOT, "assets", "index.json");
  const index = JSON.parse(readFileSync(file, "utf8"));
  for (const id of [SHIRT, HAT, PANTS]) delete index.ids[String(id)];
  writeFileSync(file, JSON.stringify(index, null, 1));
  console.log(`forgot ${SHIRT}, ${HAT} and ${PANTS} in assets/index.json`);
}

let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };
const engines = arg("engine", "both") === "both" ? ["node", "rust"] : [arg("engine")];
for (const engine of engines) {
  console.log(`--- ${engine}`);
  const lines = [];
  await new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", "--engine", engine], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let rest = "";
    const onData = (chunk) => {
      rest += chunk;
      const parts = rest.split("\n");
      rest = parts.pop();
      for (const line of parts) {
        lines.push(line);
        if (process.env.VERBOSE === "1" || /\[fetchtest\]|\[assets\]|\[child\]|error/i.test(line)) console.log(`  ${line.slice(0, 220)}`);
        // Done: no need to wait out the child's time.
        if (/\[fetchtest\] done/.test(line)) setTimeout(() => child.kill("SIGTERM"), 500);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", resolve);
  });
  const said = (re) => lines.find((l) => /\[fetchtest\]/.test(l) && re.test(l)) ?? "";
  check(/shirt\s+true\s+Model\s+1\s+Shirt\s+template/.test(said(/ shirt/)), `${engine}: InsertService:LoadAsset("id") gives a Model with the Shirt`, said(/ shirt/));
  check(/bad\s+false\s+.*Unable to cast string to int64/.test(said(/ bad/)), `${engine}: a bad id is refused`, said(/ bad/));
  check(/userid\s+1\b/.test(said(/ userid/)), `${engine}: GetUserIdFromNameAsync("Roblox") is 1`, said(/ userid/));
  check(/name\s+builderman/i.test(said(/ name /)), `${engine}: GetNameFromUserIdAsync(156) is builderman`, said(/ name /));
  check(/nosuchuser\s+false/.test(said(/nosuchuser/)), `${engine}: an unknown name fails`, said(/nosuchuser/));
  check(/desc\s+HumanoidDescription\s+true\s+true\s+true/.test(said(/ desc/)), `${engine}: GetHumanoidDescriptionFromUserId(1) lists Roblox's avatar`, said(/ desc/));
  check(/applied\s+true\s+true\s+true/.test(said(/ applied/)), `${engine}: ApplyDescription puts the shirt, pants and hat on`, said(/ applied/));
  check(/hat\s+Accessory\s+Head/.test(said(/ hat/)), `${engine}: a loaded Accessory parented to the character is welded to its head`, said(/ hat/));
  check(/charuser\s+true\s+true/.test(said(/ charuser/)), `${engine}: clothes taken off by a script come back with ApplyDescription (GOATED's Avatar box)`, said(/ charuser/));
  check(/own\s+true/.test(said(/ own /)), `${engine}: a guest whose id is also a Roblox user's still gets their own outfit by their own name`, said(/ own /));
  const missing = lines.filter((l) => /ApplyDescription: .* is not in the asset store/.test(l) && /607785314|607702162|301811432/.test(l));
  check(!missing.length, `${engine}: ApplyDescription waited for the avatar's shirt, pants and hat`, missing[0]);
  if (fresh && engine === engines[0]) check(lines.some((l) => /\[assets\] downloaded .* for .*301811432/.test(l)), `${engine}: the avatar's pants were downloaded for it`);
}
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
