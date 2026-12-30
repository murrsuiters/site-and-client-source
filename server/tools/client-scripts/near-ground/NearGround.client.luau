-- Phones get only the map parts near their character (native/replication live.rs, Near): after a spawn or a teleport,
-- the floor of the new spot arrives a moment later. Until there is something under the character (a raycast down hits
-- a part or terrain), it is held in place (HumanoidRootPart anchored), at most 4 seconds, so it doesn't fall through.
-- Touch-only devices, and computers in Performance mode (the lite connection); a PC otherwise gets the whole map.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")
local Lighting = game:GetService("Lighting")
local me = Players.LocalPlayer

-- A touch-only device, or a computer in Performance mode (the site's Settings): that one has the lite connection, which sends Lighting
-- without shadows (no place has that itself; Lighting.Technology can't be read by a script), so it is told by GlobalShadows being false
-- (given a few seconds to arrive).
if UserInputService.KeyboardEnabled or not UserInputService.TouchEnabled then
	local lite = false
	for _ = 1, 40 do
		if Lighting.GlobalShadows == false then lite = true break end
		task.wait(0.25)
	end
	if not lite then return end
end

local JUMP = 120 -- studs in one frame: a teleport
local DOWN = Vector3.new(0, -80, 0)
local holding = false
local ownChangeAt = 0 -- (this script's own Anchored changes are not the server letting go)

local function grounded(character, root)
	local params = RaycastParams.new()
	params.FilterType = Enum.RaycastFilterType.Exclude
	params.FilterDescendantsInstances = { character }
	return workspace:Raycast(root.Position, DOWN, params) ~= nil
end

local function hold(character, root)
	if holding or grounded(character, root) then return end
	holding = true
	local was = root.Anchored
	ownChangeAt = os.clock()
	root.Anchored = true
	local started = os.clock()
	while os.clock() - started < 4 and root.Parent and not grounded(character, root) do
		task.wait(0.1)
	end
	if root.Parent and not was then
		ownChangeAt = os.clock()
		root.Anchored = false
	end
	holding = false
end

local last
RunService.Heartbeat:Connect(function()
	local character = me.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if not root then last = nil return end
	local pos = root.Position
	if last and (pos - last).Magnitude > JUMP then
		task.spawn(hold, character, root)
	end
	last = pos
end)

local function added(character)
	local root = character:WaitForChild("HumanoidRootPart", 10)
	if root then
		task.spawn(hold, character, root)
		-- The server holds a new character anchored until the game's scripts have moved it (native/scripts players.rs hold_spawn):
		-- when it lets go, the floor of the spot it was moved to may still be on its way.
		root:GetPropertyChangedSignal("Anchored"):Connect(function()
			if not root.Anchored and os.clock() - ownChangeAt > 0.5 then task.spawn(hold, character, root) end
		end)
	end
end
if me.Character then task.spawn(added, me.Character) end
me.CharacterAdded:Connect(added)
