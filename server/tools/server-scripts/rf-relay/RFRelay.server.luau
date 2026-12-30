-- ReplicatedFirst relay (RF_RELAY_PLACES, gameserver/server-pool.mjs; tools/client-scripts/rf-relay is the client half).
--
-- The web client never gets the instances BELOW a child of ReplicatedFirst (only the child itself arrives: a ScreenGui
-- with no frames, a LocalScript without its ModuleScripts), on both engines.
-- ReplicatedStorage has no such problem. So: each ReplicatedFirst child that has children moves, whole, to
-- ReplicatedStorage.ReggieRF before any player joins (LocalScripts don't run there), and the client half moves it back
-- into its own ReplicatedFirst once all of it has arrived, where its LocalScripts start.
local ReplicatedFirst = game:GetService("ReplicatedFirst")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

if ReplicatedStorage:FindFirstChild("ReggieRF") then return end

local holder = Instance.new("Folder")
holder.Name = "ReggieRF"
local moved = {}
for index, child in ipairs(ReplicatedFirst:GetChildren()) do
	if #child:GetChildren() > 0 then
		-- The client checks it has all of it before moving it back, and keeps ReplicatedFirst's order.
		child:SetAttribute("ReggieRFOrder", index)
		child:SetAttribute("ReggieRFDescendants", #child:GetDescendants())
		child.Parent = holder
		table.insert(moved, child.Name)
	end
end
holder:SetAttribute("Count", #moved)
holder.Parent = ReplicatedStorage
print(string.format("[rf-relay] %d ReplicatedFirst items held in ReplicatedStorage.ReggieRF: %s", #moved, table.concat(moved, ", ")))
