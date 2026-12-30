-- Rocket flight (LinkedSource 1014655, a disabled template cloned into each
-- rocket). Original implementation: flies forward at 60 studs/s, casting a
-- ray ahead each frame; on impact (or after 500 studs) it explodes. The
-- explosion kills humanoids within its blast radius.
local rocket = script.Parent
if not rocket:IsA("BasePart") then return end
local creator = rocket:FindFirstChild("creator")
local owner = creator and creator.Value and creator.Value.Character
local params = RaycastParams.new()
params.FilterType = Enum.RaycastFilterType.Exclude
params.FilterDescendantsInstances = owner and { rocket, owner } or { rocket }

local function explode(position)
	local explosion = Instance.new("Explosion")
	explosion.Position = position
	explosion.BlastRadius = 8
	explosion.Parent = workspace
	for _, player in ipairs(game:GetService("Players"):GetPlayers()) do
		local character = player.Character
		local root = character and character:FindFirstChild("HumanoidRootPart")
		local humanoid = character and character:FindFirstChildOfClass("Humanoid")
		if root and humanoid and (root.Position - position).Magnitude <= explosion.BlastRadius then
			humanoid.Health = 0
		end
	end
	rocket:Destroy()
end

local travelled = 0
local connection
connection = game:GetService("RunService").Heartbeat:Connect(function(dt)
	if not rocket.Parent then connection:Disconnect() return end
	local step = rocket.CFrame.LookVector * 60 * dt
	local hit = workspace:Raycast(rocket.Position, step, params)
	if hit or travelled > 500 then
		connection:Disconnect()
		explode(hit and hit.Position or rocket.Position)
		return
	end
	travelled += step.Magnitude
	rocket.CFrame = rocket.CFrame + step
end)
