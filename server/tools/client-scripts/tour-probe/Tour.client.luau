-- Test only (memory measurements in GOATED(ECH)): visits each teleport point
-- (the game's TeleportEvent, as its Teleports menu sends it), 12 s each,
-- turning the camera, so the client loads what each map shows.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
print("[tour] running")
local _ = me.Character or me.CharacterAdded:Wait()
task.wait(20)
local points = workspace:WaitForChild("TeleportPoints", 30)
if not points then print("[tour] no TeleportPoints") return end
local camera = workspace.CurrentCamera
for _, point in ipairs(points:GetChildren()) do
	RS.TeleportEvent:FireServer(point.Name)
	print("[tour] at", point.Name, os.clock())
	for i = 1, 12 do
		task.wait(1)
		local root = me.Character and me.Character:FindFirstChild("HumanoidRootPart")
		if root then camera.CFrame = CFrame.new(root.Position + Vector3.new(0, 6, 0)) * CFrame.Angles(0, math.rad(i * 30), 0) * CFrame.new(0, 0, 12) end
	end
end
print("[tour] done", os.clock())
