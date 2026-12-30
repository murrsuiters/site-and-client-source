-- Rocket launcher server half (LinkedSource 1014654). Original
-- implementation: launches a rocket at Humanoid.TargetPoint; the tool's
-- RocketScript template, cloned into it, flies it and explodes on impact.
local tool = script.Parent
local handle = tool:WaitForChild("Handle")

tool.Activated:Connect(function()
	if not tool.Enabled then return end
	local character = tool.Parent
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local head = character and character:FindFirstChild("Head")
	if not humanoid or not head then return end
	tool.Enabled = false
	local swoosh = tool:FindFirstChild("Swoosh")
	if swoosh then swoosh:Play() end
	local start = head.Position + (humanoid.TargetPoint - head.Position).Unit * 5
	local rocket = Instance.new("Part")
	rocket.Name = "Rocket"
	rocket.Size = Vector3.new(1, 1, 4)
	rocket.BrickColor = BrickColor.new("Bright red")
	rocket.Anchored = true
	rocket.CanCollide = false
	rocket.CFrame = CFrame.new(start, humanoid.TargetPoint)
	local creator = Instance.new("ObjectValue")
	creator.Name = "creator"
	creator.Value = game:GetService("Players"):GetPlayerFromCharacter(character)
	creator.Parent = rocket
	local template = tool:FindFirstChild("RocketScript")
	if template then
		local logic = template:Clone()
		logic.Disabled = false
		logic.Parent = rocket
	end
	rocket.Parent = workspace
	task.wait(5)
	tool.Enabled = true
end)
