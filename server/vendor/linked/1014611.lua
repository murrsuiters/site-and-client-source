-- Trowel server half (LinkedSource 1014611). Original implementation:
-- builds a wall of bricks at Humanoid.TargetPoint, facing the player; the
-- tool's BrickCleanup template, cloned into the wall, removes it later.
local tool = script.Parent
local handle = tool:WaitForChild("Handle")
local BRICK = Vector3.new(4, 1.2, 2)

tool.Activated:Connect(function()
	if not tool.Enabled then return end
	local character = tool.Parent
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if not humanoid or not root then return end
	tool.Enabled = false
	local sound = handle:FindFirstChild("BuildSound")
	if sound then sound:Play() end
	local target = humanoid.TargetPoint
	local facing = Vector3.new(root.Position.X - target.X, 0, root.Position.Z - target.Z)
	if facing.Magnitude < 0.1 then facing = Vector3.new(0, 0, 1) end
	local base = CFrame.new(target, target + facing.Unit)
	local wall = Instance.new("Model")
	wall.Name = "Wall"
	local color = BrickColor.random()
	for row = 0, 3 do
		for column = -1, 1 do
			local brick = Instance.new("Part")
			brick.Name = "Brick"
			brick.Size = BRICK
			brick.Anchored = true
			brick.BrickColor = color
			local shift = row % 2 == 0 and 0 or BRICK.X / 2
			brick.CFrame = base * CFrame.new(column * BRICK.X + shift, BRICK.Y * (row + 0.5), 0)
			brick.Parent = wall
		end
	end
	local template = tool:FindFirstChild("BrickCleanup")
	if template then
		local logic = template:Clone()
		logic.Disabled = false
		logic.Parent = wall
	end
	wall.Parent = workspace
	task.wait(0.5)
	tool.Enabled = true
end)
