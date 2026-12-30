local FIRE = false
-- Test only (tools/server-scripts/morph-edit): FIRE = true sends a Rod edit (size 1.6, move 0.3 / 0.2 / -0.1) 55 s after the script starts; the window's
-- existence is printed either way.
local RS = game:GetService("ReplicatedStorage")
local Players = game:GetService("Players")
task.wait(55)
local remote = RS:WaitForChild("ReggieMorphEdit", 60)
print("[edittest] remote " .. tostring(remote ~= nil) .. ", window " .. tostring(Players.LocalPlayer.PlayerGui:FindFirstChild("ReggieMorphEdit") ~= nil))
if FIRE and remote then
	remote:FireServer("set", "Rod", 1.6, 0.3, 0.2, -0.1)
	print("[edittest] fired the edit")
end
