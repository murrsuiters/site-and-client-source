-- Test only: respawning. Resets the character as the menu's Reset Character
-- does, then reports the new character: where it is, whether the camera
-- follows it and whether it walks. "[respawn] ..." lines.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local player = Players.LocalPlayer
local camera = workspace.CurrentCamera
local t0 = os.clock()
local function stamp() return string.format("%.2f", os.clock() - t0) end
local function report(character, label)
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	local root = character:FindFirstChild("HumanoidRootPart")
	local subject = camera.CameraSubject
	print("[respawn]", stamp(), label, "character", character:GetFullName(), "parent", tostring(character.Parent),
		"| humanoid", humanoid and humanoid:GetState().Name or "none", "health", humanoid and humanoid.Health or -1,
		"| root", root and tostring(root.Position) or "none",
		"| camera subject", subject and subject:GetFullName() or "none", subject == humanoid and "(this humanoid)" or "(NOT this humanoid)",
		"| camera distance", root and string.format("%.1f", (camera.CFrame.Position - root.Position).Magnitude) or "?",
		"| Player.Character is this", tostring(player.Character == character))
end
local function walk(character)
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	local root = character:FindFirstChild("HumanoidRootPart")
	if not humanoid or not root then return end
	local start = root.Position
	local until_ = os.clock() + 2
	local connection = RunService.Heartbeat:Connect(function() humanoid:Move(Vector3.new(0, 0, -1), false) end)
	repeat task.wait() until os.clock() > until_
	connection:Disconnect()
	humanoid:Move(Vector3.zero, false)
	print("[respawn]", stamp(), "walked", string.format("%.1f", (root.Position - start).Magnitude), "studs in 2 s")
end
camera:GetPropertyChangedSignal("CameraSubject"):Connect(function()
	print("[respawn]", stamp(), "CameraSubject ->", camera.CameraSubject and camera.CameraSubject:GetFullName() or "none")
end)
player.CharacterAdded:Connect(function(character)
	print("[respawn]", stamp(), "CharacterAdded", character:GetFullName(), "parent", tostring(character.Parent), "children", #character:GetChildren(),
		"humanoid already there", tostring(character:FindFirstChildOfClass("Humanoid") ~= nil))
	character.ChildAdded:Connect(function(child) if child:IsA("Humanoid") then print("[respawn]", stamp(), "Humanoid added to the new character") end end)
	task.wait(1)
	report(character, "1 s after spawn")
	task.wait(2)
	report(character, "3 s after spawn")
	walk(character)
	report(character, "after walking")
end)
local first = player.Character or player.CharacterAdded:Wait()
task.wait(4)
report(first, "first character")
walk(first)
print("[respawn]", stamp(), "resetting")
local humanoid = first:FindFirstChildOfClass("Humanoid")
if humanoid then humanoid.Health = 0 end
