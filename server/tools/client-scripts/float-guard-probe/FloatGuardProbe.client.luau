-- Test only (float-guard): after joining, lifts this character 7 studs and anchors it (a stand-in for a character stuck in the
-- air), then prints whether and when it is back on the ground.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[floattest]", ...) end
local function shown(d)
	while d and d ~= gui do
		if d:IsA("GuiObject") and not d.Visible then return false end
		if d:IsA("ScreenGui") and not d.Enabled then return false end
		d = d.Parent
	end
	return true
end
task.wait(15)
for _ = 1, 30 do
	local found
	for _, d in ipairs(gui:GetDescendants()) do
		if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then found = d break end
	end
	if not found then break end
	print("[uitest] click play 648 676")
	task.wait(4)
end
task.wait(20)
local root = me.Character:WaitForChild("HumanoidRootPart")
local y0 = root.Position.Y
say("normal height", ("%.1f"):format(y0))
root.CFrame = root.CFrame + Vector3.new(0, 7, 0)
root.Anchored = true
root.AssemblyLinearVelocity = Vector3.zero
for i = 1, 14 do
	task.wait(2)
	say(("t=%ds"):format(i * 2), "height above normal", ("%.1f"):format(root.Position.Y - y0), "anchored", tostring(root.Anchored))
end
