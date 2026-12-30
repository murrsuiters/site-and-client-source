-- Test only: why a character floats. Prints "[float] ..." lines: its rig and
-- collision parts, its humanoid state, and what is under it (what a ray hits,
-- and the parts in a thin box under its feet).
local Players = game:GetService("Players")
local player = Players.LocalPlayer
local character = player.Character or player.CharacterAdded:Wait()
local humanoid = character:WaitForChild("Humanoid")
local root = character:WaitForChild("HumanoidRootPart")
local t0 = os.clock()
local function stamp() return string.format("%.2f", os.clock() - t0) end
humanoid.StateChanged:Connect(function(old, new) print("[float]", stamp(), "state", old.Name, "->", new.Name) end)
task.wait(2)
print("[float]", stamp(), "rig", humanoid.RigType.Name, "hip", humanoid.HipHeight, "scale", character:GetScale())
for _, p in ipairs(character:GetDescendants()) do
	if p:IsA("BasePart") then
		print("[float] part", p:GetFullName(), p.ClassName, "size", tostring(p.Size), "collide", tostring(p.CanCollide), "massless", tostring(p.Massless), "anchored", tostring(p.Anchored))
	end
end
local params = RaycastParams.new()
params.FilterDescendantsInstances = { character }
params.FilterType = Enum.RaycastFilterType.Exclude
local overlap = OverlapParams.new()
overlap.FilterDescendantsInstances = { character }
overlap.FilterType = Enum.RaycastFilterType.Exclude
local function describe(part)
	return string.format("%s (%s, collide %s, transparency %.2f, size %s)", part:GetFullName(), part.ClassName, tostring(part.CanCollide), part.Transparency, tostring(part.Size))
end
local function looks()
	local parts = {}
	for _, name in ipairs({ "Head", "Torso", "Left Arm", "Left Leg" }) do
		local part = character:FindFirstChild(name)
		if part then table.insert(parts, string.format("%s %d,%d,%d", name, part.Color.R * 255, part.Color.G * 255, part.Color.B * 255)) end
	end
	local colors = character:FindFirstChildOfClass("BodyColors")
	local shirt, pants = character:FindFirstChildOfClass("Shirt"), character:FindFirstChildOfClass("Pants")
	print("[float] looks", table.concat(parts, "; "), "| BodyColors", colors and string.format("%d,%d,%d", colors.TorsoColor3.R * 255, colors.TorsoColor3.G * 255, colors.TorsoColor3.B * 255) or "none",
		"| shirt", shirt and shirt.ShirtTemplate or "none", "| pants", pants and pants.PantsTemplate or "none", "| accessories", #humanoid:GetAccessories())
end
local function meshes()
	for _, d in ipairs(character:GetDescendants()) do
		if d:IsA("SpecialMesh") or d:IsA("MeshPart") then
			print("[float] mesh", d:GetFullName(), d.ClassName, "mesh", d.MeshId, "texture", d:IsA("SpecialMesh") and d.TextureId or d.TextureID)
		end
	end
end
task.delay(8, meshes)
for i = 1, 40 do
	if i % 5 == 1 then looks() end
	local hit = workspace:Raycast(root.Position, Vector3.new(0, -60, 0), params)
	local ground = hit and string.format("%s %.2f below root, material %s", describe(hit.Instance), root.Position.Y - hit.Position.Y, hit.Material.Name) or "nothing within 60"
	print("[float]", stamp(), "root", tostring(root.Position), "vel", tostring(root.AssemblyLinearVelocity), "state", humanoid:GetState().Name, "floor", humanoid.FloorMaterial.Name, "| ray:", ground)
	local feet = root.CFrame * CFrame.new(0, -3.1, 0)
	local under = workspace:GetPartBoundsInBox(feet, Vector3.new(2.5, 1.2, 1.5), overlap)
	for i, part in ipairs(under) do
		if i > 6 then break end
		print("[float]   under feet:", describe(part))
	end
	task.wait(1.5)
end
