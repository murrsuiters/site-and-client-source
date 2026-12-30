-- Timebomb countdown (LinkedSource 1014616, a disabled template cloned into
-- each bomb). Original implementation: flashes faster and faster for about
-- 4 seconds, then explodes, killing humanoids within the blast radius.
local bomb = script.Parent
if not bomb:IsA("BasePart") then return end
local delay = 0.5
local red = false
for _ = 1, 12 do
	red = not red
	bomb.BrickColor = BrickColor.new(red and "Really red" or "Really black")
	task.wait(delay)
	delay = math.max(0.1, delay * 0.85)
end
local explosion = Instance.new("Explosion")
explosion.Position = bomb.Position
explosion.BlastRadius = 12
explosion.Parent = workspace
for _, player in ipairs(game:GetService("Players"):GetPlayers()) do
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if root and humanoid and (root.Position - bomb.Position).Magnitude <= explosion.BlastRadius then
		humanoid.Health = 0
	end
end
bomb:Destroy()
