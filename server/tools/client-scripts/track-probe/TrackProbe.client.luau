-- Animation probe: humanoid state changes, Running speeds and the playing
-- AnimationTracks. "[trackprobe] ..." lines.
local player = game:GetService("Players").LocalPlayer
local character = player.Character or player.CharacterAdded:Wait()
local humanoid = character:WaitForChild("Humanoid")
local animator = humanoid:WaitForChild("Animator")
local t0 = os.clock()
humanoid.StateChanged:Connect(function(old, new) print(string.format("[trackprobe] %.2f state %s -> %s", os.clock() - t0, old.Name, new.Name)) end)
humanoid.Running:Connect(function(speed) print(string.format("[trackprobe] %.2f running %.2f", os.clock() - t0, speed)) end)
for _ = 1, 120 do
	task.wait(0.5)
	local names = {}
	for _, track in ipairs(animator:GetPlayingAnimationTracks()) do
		table.insert(names, string.format("%s w%.2f s%.2f", track.Name, track.WeightCurrent, track.Speed))
	end
	print(string.format("[trackprobe] %.2f tracks %s", os.clock() - t0, table.concat(names, "; ")))
end
