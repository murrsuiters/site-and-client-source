-- Sword server half (LinkedSource 1014475). Original implementation of the
-- classic sword: a click slashes (10 damage), two clicks in quick succession
-- lunge (30 damage); the Handle damages humanoids it touches while swinging.
-- The "toolanim" StringValue is what the stock Animate script plays.
local tool = script.Parent
local handle = tool:WaitForChild("Handle")
local damage = 10
local swinging = false
local lastClick = 0

local function tag(humanoid)
	local player = game:GetService("Players"):GetPlayerFromCharacter(tool.Parent)
	if not player then return end
	local creator = Instance.new("ObjectValue")
	creator.Name = "creator"
	creator.Value = player
	creator.Parent = humanoid
	game:GetService("Debris"):AddItem(creator, 2)
end

handle.Touched:Connect(function(hit)
	if not swinging or not hit.Parent or hit.Parent == tool.Parent then return end
	local humanoid = hit.Parent:FindFirstChildOfClass("Humanoid")
	if humanoid and humanoid.Health > 0 then
		tag(humanoid)
		humanoid:TakeDamage(damage)
		swinging = false
	end
end)

tool.Activated:Connect(function()
	if not tool.Enabled then return end
	tool.Enabled = false
	local now = os.clock()
	local lunge = now - lastClick < 0.25
	lastClick = now
	damage = lunge and 30 or 10
	local animation = Instance.new("StringValue")
	animation.Name = "toolanim"
	animation.Value = lunge and "Lunge" or "Slash"
	animation.Parent = tool
	swinging = true
	task.wait(lunge and 0.8 or 0.4)
	swinging = false
	tool.Enabled = true
end)
