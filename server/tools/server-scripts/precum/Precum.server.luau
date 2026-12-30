-- GOATED(ECH): the Precum switch in the Animations tab (tools/client-scripts/cum-physics). The player's choice is the Player attribute
-- ReggiePrecum, which every client reads to let semi-transparent drops leak off that player's tip now and then (drawn by each client, nothing
-- is sent for the drops themselves).
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remote = ReplicatedStorage:FindFirstChild("ReggiePrecum") or Instance.new("RemoteEvent")
remote.Name = "ReggiePrecum" -- client -> server: true | false
remote.Parent = ReplicatedStorage
local last = {}
remote.OnServerEvent:Connect(function(player, on)
	if type(on) ~= "boolean" then return end
	local now = os.clock()
	if last[player] and now - last[player] < 0.5 then return end
	last[player] = now
	player:SetAttribute("ReggiePrecum", on or nil)
end)
game:GetService("Players").PlayerRemoving:Connect(function(p) last[p] = nil end)
