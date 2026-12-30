-- Union probe (task 3.1): waits for a UnionOperation in Workspace, reports
-- whether the client built geometry for it, and stands the character next
-- to it so a screenshot shows it. "[union] ..." lines.
local player = game:GetService("Players").LocalPlayer
local character = player.Character or player.CharacterAdded:Wait()
local root = character:WaitForChild("HumanoidRootPart")
local union
for _ = 1, 60 do
	for _, d in ipairs(workspace:GetDescendants()) do
		if d:IsA("UnionOperation") then union = d break end
	end
	if union then break end
	task.wait(0.5)
end
if not union then print("[union] none in Workspace") return end
local count = 0
for _, d in ipairs(workspace:GetDescendants()) do if d:IsA("UnionOperation") then count += 1 end end
print(string.format("[union] %d unions; first %s size %s", count, union:GetFullName(), tostring(union.Size)))
root.CFrame = CFrame.new(union.Position + Vector3.new(0, 6, 18), union.Position)
workspace.CurrentCamera.CFrame = CFrame.new(union.Position + Vector3.new(0, 8, 24), union.Position)
