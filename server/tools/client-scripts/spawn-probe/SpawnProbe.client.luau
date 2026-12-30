-- Test only (phone emulation): the character after spawning, once a second: position, anchored, Humanoid state, what a
-- raycast down hits, the camera's position and look direction.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local started = os.clock()
-- From 20 s: north across the beach (where the run that went wrong went) in 25-stud hops every 1.5 s, 400 studs, then
-- back the same way.
task.delay(20, function()
	local path = {}
	for z = 1626, 2026, 25 do table.insert(path, Vector3.new(-735, 1656, z)) end
	for z = 2026, 1626, -25 do table.insert(path, Vector3.new(-735, 1656, z)) end
	for _, to in ipairs(path) do
		local c = me.Character
		local root = c and c:FindFirstChild("HumanoidRootPart")
		if root then root.CFrame = CFrame.new(to) end
		task.wait(1.5)
	end
end)
while os.clock() - started < 90 do
	task.wait(1)
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	local hum = c and c:FindFirstChildOfClass("Humanoid")
	local cam = workspace.CurrentCamera
	local hit = "-"
	if root then
		local params = RaycastParams.new()
		params.FilterType = Enum.RaycastFilterType.Exclude
		params.FilterDescendantsInstances = { c }
		local r = workspace:Raycast(root.Position, Vector3.new(0, -80, 0), params)
		hit = r and (r.Instance:GetFullName() .. string.format(" d=%.1f", root.Position.Y - r.Position.Y)) or "nothing"
	end
	local p = root and root.Position
	local up = root and root.CFrame.UpVector
	print(string.format("[spawn] t+%d at=%s up=%s anchored=%s state=%s sit=%s hit=%s cam=%s look=%s subject=%s type=%s",
		math.floor(os.clock() - started),
		p and string.format("%.0f,%.0f,%.0f", p.X, p.Y, p.Z) or "-",
		up and string.format("%.2f,%.2f,%.2f", up.X, up.Y, up.Z) or "-",
		root and tostring(root.Anchored) or "-",
		hum and tostring(hum:GetState()) or "-",
		hum and tostring(hum.Sit) or "-",
		hit,
		string.format("%.0f,%.0f,%.0f", cam.CFrame.Position.X, cam.CFrame.Position.Y, cam.CFrame.Position.Z),
		string.format("%.2f,%.2f,%.2f", cam.CFrame.LookVector.X, cam.CFrame.LookVector.Y, cam.CFrame.LookVector.Z),
		cam.CameraSubject and cam.CameraSubject:GetFullName() or "-", tostring(cam.CameraType)))
end
