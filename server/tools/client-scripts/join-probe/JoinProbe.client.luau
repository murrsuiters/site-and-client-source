-- Test only: after joining (and the intro's Play), prints every 5 s where the character is, its humanoid state, the distance to the
-- ground below it and whether its parts are anchored, to catch "stuck floating in the air after joining".
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[joinprobe]", ...) end
local function shown(d)
	while d and d ~= gui do
		if d:IsA("GuiObject") and not d.Visible then return false end
		if d:IsA("ScreenGui") and not d.Enabled then return false end
		d = d.Parent
	end
	return true
end
local t0 = os.clock()
task.spawn(function()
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
end)
for i = 1, 14 do
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	local hum = c and c:FindFirstChildOfClass("Humanoid")
	local ground = root and workspace:Raycast(root.Position, Vector3.new(0, -300, 0), (function() local p = RaycastParams.new() p.FilterDescendantsInstances = { c } p.FilterType = Enum.RaycastFilterType.Exclude return p end)())
	say(("t=%.0f"):format(os.clock() - t0), "char", c and c.Name or "none", "y", root and ("%.1f"):format(root.Position.Y) or "-", "above ground", ground and ("%.1f"):format(root.Position.Y - ground.Position.Y) or "NO GROUND", "state", hum and hum:GetState().Name or "-", "anchored", root and tostring(root.Anchored) or "-", "health", hum and hum.Health or "-", "cam", workspace.CurrentCamera.CameraType.Name)
	task.wait(5)
end
