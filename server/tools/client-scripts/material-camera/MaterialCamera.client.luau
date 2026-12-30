-- Screenshot helper for the material test (place 9000100): holds the camera
-- in front of the row of 16 material blocks (x -30..30, z -14), cycling
-- between the left and right half every 8 s. CHARACTER_SCRIPTS=material-camera.
task.wait(2)
-- Neon is not in the row: three local Neon blocks in front of it (this
-- client only), pink, cyan and yellow.
for i, color in ipairs({ Color3.fromRGB(255, 80, 180), Color3.fromRGB(0, 230, 255), Color3.fromRGB(255, 230, 0) }) do
	local neon = Instance.new("Part")
	neon.Name = "NeonTest" .. i
	neon.Anchored = true
	neon.Size = Vector3.new(2, 2, 2)
	neon.Material = Enum.Material.Neon
	neon.Color = color
	neon.CFrame = CFrame.new(-19 + i * 4, 1, -8)
	neon.Parent = workspace
end
local camera = workspace.CurrentCamera
camera.CameraType = Enum.CameraType.Scriptable
local views = {
	CFrame.lookAt(Vector3.new(-15, 5, -2), Vector3.new(-15, 1.5, -14)),
	CFrame.lookAt(Vector3.new(15, 5, -2), Vector3.new(15, 1.5, -14)),
}
local i = 1
while true do
	camera.CFrame = views[i]
	task.wait(8)
	i = i % #views + 1
end
