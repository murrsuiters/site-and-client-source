-- Test only: do Handles / ArcHandles (the arrows and rings of Studio's move tool) draw in this client, and do their drag events arrive?
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local say = function(...) print("[handlestest]", string.format("t=%d", DateTime.now().UnixTimestampMillis % 1000000), ...) end
local _ = me.Character or me.CharacterAdded:Wait()
if me.Name ~= "local" then task.wait(120) return end
task.wait(25)
print("[uitest] click play 648 676")
task.wait(5)
local root = me.Character:WaitForChild("HumanoidRootPart")
local camera = workspace.CurrentCamera
local part = Instance.new("Part")
part.Name = "ReggieGizmoTest"
part.Anchored = true
part.CanCollide = false
part.CanQuery = false
part.CanTouch = false
part.Transparency = 1
part.Size = Vector3.new(4, 4, 4)
part.CFrame = root.CFrame * CFrame.new(0, 1, -7)
part.Parent = workspace
local gui = me:WaitForChild("PlayerGui")
local function handles(name, faces, color)
	local h = Instance.new("Handles")
	h.Name = name
	h.Style = Enum.HandlesStyle.Movement
	h.Faces = faces
	h.Color3 = color
	h.Adornee = part
	h.Parent = gui
	h.MouseButton1Down:Connect(function(face) say(name, "down", face.Name) end)
	h.MouseDrag:Connect(function(face, distance) say(name, "drag", face.Name, distance) end)
	h.MouseButton1Up:Connect(function(face) say(name, "up", face.Name) end)
	return h
end
handles("X", Faces.new(Enum.NormalId.Right, Enum.NormalId.Left), Color3.fromRGB(255, 60, 60))
handles("Y", Faces.new(Enum.NormalId.Top, Enum.NormalId.Bottom), Color3.fromRGB(60, 220, 60))
handles("Z", Faces.new(Enum.NormalId.Back, Enum.NormalId.Front), Color3.fromRGB(70, 110, 255))
local arc = Instance.new("ArcHandles")
arc.Name = "Ring"
arc.Axes = Axes.new(Enum.Axis.Y)
arc.Color3 = Color3.fromRGB(60, 220, 60)
arc.Adornee = part
arc.Parent = gui
arc.MouseButton1Down:Connect(function(axis) say("ring down", axis.Name) end)
arc.MouseDrag:Connect(function(axis, angle, delta) say("ring drag", axis.Name, angle, delta) end)
camera.CameraType = Enum.CameraType.Scriptable
camera.CFrame = CFrame.new(part.Position + Vector3.new(7, 6, 9), part.Position)
task.wait(2)
say("shot now")
print("[uitest] shot handles")
task.wait(3)
-- Drag the red (X) arrow, with the adornee following the drag: does the distance keep growing with the mouse, or does it shrink as the part moves?
local lastDist, startCF = 0, part.CFrame
local follow = true
for _, h in ipairs(gui:GetChildren()) do
	if h:IsA("Handles") and h.Name == "X" then
		h.MouseButton1Down:Connect(function() startCF = part.CFrame say("X down, part at", part.Position.X) end)
		h.MouseDrag:Connect(function(face, distance)
			if follow then part.CFrame = startCF * CFrame.new(face == Enum.NormalId.Right and distance or -distance, 0, 0) end
		end)
	end
end
local v = camera:WorldToViewportPoint(part.Position + Vector3.new(2.6, 0, 0))
say("arrow x at", v.X, v.Y)
print(string.format("[uitest] drag X %d %d %d %d", v.X, v.Y, v.X + 140, v.Y))
task.wait(5)
say("part moved to x", part.Position.X, "(started at", startCF.Position.X, ")")
-- And the ring: a drag around it.
local r = camera:WorldToViewportPoint(part.Position + Vector3.new(0, 0, 0))
say("done")
