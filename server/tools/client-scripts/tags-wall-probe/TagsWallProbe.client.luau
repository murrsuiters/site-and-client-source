-- Test only (player-tags): gives this player an age and gender, points the camera at their face from 9 studs and puts a
-- wall (a client-side part) between the camera and the tag: no wall, one covering the left half of the tag, one covering
-- all of it, one covering the top half; asks the driver for a screenshot each time.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[wallprobe]", ...) end
if not me.Character then me.CharacterAdded:Wait() end
repeat task.wait(1) until me.Character and me.Character:FindFirstChild("Head")
task.wait(20)
local function shown(d)
	while d and d ~= gui do
		if d:IsA("GuiObject") and not d.Visible then return false end
		if d:IsA("ScreenGui") and not d.Enabled then return false end
		d = d.Parent
	end
	return true
end
local tries = 0
while tries < 40 do
	local found
	for _, d in ipairs(gui:GetDescendants()) do
		if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then found = d break end
	end
	if not found then break end
	print("[uitest] click play 648 676")
	tries += 1
	task.wait(4)
end
task.wait(10)
me:SetAttribute("ReggieAge", 24)
me:SetAttribute("ReggieGender", "Female")
local cam = workspace.CurrentCamera
cam.CameraType = Enum.CameraType.Scriptable
local function aim()
	local head = me.Character and me.Character:FindFirstChild("Head")
	if not head then return end
	local look = head.CFrame.LookVector
	local focus = head.Position + Vector3.new(0, 1.2, 0)
	cam.CFrame = CFrame.lookAt(focus + look * 9 + Vector3.new(0, 0.3, 0), focus)
end
RunService.RenderStepped:Connect(aim)
task.wait(3)
local wall
local function setWall(rightEdge, leftEdge, top, bottom)
	if wall then wall:Destroy() wall = nil end
	if not rightEdge then return end
	local head = me.Character.Head
	local tagPos = head.Position + Vector3.new(0, 2.4, 0)
	local rel = cam.CFrame:PointToObjectSpace(tagPos) -- x right, y up, -z forward
	local depth = 5
	local k = depth / -rel.Z
	local cx, cy = rel.X * k, rel.Y * k
	local halfW = 130 * math.clamp(14 / (tagPos - cam.CFrame.Position).Magnitude, 0.45, 1) / 720 * 2 * math.tan(math.rad(cam.FieldOfView / 2)) * depth / 2 -- the tag's half width in studs at the wall's depth
	local x0, x1 = cx + (leftEdge or -1) * halfW, cx + rightEdge * halfW
	local y0, y1 = cy + (bottom or -1) * 0.7, cy + (top or 1) * 0.7
	wall = Instance.new("Part")
	wall.Anchored = true
	wall.CanCollide = true
	wall.Material = Enum.Material.Brick
	wall.Color = Color3.fromRGB(160, 60, 60)
	wall.Size = Vector3.new(x1 - x0, y1 - y0, 0.2)
	wall.CFrame = cam.CFrame * CFrame.new((x0 + x1) / 2, (y0 + y1) / 2, -depth)
	wall.Parent = workspace
end
local cases = {
	{ "nowall" }, { "lefthalf", 0, -3 }, { "full", 3, -3, 3, -3 }, { "tophalf", 3, -3, 3, 0 },
}
for i, c in ipairs(cases) do
	setWall(c[2], c[3], c[4], c[5])
	task.wait(4)
	say(c[1])
	print("[uitest] shot wall" .. i .. "-" .. c[1])
	task.wait(4)
end
say("done")
