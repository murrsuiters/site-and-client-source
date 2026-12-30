-- Test only (phone emulation, client/tools/mobile-demo): prints what the engine reports about touch input and every touch it gets, and the
-- movement the character makes.
local UIS = game:GetService("UserInputService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local say = function(...) print("[touchinput]", ...) end
say("TouchEnabled", tostring(UIS.TouchEnabled), "KeyboardEnabled", tostring(UIS.KeyboardEnabled), "MouseEnabled", tostring(UIS.MouseEnabled), "GamepadEnabled", tostring(UIS.GamepadEnabled))
local counts = { began = 0, moved = 0, ended = 0, input = 0 }
UIS.TouchStarted:Connect(function(t, gp) counts.began += 1 say("TouchStarted", tostring(t.Position), "gameProcessed", tostring(gp)) end)
task.spawn(function()
	local ok, pm = pcall(function() return require(me:WaitForChild("PlayerScripts"):WaitForChild("PlayerModule", 60)) end)
	if ok then local c = pm:GetControls() task.wait(10) say("controls enabled", tostring(c.enabled), "active controller", tostring(c.activeController and c.activeController.moveVector), "touch move vector", tostring(c:GetMoveVector())) while true do task.wait(5) say("moveVector", tostring(c:GetMoveVector())) end else say("PlayerModule", tostring(pm)) end
end)
UIS.TouchMoved:Connect(function(t, gp) counts.moved += 1 end)
UIS.InputChanged:Connect(function(i) if i.UserInputType == Enum.UserInputType.Touch then counts.changed = (counts.changed or 0) + 1 end end)
UIS.TouchEnded:Connect(function() counts.ended += 1 end)
UIS.InputBegan:Connect(function(i, gp) if i.UserInputType == Enum.UserInputType.Touch then counts.input += 1 say("InputBegan touch", tostring(i.Position), "gameProcessed", tostring(gp)) end end)
task.spawn(function()
	while true do
		task.wait(5)
		local c = me.Character
		local root = c and c:FindFirstChild("HumanoidRootPart")
		local hum = c and c:FindFirstChildOfClass("Humanoid")
		say("counts began/moved/ended/changed", counts.began, counts.moved, counts.ended, counts.changed or 0, "| root", root and tostring(root.Position) or "-", "| MoveDirection", hum and tostring(hum.MoveDirection) or "-", "| WalkSpeed", hum and tostring(hum.WalkSpeed) or "-")
	end
end)
