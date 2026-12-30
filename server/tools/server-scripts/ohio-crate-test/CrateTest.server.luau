-- Test only (tools/client-scripts/ohio-crate-probe): when the probe asks, spawns an OHIO crate on the ground in front of
-- the player through the game's own SpawnCrate hook, the way the map's crate spawner does.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerStorage = game:GetService("ServerStorage")
local ask = Instance.new("RemoteEvent")
ask.Name = "ReggieCrateTest"
ask.Parent = ReplicatedStorage
ask.OnServerEvent:Connect(function(player)
	local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")
	if not root then return end
	local ahead = root.Position + root.CFrame.LookVector * 3
	local params = RaycastParams.new()
	params.FilterDescendantsInstances = { player.Character }
	params.FilterType = Enum.RaycastFilterType.Exclude
	local hit = workspace:Raycast(ahead + Vector3.new(0, 5, 0), Vector3.new(0, -30, 0), params)
	local pos = hit and hit.Position + Vector3.new(0, 1, 0) or ahead
	local ok, crate = pcall(function()
		return ServerStorage.Events3.SpawnCrate:Invoke("IJ98W9POJIFW09F9ES", CFrame.new(pos), 1, "CrateConfig_T1", false, nil, nil, nil, nil, 4)
	end)
	print(string.format("[cratetest] spawned at %s ok=%s result=%s", tostring(pos), tostring(ok), tostring(crate)))
end)
