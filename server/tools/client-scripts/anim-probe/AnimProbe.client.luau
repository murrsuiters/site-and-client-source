-- Animate probe: the highest Right Shoulder target angle seen each second
-- (arms up on a jump = about 3.14). "[animprobe] ..." lines.
local player = game:GetService("Players").LocalPlayer
local character = player.Character or player.CharacterAdded:Wait()
local shoulder = character:WaitForChild("Torso"):WaitForChild("Right Shoulder")
local humanoid = character:WaitForChild("Humanoid")
local peak, states = -10, {}
humanoid.StateChanged:Connect(function(_, new) states[new.Name] = true end)
for _ = 1, 60 do
	local t0 = os.clock()
	while os.clock() - t0 < 1 do peak = math.max(peak, shoulder.DesiredAngle); task.wait(0.05) end
	local names = {}
	for name in pairs(states) do table.insert(names, name) end
	print(string.format("[animprobe] peak %.2f states %s", peak, table.concat(names, ",")))
	peak, states = -10, {}
end
