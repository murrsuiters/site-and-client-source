-- Server writes CFrame on a player's character (a server teleport).
local pad = script.Parent
local cooldown = {}
pad.Touched:Connect(function(hit)
	local character = hit.Parent
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if not root or cooldown[character] then return end
	cooldown[character] = true
	print(string.format("[test] teleport pad: moving to (0, 30, 60) at %.3f", workspace.DistributedGameTime))
	root.CFrame = CFrame.new(0, 30, 60)
	task.wait(2)
	cooldown[character] = nil
end)
