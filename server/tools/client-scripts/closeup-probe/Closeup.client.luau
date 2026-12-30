-- Test only (texture checks): puts the camera a few studs from something
-- showing a given image: a MeshPart with that TextureID (GOATED(ECH)'s boat
-- by default), or a part with a Texture or Decal of it, and holds the view.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local WANT = "515454811"
print("[closeup] running")
local character = me.Character or me.CharacterAdded:Wait()
task.wait(20)
local part, normal
for _, d in ipairs(workspace:GetDescendants()) do
	if d:IsA("MeshPart") and string.find(d.TextureID, WANT, 1, true) then
		part = d
		normal = d.CFrame.LookVector
		break
	elseif (d:IsA("Texture") or d:IsA("Decal")) and string.find(d.Texture, WANT, 1, true) and d.Parent:IsA("BasePart") then
		part = d.Parent
		normal = part.CFrame:VectorToWorldSpace(Vector3.FromNormalId(d.Face))
		break
	end
end
if not part then print("[closeup] nothing shows", WANT) return end
local distance = math.max(part.Size.X, part.Size.Y, part.Size.Z) * 0.9 + 2
local eye = part.Position + normal * distance + Vector3.new(0, distance * 0.3, 0)
print("[closeup] at", part:GetFullName(), "size", tostring(part.Size), "distance", distance)
character:WaitForChild("HumanoidRootPart").CFrame = CFrame.new(eye + Vector3.new(0, 3, 0))
local camera = workspace.CurrentCamera
camera.CameraType = Enum.CameraType.Scriptable
RunService.RenderStepped:Connect(function()
	camera.CFrame = CFrame.lookAt(eye, part.Position + Vector3.new(0.01, 0, 0))
end)
