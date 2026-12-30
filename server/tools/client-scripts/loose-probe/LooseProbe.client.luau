-- Loose-part probe (3.4): every client picks the same unanchored part (the
-- first by full name, outside characters); the first player (UserId 1)
-- pushes it up every 3 s, which works only while it owns it. Every client
-- prints its height: "[loose] y <name> <y>" (and "[loose] pushing").
local Players = game:GetService("Players")
local me = Players.LocalPlayer
task.wait(8)
local best, bestName = nil, nil
for _, d in ipairs(workspace:GetDescendants()) do
	-- Free to move: unanchored, the root of its own assembly, not joined to
	-- anything anchored.
	if d:IsA("BasePart") and not d.Anchored and d.Size.Magnitude < 12 and d.AssemblyRootPart == d and not d:IsGrounded() then
		local model = d:FindFirstAncestorOfClass("Model")
		local inCharacter = model and model:FindFirstChildOfClass("Humanoid")
		if not inCharacter then
			local name = d:GetFullName()
			if not bestName or name < bestName then best, bestName = d, name end
		end
	end
end
if not best then print("[loose] none") return end
print("[loose] part " .. bestName)
if me.UserId == 1 then
	task.spawn(function()
		for _ = 1, 12 do
			print("[loose] pushing")
			best.CFrame = best.CFrame + Vector3.new(0, 10, 0)
			best.AssemblyLinearVelocity = Vector3.new(0, 20, 0)
			task.wait(3)
		end
	end)
end
for _ = 1, 150 do
	print(string.format("[loose] y %s %.1f", best.Name, best.Position.Y))
	task.wait(0.25)
end
