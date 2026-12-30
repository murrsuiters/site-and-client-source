-- Classic R6 Animate (procedural, no animation assets): poses the shoulder
-- and hip Motor6Ds with SetDesiredAngle, like Roblox's original R6 Animate.
-- Poses: idle, walk (swing with speed), jump and fall (arms up), sit, climb,
-- tool held (right arm forward), tool slash / lunge ("toolanim" StringValue
-- the server half of a tool creates). The client's physics records carry
-- these joint angles, so other players see the same poses (3.3).
local character = script.Parent
local humanoid = character:WaitForChild("Humanoid")
local torso = character:WaitForChild("Torso")
local rightShoulder = torso:WaitForChild("Right Shoulder")
local leftShoulder = torso:WaitForChild("Left Shoulder")
local rightHip = torso:WaitForChild("Right Hip")
local leftHip = torso:WaitForChild("Left Hip")

local pose = "Standing"
local speed = 0
local toolAnim = nil
local toolAnimUntil = 0

local function set(joint, angle, maxVelocity)
	joint.MaxVelocity = maxVelocity or 0.15
	joint:SetDesiredAngle(angle)
end

humanoid.Running:Connect(function(s)
	speed = s
	pose = s > 0.5 and "Running" or "Standing"
end)
humanoid.Jumping:Connect(function(active) if active then pose = "Jumping" end end)
humanoid.FreeFalling:Connect(function(active) if active then pose = "FreeFall" elseif pose == "FreeFall" then pose = "Standing" end end)
humanoid.Climbing:Connect(function(s) pose = "Climbing"; speed = s end)
humanoid.Seated:Connect(function(active) pose = active and "Seated" or "Standing" end)
humanoid.Died:Connect(function() pose = "Dead" end)
humanoid.StateChanged:Connect(function(_, new)
	if new == Enum.HumanoidStateType.Landed then pose = "Standing" end
	if new == Enum.HumanoidStateType.Swimming then pose = "Running" end
end)

local function heldTool()
	for _, child in ipairs(character:GetChildren()) do
		if child:IsA("Tool") then return child end
	end
	return nil
end

local function step()
	local t = os.clock()
	if pose == "Jumping" or pose == "FreeFall" then
		-- Arms up, legs straight.
		set(rightShoulder, 3.14, 0.5)
		set(leftShoulder, -3.14, 0.5)
		set(rightHip, 0, 0.5)
		set(leftHip, 0, 0.5)
		return
	elseif pose == "Seated" then
		set(rightShoulder, 3.14 / 2)
		set(leftShoulder, -3.14 / 2)
		set(rightHip, 3.14 / 2)
		set(leftHip, -3.14 / 2)
		return
	elseif pose == "Climbing" then
		local a = math.sin(t * 9) * 1
		set(rightShoulder, -0.5 + a, 0.5)
		set(leftShoulder, 0.5 + a, 0.5)
		set(rightHip, -a, 0.5)
		set(leftHip, -a, 0.5)
		return
	elseif pose == "Dead" then
		return
	end
	-- Standing / running: swing with speed (amplitude 1 at walking speed).
	local amplitude = pose == "Running" and math.clamp(speed / 16, 0.25, 1) or 0.1
	local frequency = pose == "Running" and 9 or 1
	local a = amplitude * math.sin(t * frequency)
	set(rightShoulder, a, 0.15)
	set(leftShoulder, a, 0.15)
	set(rightHip, -a, 0.15)
	set(leftHip, -a, 0.15)
	-- A held tool: right arm forward; slash / lunge from "toolanim".
	local tool = heldTool()
	if tool then
		local anim = tool:FindFirstChild("toolanim")
		if anim and anim:IsA("StringValue") then
			toolAnim = anim.Value
			toolAnimUntil = t + 0.5
			anim:Destroy()
		end
		if toolAnim == "Slash" and t < toolAnimUntil then
			set(rightShoulder, 0, 0.5)
		elseif toolAnim == "Lunge" and t < toolAnimUntil then
			set(rightShoulder, 1.57, 0.5)
			set(leftShoulder, 1, 0.5)
			set(rightHip, 1.57, 0.5)
			set(leftHip, 1, 0.5)
		else
			toolAnim = nil
			set(rightShoulder, 1.57, 0.1)
		end
	end
end

while character.Parent do
	step()
	task.wait(0.05)
end
