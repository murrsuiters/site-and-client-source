-- Test only (GOATED(ECH) animations as the other players see them): player
-- "local" plays "Back Shots" from the animation menu (LocalScriptAPI.PlayAnimation,
-- as the menu does); every client prints each character's root position and
-- how upright its root and torso are, once a second.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local api = game:GetService("ReplicatedStorage"):WaitForChild("LocalScriptAPI", 60)
task.spawn(function()
	if me.Name ~= "local" or not api then return end
	task.wait(30)
	local gui = me:WaitForChild("PlayerGui")
	local anim
	for _, d in ipairs(gui:GetDescendants()) do
		if d:IsA("TextButton") and d.Text == (_G.POSE_ANIM or "Back Shots") then
			for _, c in ipairs(d:GetChildren()) do if c:IsA("ObjectValue") and c.Value then anim = c.Value end end
			if anim then break end
		end
	end
	print("[pose] playing", anim and anim:GetFullName() or "nothing found")
	if anim then
		local ok, err = pcall(function() return api.PlayAnimation:InvokeServer(anim, me.Character, nil, nil) end)
		print("[pose] PlayAnimation", ok, err)
	end
end)
for _ = 1, 70 do
	task.wait(1)
	for _, p in ipairs(Players:GetPlayers()) do
		local c = p.Character
		local root = c and c:FindFirstChild("HumanoidRootPart")
		local torso = c and c:FindFirstChild("Torso")
		if root and torso then
			print(string.format("[pose] %s sees %s root %.1f %.1f %.1f rootUpY %.2f torsoUpY %.2f", me.Name, p.Name, root.Position.X, root.Position.Y, root.Position.Z, root.CFrame.UpVector.Y, torso.CFrame.UpVector.Y))
		end
	end
end
