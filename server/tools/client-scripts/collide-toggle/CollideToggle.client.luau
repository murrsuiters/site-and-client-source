-- GOATED(ECH)'s Collide button (StarterGui.Settings.Collide), made to work: a player with the attribute ReggieNoCollide (set by
-- the button, tools/server-scripts/rooms) collides with no other player. Each client simulates its own character against the
-- others' characters, so this client makes another player's character (and their bots, "<name>Bot" / "<name>Bot2") pass-through
-- when either this player or that player has it on, and puts their parts back as they were when both have it off.
-- The button shows the state: "Collide: On" / "Collide: Off".
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer

local saved = setmetatable({}, { __mode = "k" }) -- part -> its own CanCollide, while this script holds it off

local function ownerOf(model)
	local player = Players:GetPlayerFromCharacter(model)
	if player then return player end
	local name = model.Name:match("^(.+)Bot2?$")
	return name and Players:FindFirstChild(name) or nil
end

local function ghost(model, on)
	for _, part in ipairs(model:GetDescendants()) do
		if part:IsA("BasePart") then
			if on then
				if saved[part] == nil then saved[part] = part.CanCollide end
				if part.CanCollide then part.CanCollide = false end
			elseif saved[part] ~= nil then
				part.CanCollide = saved[part]
				saved[part] = nil
			end
		end
	end
end

local function noCollide(player)
	return player ~= nil and player:GetAttribute("ReggieNoCollide") == true
end

local function others()
	local list = {}
	for _, player in ipairs(Players:GetPlayers()) do
		if player ~= me and player.Character then table.insert(list, player.Character) end
	end
	for _, model in ipairs(workspace:GetChildren()) do
		if model:IsA("Model") and model:FindFirstChildOfClass("Humanoid") and model ~= me.Character then
			local owner = ownerOf(model)
			if owner and owner ~= me and model ~= owner.Character then table.insert(list, model) end
		end
	end
	return list
end

local function label()
	local gui = me:FindFirstChild("PlayerGui")
	local button = gui and gui:FindFirstChild("Settings") and gui.Settings:FindFirstChild("Collide")
	if button and button:IsA("TextButton") then
		local text = noCollide(me) and "Collide: Off" or "Collide: On"
		if button.Text ~= text then button.Text = text end
	end
end

-- Every half second (characters respawn, parts are added by morphs); the physics step sees the parts as they are then.
local elapsed = 0
RunService.Heartbeat:Connect(function(dt)
	elapsed += dt
	if elapsed < 0.5 then return end
	elapsed = 0
	local mine = noCollide(me)
	for _, model in ipairs(others()) do
		pcall(ghost, model, mine or noCollide(ownerOf(model)))
	end
	pcall(label)
end)
