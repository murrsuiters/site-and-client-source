-- Test only (GOATED(ECH)'s SmartBone jiggle): what this client sees of the
-- SmartBone-tagged parts in characters ("[jiggle] ..." lines, every 5 s):
-- the tag, the Roots attribute, the bones, the Actors SmartBone made in
-- PlayerScripts, and whether the bones' Transform changes (moves) over time.
local Players = game:GetService("Players")
local CollectionService = game:GetService("CollectionService")
local me = Players.LocalPlayer
local last = {}
local function boneSum(part)
	-- SmartBone moves bones by setting WorldCFrame, which changes each bone's CFrame
	-- (relative to its parent); Transform is what animations change. Both count.
	local s, n = 0, 0
	for _, b in ipairs(part:GetDescendants()) do
		if b:IsA("Bone") then
			local c, t = b.CFrame, b.Transform
			s += c.Position.X * 3 + c.Position.Y * 5 + c.Position.Z * 7 + c.LookVector.X + c.LookVector.Y * 2
			s += t.Position.Magnitude + math.abs(t.LookVector.X) + math.abs(t.LookVector.Y)
			n += 1
		end
	end
	return s, n
end
-- From round 8: the camera right next to the morphed character (the headless
-- players' cameras stay where GOATED's intro left them, out of SmartBone's range).
local function placeCamera(name)
	local char = workspace:FindFirstChild(name)
	local root = char and char:FindFirstChild("HumanoidRootPart")
	if not root then return end
	local cam = workspace.CurrentCamera
	cam.CameraType = Enum.CameraType.Scriptable
	cam.CFrame = CFrame.lookAt(root.Position + Vector3.new(0, 2, 8), root.Position)
end
for round = 1, 30 do
	task.wait(5)
	if round == 9 or round == 20 then
		local char = workspace:FindFirstChild("local")
		local cam = workspace.CurrentCamera
		local out = { string.format("camera %s at %s subject %s", cam:GetFullName(), tostring(cam.CFrame.Position), tostring(cam.CameraSubject and cam.CameraSubject:GetFullName())) }
		for _, n in ipairs({ "HumanoidRootPart", "Torso", "Head", "Left Leg", "Orbs", "LowerL" }) do
			local x = char and char:FindFirstChild(n)
			local pos = x and (x:IsA("Model") and x:GetPivot().Position or x.Position)
			table.insert(out, n .. "=" .. (pos and string.format("%.0f,%.0f,%.0f", pos.X, pos.Y, pos.Z) or "none"))
		end
		local n = 0
		for _, m in ipairs(workspace:GetChildren()) do if m.Name == "local" then n += 1 end end
		print("[jiggle] positions (" .. n .. " models named local): " .. table.concat(out, " "))
		local cams = {}
		for _, c in ipairs(workspace:GetDescendants()) do
			if c:IsA("Camera") then table.insert(cams, string.format("%s%s at %s", c:GetFullName(), c == workspace.CurrentCamera and " (current)" or "", tostring(c.CFrame.Position))) end
		end
		print("[jiggle] cameras: " .. table.concat(cams, " | ") .. " ; CurrentCamera twice: " .. tostring(workspace.CurrentCamera.CFrame.Position) .. " / " .. tostring(workspace.CurrentCamera.CFrame.Position))
		local root = char and char:FindFirstChild("HumanoidRootPart")
		if root then
			local a, b = cam.CFrame.Position, root.Position
			local d = a - b
			print(string.format("[jiggle] math: cam %.1f,%.1f,%.1f root %.1f,%.1f,%.1f diff %.1f,%.1f,%.1f magnitude %.1f manual %.1f focus %s",
				a.X, a.Y, a.Z, b.X, b.Y, b.Z, d.X, d.Y, d.Z, d.Magnitude, math.sqrt(d.X * d.X + d.Y * d.Y + d.Z * d.Z), tostring(cam.Focus.Position)))
		end
	end
	local tagged = CollectionService:GetTagged("SmartBone")
	local inChars = {}
	for _, p in ipairs(tagged) do
		local model = p:FindFirstAncestorOfClass("Model")
		local owner = p
		while owner and not owner:FindFirstChildOfClass("Humanoid") do owner = owner.Parent end
		if owner then table.insert(inChars, { part = p, owner = owner.Name }) end
	end
	local actors = me:FindFirstChild("PlayerScripts") and me.PlayerScripts:FindFirstChild("Actors")
	local names = {}
	for i, a in ipairs(actors and actors:GetChildren() or {}) do if i <= 6 then table.insert(names, a.Name) end end
	print(string.format("[jiggle] %s round %d: %d tagged, %d in characters, Actors folder %s with %d (%s)", me.Name, round, #tagged, #inChars,
		tostring(actors ~= nil), actors and #actors:GetChildren() or 0, table.concat(names, ",")))
	for i, e in ipairs(inChars) do
		if i > 6 then break end
		local s, n = boneSum(e.part)
		local key = e.part:GetFullName()
		local moved = last[key] and math.abs(last[key] - s) > 1e-4
		last[key] = s
		local camDist = (workspace.CurrentCamera.CFrame.Position - e.part.Position).Magnitude
		local char = workspace:FindFirstChild(e.owner)
		local root = char and char:FindFirstChild("HumanoidRootPart")
		local rootDist = root and (root.Position - e.part.Position).Magnitude or -1
		local camRoot = root and (workspace.CurrentCamera.CFrame.Position - root.Position).Magnitude or -1
		if round == 9 then print(string.format("[jiggle] where: part %s at %s; root %s at %s; camera at %s", e.part:GetFullName(), tostring(e.part.Position), root and root:GetFullName() or "none", root and tostring(root.Position) or "-", tostring(workspace.CurrentCamera.CFrame.Position))) end
		print(string.format("[jiggle]   %s: %s (%s) Roots=%s bones=%d sum=%.4f moved=%s camera %.0f studs, from root %.1f, camera-root %.0f, anchored %s", e.owner, e.part.Name, e.part.Parent and e.part.Parent.Name or "?",
			tostring(e.part:GetAttribute("Roots")), n, s, tostring(moved), camDist, rootDist, camRoot, tostring(e.part.Anchored)))
	end
end
