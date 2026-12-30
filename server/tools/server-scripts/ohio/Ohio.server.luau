-- OHIO (place 9000021) fixes (OHIO_PLACES, gameserver/server-pool.mjs). Runs BEFORE the game's own scripts
-- (SERVER_FIRST_SCRIPT), so everything here is in place when they start.
local ReplicatedFirst = game:GetService("ReplicatedFirst")
local ServerStorage = game:GetService("ServerStorage")

-- 1. The map scramble off. ServerScriptService.Game's setup ("momento") renames every model, folder and part of the
--    map to random names and shuffles the parts into random models, an anti-exploit measure. It is quadratic in the
--    map's size and took about 90 s of the server's time on our engine (300-700 ms a tick, the server stalled), so
--    the game was not "loaded" (ReplicatedStorage.GameLoaded) until long after players joined. The game skips it for
--    a map that has a child named NENCX ("Not doing encryption for ...").
local maps = ServerStorage:FindFirstChild("Maps")
local marked = 0
if maps then
	for _, folder in ipairs(maps:GetChildren()) do
		local map = folder:FindFirstChild("Map")
		if map and not map:FindFirstChild("NENCX") then
			local flag = Instance.new("Folder")
			flag.Name = "NENCX"
			flag.Parent = map
			marked += 1
		end
	end
end

-- 2. ReplicatedFirst.LoadingWK__ out: it kicks the player and then freezes their browser tab (an endless loop that
--    also spams parts) when they open the Roblox menu and point at the Report button, or keep the menu open 12 s.
local hostile = ReplicatedFirst:FindFirstChild("LoadingWK__")
if hostile then hostile:Destroy() end

-- 3. The collision groups the game registers (ServerScriptService.Game: "No-Collide5", "Character", ...) go to the
--    clients in Workspace.CollisionGroupData. The client's character setup (Framework.XIIX) asks for them by name
--    and stopped at "Collision group not found": no camera on the new character, no controls.
local PhysicsService = game:GetService("PhysicsService")
if PhysicsService.ReggieReplicateGroups then PhysicsService:ReggieReplicateGroups() end


-- 4. PlayerManager anchors every new character's HumanoidRootPart for good when ReplicatedStorage.PlantsStorage.Evil is a
--    Folder (a trap against copies of the game: the real one only ever has a Configuration there, which Game makes when Evil
--    is missing). This copy ships its Evil features (theEvilScript, EvilUI, theChromes) in a Folder, so every player spawned
--    frozen. The same children in a Configuration: everything that uses Evil still finds it, the trap does not fire.
local plants = game:GetService("ReplicatedStorage"):FindFirstChild("PlantsStorage")
local evil = plants and plants:FindFirstChild("Evil")
local evilSwapped = false
if evil and evil:IsA("Folder") then
	local config = Instance.new("Configuration")
	config.Name = "Evil"
	for _, child in ipairs(evil:GetChildren()) do child.Parent = config end
	evil:Destroy()
	config.Parent = plants
	evilSwapped = true
end

-- 5. Two data mistakes of the game's own that stop whole loops on the server:
--    - ItemStats.Misc.TheCure has MinStock 10 and MaxStock 1: every restock pass (ShopAtmHandler) errors there
--      ("NextInteger: max must be greater than or equal to min") and the rest of that store is not restocked.
--    - Storage.DisplayWepModels' Sledgehammer and ERADICATOR have no PrimaryPart: DisplayWepModelsCreators stops at them
--      ("attempt to index nil with 'CFrame'") and the melee display models after them are never set up.
local dataFixes = 0
do
	local storage = game:GetService("ReplicatedStorage"):FindFirstChild("Storage")
	local stats = storage and storage:FindFirstChild("ItemStats")
	if stats then
		for _, group in ipairs(stats:GetChildren()) do
			for _, item in ipairs(group:GetChildren()) do
				local min, max = item:FindFirstChild("MinStock"), item:FindFirstChild("MaxStock")
				if min and max and min:IsA("ValueBase") and max:IsA("ValueBase") and tonumber(min.Value) and tonumber(max.Value) and min.Value > max.Value then
					max.Value = min.Value
					dataFixes += 1
				end
			end
		end
	end
	local display = storage and storage:FindFirstChild("DisplayWepModels")
	if display then
		for _, model in ipairs(display:GetChildren()) do
			if model:IsA("Model") and not model.PrimaryPart then
				local part = model:FindFirstChild("Handle") or model:FindFirstChildWhichIsA("BasePart", true)
				if part then
					model.PrimaryPart = part
					dataFixes += 1
				end
			end
		end
	end
end

-- 6. TextChatService.TextChatCommands: Roblox makes it (the default chat commands); our engine does not. ServerScriptService.Game
--    waits for it (`TextChatService:WaitForChild("TextChatCommands")`, to delete the commands but RBXConsoleCommand) before it
--    starts the Plants server (PlantsServer: the dealers' CanUseDealer answer, Trello, emotes, loot containers, ...). Without it
--    that wait never ended, and pressing E at a gun dealer did nothing (the shop asks the server first and waits for ever).
local tcs = game:GetService("TextChatService")
if not tcs:FindFirstChild("TextChatCommands") then
	local commands = Instance.new("Folder")
	commands.Name = "TextChatCommands"
	commands.Parent = tcs
end

-- 7. The original game's private whitelist off (ReplicatedStorage.Values.WhitelistEnabled): with it on, PlantsServer's
--    WhitelistSystem lets in only the players on its developers' Trello list (fetched over HTTP, which our servers don't do, so
--    nobody was ever "WhitelistVerified" and the Plants player data never started), and it posts every join (name and user id)
--    to a Discord webhook of theirs.
local rsValues = game:GetService("ReplicatedStorage"):FindFirstChild("Values")
local whitelistFlag = rsValues and rsValues:FindFirstChild("WhitelistEnabled")
if whitelistFlag then whitelistFlag.Value = false end

print(string.format("[ohio] map scramble off for %d maps; LoadingWK__ %s; Evil folder %s; %d data fixes", marked, hostile and "removed" or "not there", evilSwapped and "made a Configuration" or "left", dataFixes))

