-- Server writes velocity on a player's character (client-owned).
-- Real Roblox decides whether the owner applies it; the capture shows it.
local pad = script.Parent
local cooldown = {}
pad.Touched:Connect(function(hit)
	local character = hit.Parent
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if not root or cooldown[character] then return end
	cooldown[character] = true
	print(string.format("[test] velocity pad: setting (0, 120, 0) at %.3f", workspace.DistributedGameTime))
	root.AssemblyLinearVelocity = Vector3.new(0, 120, 0)
	task.wait(2)
	cooldown[character] = nil
end)
