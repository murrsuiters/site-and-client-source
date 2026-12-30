-- Test only (morph copy test): when the server test script sets ReplicatedStorage.MorphShot to "<n>|<label>|<view>", points
-- the camera at this player's character (front / back / head) and asks the driver for a screenshot a few seconds later
-- (the morph has to reach this client first).
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local view = "front"
-- GOATED's intro: click "Play" (the driver clicks the page) until it is gone
task.spawn(function()
	task.wait(30)
	local function shown(d)
		while d and d ~= gui do
			if d:IsA("GuiObject") and not d.Visible then return false end
			if d:IsA("ScreenGui") and not d.Enabled then return false end
			d = d.Parent
		end
		return true
	end
	for _ = 1, 40 do
		local found
		for _, d in ipairs(gui:GetDescendants()) do
			if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then found = d break end
		end
		if not found then break end
		print("[uitest] click play 648 676")
		task.wait(4)
	end
end)
RunService.RenderStepped:Connect(function()
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	if not root or workspace.CurrentCamera.CameraType == Enum.CameraType.Custom and view == "none" then return end
	local cam = workspace.CurrentCamera
	cam.CameraType = Enum.CameraType.Scriptable
	local look = root.CFrame.LookVector
	local focus, eye
	if view == "back" then focus = root.Position + Vector3.new(0, -0.3, 0); eye = focus - look * 6 + Vector3.new(0, 1.2, 0)
	elseif view == "head" then focus = root.Position + Vector3.new(0, 1.4, 0); eye = focus + look * 4.5 + Vector3.new(0, 0.4, 0)
	elseif view == "far" then focus = root.Position + Vector3.new(0, 0.5, 0); eye = focus + look * 11 + Vector3.new(0, 1.5, 0)
	else focus = root.Position + Vector3.new(0, 0.2, 0); eye = focus + look * 6.5 + Vector3.new(0, 0.8, 0) end
	cam.CFrame = CFrame.lookAt(eye, focus)
end)
local shot = RS:WaitForChild("MorphShot", 300)
shot.Changed:Connect(function(value)
	local n, label, v = value:match("^(%d+)|(.-)|(%a+)$")
	if not n then return end
	view = v
	print("[morphshot] " .. n .. " " .. label .. " (" .. v .. ")")
	task.wait(6)
	print("[uitest] shot morph" .. n .. "-" .. label:gsub("[^%w]+", "_"))
end)
