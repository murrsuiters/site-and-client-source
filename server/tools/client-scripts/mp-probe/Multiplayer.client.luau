-- Multiplayer probe (task 3.3): prints this client's name and position and
-- every other player it can see, with their character's position, every 2 s.
-- "[mp] me <name> x,y,z" and "[mp] see <name> x,y,z" lines.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local function at(character)
	local root = character and character:FindFirstChild("HumanoidRootPart")
	return root and string.format("%.1f,%.1f,%.1f", root.Position.X, root.Position.Y, root.Position.Z) or "nil"
end
Players.PlayerAdded:Connect(function(p) print("[mp] joined " .. p.Name) end)
Players.PlayerRemoving:Connect(function(p) print("[mp] left " .. p.Name) end)
-- Player "local" walks a square so the others can watch it move.
if me.Name == "local" then
	task.spawn(function()
		local character = me.Character or me.CharacterAdded:Wait()
		local humanoid = character:WaitForChild("Humanoid")
		local root = character:WaitForChild("HumanoidRootPart")
		task.wait(14)
		local start = root.Position
		for i = 0, 11 do
			local corner = ({ Vector3.new(12, 0, 0), Vector3.new(12, 0, 12), Vector3.new(0, 0, 12), Vector3.new(0, 0, 0) })[i % 4 + 1]
			humanoid:MoveTo(start + corner)
			humanoid.MoveToFinished:Wait()
		end
	end)
end
-- The other characters' right arm relative to their torso, every 0.3 s:
-- it changes when their joint angles are relayed (limbs animate).
task.spawn(function()
	while true do
		task.wait(0.3)
		for _, p in ipairs(Players:GetPlayers()) do
			local torso = p ~= me and p.Character and p.Character:FindFirstChild("Torso")
			local arm = torso and p.Character:FindFirstChild("Right Arm")
			if arm then
				local rel = torso.CFrame:ToObjectSpace(arm.CFrame)
				print(string.format("[mp] arm %s %.1f", p.Name, math.deg(math.atan2(rel.LookVector.Y, -rel.LookVector.Z))))
			end
		end
	end
end)
for _ = 1, 60 do
	task.wait(2)
	print("[mp] me " .. me.Name .. " " .. at(me.Character))
	for _, p in ipairs(Players:GetPlayers()) do
		if p ~= me then
			print("[mp] see " .. p.Name .. " " .. at(p.Character))
		end
	end
end
