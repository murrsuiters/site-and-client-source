-- Rocket launcher client half (LinkedSource 1014653). The original LinkedSource code can't be
-- downloaded without a Roblox login; this is an original implementation of
-- the classic gear contract: the client keeps Humanoid.TargetPoint at the
-- mouse position, and the server half reads it when the tool is activated.
-- Today's client doesn't replicate TargetPoint, so the aim also goes through
-- the TargetPointRelay RemoteEvent the host adds to linked tools.
local tool = script.Parent
local mouse = nil
local relay = tool:WaitForChild("TargetPointRelay", 10) -- added by the host
local lastSent = 0
local function aim(throttle)
	local character = tool.Parent
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if not humanoid or not mouse then return end
	local point = mouse.Hit.Position
	humanoid.TargetPoint = point
	if relay and (not throttle or os.clock() - lastSent > 0.1) then
		lastSent = os.clock()
		relay:FireServer(point)
	end
end
tool.Equipped:Connect(function(m)
	mouse = m
	mouse.Icon = "rbxasset://textures/GunCursor.png"
	mouse.Button1Down:Connect(aim)
	mouse.Move:Connect(function() aim(true) end)
end)
tool.Unequipped:Connect(function() mouse = nil end)
tool.Activated:Connect(aim)
