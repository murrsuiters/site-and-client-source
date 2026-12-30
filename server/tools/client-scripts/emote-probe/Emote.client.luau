-- Emote probe (GOATED(ECH)), for STARTER_PLAYER_SCRIPTS.
-- The first player ("local") asks for an emote the way the game's menus do:
-- ReplicatedStorage.LocalScriptAPI.PlayAnimation:InvokeServer(name,
-- character, false, nil), once a second player is in; the second player
-- ("Player2") asks for another one 60 s after it joined. Every client prints,
-- every 2 s, how often each character's Right Shoulder C1 changed and the
-- current Right Shoulder / Left Hip C1 angles:
-- "[emote] <viewer> sees <player> changes <n> RS <x,y,z> LH <x,y,z>".
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local EMOTES = { ["local"] = "Caramelldansen", Player2 = "Griddy" }
local function angles(cf)
	local x, y, z = cf:ToEulerAnglesXYZ()
	return string.format("%d,%d,%d", math.deg(x), math.deg(y), math.deg(z))
end
local function joint(character, partName, jointName)
	local part = character and character:FindFirstChild(partName)
	return part and part:FindFirstChild(jointName)
end
local EMOTE = EMOTES[me.Name]
if EMOTE then
	task.spawn(function()
		local _ = me.Character or me.CharacterAdded:Wait()
		local t0 = os.clock()
		while #Players:GetPlayers() < 2 and os.clock() - t0 < 150 do task.wait(1) end
		task.wait(me.Name == "local" and 20 or 60)
		local api = game:GetService("ReplicatedStorage"):WaitForChild("LocalScriptAPI", 30)
		local remote = api and api:WaitForChild("PlayAnimation", 30)
		print("[emote] invoking PlayAnimation", EMOTE, remote ~= nil)
		local ok, result = pcall(function() return remote:InvokeServer(EMOTE, me.Character, false, nil) end)
		print("[emote] PlayAnimation returned", ok, typeof(result), tostring(result))
	end)
end
local last, changes = {}, {}
task.spawn(function()
	while true do
		for _, p in ipairs(Players:GetPlayers()) do
			local rs = joint(p.Character, "Torso", "Right Shoulder")
			if rs then
				local key = tostring(rs.C1)
				if last[p] ~= key then changes[p] = (changes[p] or 0) + 1; last[p] = key end
			end
		end
		task.wait(0.1)
	end
end)
while true do
	task.wait(2)
	for _, p in ipairs(Players:GetPlayers()) do
		local rs, lh = joint(p.Character, "Torso", "Right Shoulder"), joint(p.Character, "Torso", "Left Hip")
		if rs and lh then
			print(string.format("[emote] %s sees %s changes %d RS %s LH %s", me.Name, p.Name, changes[p] or 0, angles(rs.C1), angles(lh.C1)))
		end
		changes[p] = 0
	end
end
