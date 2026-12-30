-- Timebomb server half (LinkedSource 1014618). Original implementation:
-- plants a bomb on the ground under the handle; the tool's Bomb template,
-- cloned into it, counts down and explodes.
local tool = script.Parent
local handle = tool:WaitForChild("Handle")

tool.Activated:Connect(function()
	if not tool.Enabled then return end
	local character = tool.Parent
	if not character or not character:FindFirstChildOfClass("Humanoid") then return end
	tool.Enabled = false
	local params = RaycastParams.new()
	params.FilterType = Enum.RaycastFilterType.Exclude
	params.FilterDescendantsInstances = { character }
	local ground = workspace:Raycast(handle.Position, Vector3.new(0, -50, 0), params)
	local bomb = Instance.new("Part")
	bomb.Name = "Bomb"
	bomb.Shape = Enum.PartType.Ball
	bomb.Size = Vector3.new(2, 2, 2)
	bomb.Anchored = true
	bomb.BrickColor = BrickColor.new("Really black")
	bomb.CFrame = CFrame.new((ground and ground.Position or handle.Position) + Vector3.new(0, 1, 0))
	local template = tool:FindFirstChild("Bomb")
	if template then
		local logic = template:Clone()
		logic.Disabled = false
		logic.Parent = bomb
	end
	bomb.Parent = workspace
	task.wait(6)
	tool.Enabled = true
end)
