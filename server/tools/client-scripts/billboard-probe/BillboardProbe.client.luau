-- Test only: which 3D GUI draws in this client? In front of the camera:
--   a green part (sanity), three BillboardGuis on it (red Frame, ImageLabel,
--   TextLabel), and a SurfaceGui with text on a white part.
local Players = game:GetService("Players")
local character = Players.LocalPlayer.Character or Players.LocalPlayer.CharacterAdded:Wait()
local root = character:WaitForChild("HumanoidRootPart", 10)
task.wait(4)
local camera = workspace.CurrentCamera
local look = camera.CFrame.LookVector * Vector3.new(1, 0, 1)
local base = root.Position + look.Unit * 10 + Vector3.new(0, 2, 0)

local function part(offset, color, size)
	local p = Instance.new("Part")
	p.Anchored = true
	p.CanCollide = false
	p.Size = size or Vector3.new(1, 1, 1)
	p.Color = color
	p.CFrame = CFrame.lookAt(base + offset, base + offset - look)
	p.Parent = workspace
	return p
end
local anchor = part(Vector3.new(0, 0, 0), Color3.new(0, 1, 0))
local function board(name, y, make)
	local b = Instance.new("BillboardGui")
	b.Name = name
	b.Size = UDim2.fromOffset(120, 40)
	b.StudsOffset = Vector3.new(0, y, 0)
	b.LightInfluence = 0
	b.Adornee = anchor
	b.Parent = Players.LocalPlayer.PlayerGui
	make(b)
end
board("FrameBoard", 2, function(b)
	local f = Instance.new("Frame"); f.Size = UDim2.fromScale(1, 1); f.BackgroundColor3 = Color3.new(1, 0, 0); f.Parent = b
end)
board("ImageBoard", 4, function(b)
	local i = Instance.new("ImageLabel"); i.Size = UDim2.fromScale(1, 1); i.BackgroundColor3 = Color3.new(0, 0, 1)
	i.Image = "rbxasset://textures/ui/TopBar/coloredlogo@2x.png"; i.Parent = b
end)
board("TextBoard", 6, function(b)
	local t = Instance.new("TextLabel"); t.Size = UDim2.fromScale(1, 1); t.BackgroundColor3 = Color3.new(1, 1, 1)
	t.TextColor3 = Color3.new(0, 0, 0); t.TextSize = 24; t.Text = "Billboard"; t.Parent = b
end)
local wall = part(Vector3.new(6, 1, 0), Color3.new(1, 1, 1), Vector3.new(4, 2, 0.2))
local surface = Instance.new("SurfaceGui")
surface.Face = Enum.NormalId.Front
surface.LightInfluence = 0
surface.Adornee = wall
surface.Parent = Players.LocalPlayer.PlayerGui
local st = Instance.new("TextLabel"); st.Size = UDim2.fromScale(1, 1); st.BackgroundColor3 = Color3.new(1, 1, 0)
st.TextColor3 = Color3.new(0, 0, 0); st.TextScaled = true; st.Text = "Surface"; st.Parent = surface
print("[bb] made")
