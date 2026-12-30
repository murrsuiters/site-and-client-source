-- Accessory adjustment probe: asks GOATED(ECH)'s avatar loader
-- (ReplicatedStorage.CharUser) for a Roblox user's avatar, then prints each
-- accessory's handle size and how far its weld puts it from the character
-- attachment ("[adjust] ..." lines). An adjusted accessory shows the user's
-- offset (e.g. 0, -0.08, 0) and a scaled size.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local USER = "chickenfingers"
task.wait(12)
local remote = ReplicatedStorage:WaitForChild("CharUser", 10)
if not remote then
	print("[adjust] no CharUser remote")
	return
end
remote:FireServer(USER, false)
print("[adjust] asked for " .. USER)
task.wait(25)
local character = Players.LocalPlayer.Character
for _, accessory in ipairs(character and character:GetChildren() or {}) do
	if accessory:IsA("Accessory") then
		local handle = accessory:FindFirstChild("Handle")
		local weld = handle and handle:FindFirstChild("AccessoryWeld")
		local own = handle and handle:FindFirstChildOfClass("Attachment")
		local target
		if own then
			for _, part in ipairs(character:GetChildren()) do
				local a = part:IsA("BasePart") and part:FindFirstChild(own.Name)
				if a and a:IsA("Attachment") and part ~= handle then target = a break end
			end
		end
		local delta = (weld and target) and (weld.C1.Position - target.Position) or nil
		local fmt = function(v) return v and string.format("%.3f,%.3f,%.3f", v.X, v.Y, v.Z) or "nil" end
		print(string.format("[adjust] %s size=%s offset=%s", accessory.Name, fmt(handle and handle.Size), fmt(delta)))
	end
end
-- Where each item sits on the head (head space), and a close-up of the face.
local head = character and character:FindFirstChild("Head")
if head then
	local mesh = head:FindFirstChildOfClass("SpecialMesh")
	print(string.format("[adjust] Head size=%s mesh=%s", tostring(head.Size), mesh and (mesh.MeshType.Name .. " " .. tostring(mesh.Scale)) or "none"))
	for _, accessory in ipairs(character:GetChildren()) do
		local handle = accessory:IsA("Accessory") and accessory:FindFirstChild("Handle")
		if handle then
			local p = head.CFrame:PointToObjectSpace(handle.Position)
			local own = handle:FindFirstChildOfClass("Attachment")
			print(string.format("[adjust] %s at %.2f,%.2f,%.2f via %s transp=%s", accessory.Name, p.X, p.Y, p.Z, own and own.Name or "?", tostring(handle.Transparency)))
		end
	end
	local camera = workspace.CurrentCamera
	camera.CameraType = Enum.CameraType.Scriptable
	for _ = 1, 40 do
		camera.CFrame = CFrame.lookAt((head.CFrame * CFrame.new(0, 0.2, -3.2)).Position, head.Position + Vector3.new(0, 0.2, 0))
		task.wait(0.25)
	end
end
print("[adjust] done")
