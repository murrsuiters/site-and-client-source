-- Test only (tools/client-scripts/free-use-probe): "Player2" has Free use on, as the account setting on the site makes it.
-- Chain it after the rooms script: SERVER_TEST_SCRIPT=<root>/tools/server-scripts/rooms/Rooms.server.luau|<this file>
local Players = game:GetService("Players")
local function mark(player)
	if player.Name == "Player2" then player:SetAttribute("ReggieFreeUse", true) end
end
Players.PlayerAdded:Connect(mark)
for _, player in ipairs(Players:GetPlayers()) do mark(player) end

-- The busy test (tools/client-scripts/free-use-busy-probe): a player can put a token for someone else ("Ghost") in their own
-- sync list, and take it away again, as if they were in a sync with another player.
local RS = game:GetService("ReplicatedStorage")
local ghost = Instance.new("RemoteEvent")
ghost.Name = "ReggieFreeUseTest"
ghost.Parent = RS
ghost.OnServerEvent:Connect(function(player, on)
	local syncs = player.PlayerGui:FindFirstChild("Syncs")
	if not syncs then return end
	local existing = syncs:FindFirstChild("Ghost")
	if on and not existing then
		local t = Instance.new("ObjectValue")
		t.Name = "Ghost"
		t.Parent = syncs
	elseif not on and existing then
		existing:Destroy()
	end
end)
