-- Float guard: "stuck floating in the air after joining, reset does nothing". If this player's character hangs motionless above
-- the ground (no floor under its feet, almost no speed, ground within 12 studs below, not sitting) for 4 seconds, this frees it in
-- steps (every 4 s it stays stuck): 1) un-anchor the root and let the Humanoid fall, 2) push it down, 3) put it on the ground
-- under it. Each step prints a "[floatguard]" line with what was seen (anchored, state, speed), which says why it happened.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local params = RaycastParams.new()
params.FilterType = Enum.RaycastFilterType.Exclude
local stuck, step, since, last = 0, 0, os.clock(), nil
local function ground(root, character)
	local ignore = { character }
	for _ = 1, 4 do
		params.FilterDescendantsInstances = ignore
		local hit = workspace:Raycast(root.Position, Vector3.new(0, -12, 0), params)
		if not hit then return nil end
		if hit.Instance.CanCollide and hit.Instance.Transparency < 0.95 or hit.Instance:IsA("Terrain") then return hit end
		table.insert(ignore, hit.Instance)
	end
end
while true do
	task.wait(0.5)
	local character = me.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	local hum = character and character:FindFirstChildOfClass("Humanoid")
	if character ~= last then last, stuck, step, since = character, 0, 0, os.clock() end
	if not (root and hum) or hum.Health <= 0 or hum.Sit or os.clock() - since < 10 then
		stuck, step = 0, 0
	else
		local hit = ground(root, character)
		if hum.FloorMaterial == Enum.Material.Air and root.AssemblyLinearVelocity.Magnitude < 1 and hit and (root.Position.Y - hit.Position.Y) > 4.5 then
			stuck += 0.5
		else
			stuck, step = 0, 0
		end
		if stuck >= 4 then
			stuck = 0
			step += 1
			print(("[floatguard] step %d: anchored=%s state=%s platformstand=%s speed=%.2f height above ground=%.1f walkspeed=%s"):format(step, tostring(root.Anchored), hum:GetState().Name, tostring(hum.PlatformStand), root.AssemblyLinearVelocity.Magnitude, root.Position.Y - hit.Position.Y, tostring(hum.WalkSpeed)))
			if step == 1 then
				root.Anchored = false
				hum.PlatformStand = false
				hum:ChangeState(Enum.HumanoidStateType.Freefall)
			elseif step == 2 then
				root.Anchored = false
				root.AssemblyLinearVelocity = Vector3.new(0, -40, 0)
			else
				root.Anchored = false
				root.CFrame = root.CFrame.Rotation + (hit.Position + Vector3.new(0, hum.HipHeight + root.Size.Y / 2 + 0.3, 0))
				root.AssemblyLinearVelocity = Vector3.zero
				step = 0
			end
		end
	end
end
