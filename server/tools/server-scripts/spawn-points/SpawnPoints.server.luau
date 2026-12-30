-- Players spawn at the game's own SpawnLocations, as on Roblox. The server puts a joining player's character where the place FILE has
-- a spawn, before the game's own scripts have run; a game that builds its map and spawns when it starts (OHIO: Workspace.Filter.Spawns,
-- the map made by a script) left the player in the empty sky at the origin. This moves each character, when it appears (a join, a
-- reset, a respawn), onto an enabled neutral SpawnLocation found anywhere under Workspace, a different one for different players
-- (and each time), the way Roblox picks one at random. Characters that a game's own script moves a moment later (a teleport) are not
-- fought: this runs first, once.
local Players = game:GetService("Players")

local function spawns()
	local list = {}
	for _, d in ipairs(workspace:GetDescendants()) do
		if d:IsA("SpawnLocation") and d.Enabled and d.Neutral then table.insert(list, d) end
	end
	return list
end

local function place(player, character)
	local root = character:WaitForChild("HumanoidRootPart", 10)
	if not root then return end
	local list = spawns()
	if #list == 0 then return end
	local spawn = list[math.random(1, #list)]
	task.wait() -- (the character is in the world: the same moment a game's own spawn script would move it)
	if not (character.Parent and spawn.Parent) then return end
	character:PivotTo(spawn.CFrame * CFrame.new(0, spawn.Size.Y / 2 + 3, 0))
	print(string.format("[spawn-points] %s at %s (%s)", player.Name, spawn.Name, tostring(spawn.Position)))
end

local function watch(player)
	player.CharacterAdded:Connect(function(character) place(player, character) end)
	if player.Character then task.spawn(place, player, player.Character) end
end

Players.PlayerAdded:Connect(watch)
for _, player in ipairs(Players:GetPlayers()) do task.spawn(watch, player) end
print("[spawn-points] spawning players at the game's SpawnLocations")
