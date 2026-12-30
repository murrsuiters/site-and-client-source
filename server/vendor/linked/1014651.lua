-- Slingshot server half (LinkedSource 1014651). Original implementation:
-- fires a pellet toward Humanoid.TargetPoint; the pellet's own script is
-- the tool's PelletScript template, cloned into it and enabled.
local tool = script.Parent
local handle = tool:WaitForChild("Handle")
local SPEED = 85

tool.Activated:Connect(function()
	if not tool.Enabled then return end
	local character = tool.Parent
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local head = character and character:FindFirstChild("Head")
	if not humanoid or not head then return end
	tool.Enabled = false
	local sound = handle:FindFirstChild("SlingshotSound")
	if sound then sound:Play() end
	local direction = (humanoid.TargetPoint - head.Position).Unit
	local pellet = Instance.new("Part")
	pellet.Name = "Pellet"
	pellet.Shape = Enum.PartType.Ball
	pellet.Size = Vector3.new(1, 1, 1)
	pellet.BrickColor = BrickColor.new("Bright blue")
	pellet.CFrame = CFrame.new(head.Position + direction * 4)
	pellet.AssemblyLinearVelocity = direction * SPEED + Vector3.new(0, 10, 0)
	local creator = Instance.new("ObjectValue")
	creator.Name = "creator"
	creator.Value = game:GetService("Players"):GetPlayerFromCharacter(character)
	creator.Parent = pellet
	local template = tool:FindFirstChild("PelletScript")
	if template then
		local logic = template:Clone()
		logic.Disabled = false
		logic.Parent = pellet
	end
	pellet.Parent = workspace
	task.wait(0.2)
	tool.Enabled = true
end)
