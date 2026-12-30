-- GOATED(ECH): a free camera for phones and tablets (and any screen: it works with a mouse too, but its button only shows on a touch device).
--
-- A small "Freecam" button at the top centre. In freecam the character stays where it is (the game's own thumbstick and jump button are
-- hidden so they don't move it) and the camera is yours:
--   left thumbstick   move (forward and back follow where the camera looks, so it flies)
--   drag the right    look around
--   up / down         rise and sink     +  / -  zoom (field of view)     speed  1x, 3x, 0.3x
--   hide UI           takes every other menu off the screen for a clean picture (tap "show UI" to bring them back)
--   exit              back to the normal camera
-- ReplicatedStorage attribute FreecamShow = true shows the button on any device (testing).
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local player = Players.LocalPlayer
local gui = player:WaitForChild("PlayerGui")
local camera = workspace.CurrentCamera

local function wanted() return UserInputService.TouchEnabled or ReplicatedStorage:GetAttribute("FreecamShow") == true end
local BASE_SPEED = 24 -- studs a second at 1x
local SPEEDS = { 1, 3, 0.3 }
local LOOK = 0.28 -- degrees a pixel
local MAX_PITCH = 88

local screen = Instance.new("ScreenGui")
screen.Name = "MobileFreecam"
screen.ResetOnSpawn = false
screen.IgnoreGuiInset = true
screen.DisplayOrder = 200
screen.Parent = gui

local function make(class, props, parent)
	local o = Instance.new(class)
	for k, v in pairs(props) do o[k] = v end
	o.Parent = parent
	return o
end
local function round(o, r) make("UICorner", { CornerRadius = UDim.new(0, r) }, o) end
local function button(text, size, pos, anchor, parent)
	local b = make("TextButton", { Text = text, Size = size, Position = pos, AnchorPoint = anchor or Vector2.zero, BackgroundColor3 = Color3.fromRGB(20, 20, 24), BackgroundTransparency = 0.25, TextColor3 = Color3.new(1, 1, 1), Font = Enum.Font.GothamBold, TextSize = 14, AutoButtonColor = true, Active = true }, parent)
	round(b, 10)
	return b
end

-- The button that starts it.
local open = button("Freecam", UDim2.fromOffset(92, 32), UDim2.new(0.5, 0, 0, 8), Vector2.new(0.5, 0), screen)
open.Visible = wanted()
-- The controls.
local panel = make("Frame", { Name = "Controls", Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1, Visible = false }, screen)
local lookPad = make("Frame", { Name = "LookPad", Size = UDim2.fromScale(0.6, 1), Position = UDim2.fromScale(0.4, 0), BackgroundTransparency = 1, Active = true }, panel)
local base = make("Frame", { Name = "Stick", Size = UDim2.fromOffset(124, 124), Position = UDim2.new(0, 170, 1, -150), BackgroundColor3 = Color3.new(1, 1, 1), BackgroundTransparency = 0.8, Active = true }, panel)
round(base, 62)
local nub = make("Frame", { Name = "Nub", Size = UDim2.fromOffset(52, 52), AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), BackgroundColor3 = Color3.new(1, 1, 1), BackgroundTransparency = 0.35 }, base)
round(nub, 26)
-- (above the game's own buttons in the bottom right corner and under its player list)
local column = make("Frame", { Name = "Buttons", Size = UDim2.fromOffset(204, 108), AnchorPoint = Vector2.new(1, 0), Position = UDim2.new(1, -8, 0.3, 0), BackgroundTransparency = 1 }, panel)
make("UIGridLayout", { CellSize = UDim2.fromOffset(64, 32), CellPadding = UDim2.fromOffset(6, 6), SortOrder = Enum.SortOrder.LayoutOrder, FillDirection = Enum.FillDirection.Horizontal }, column)
local up = button("▲ up", UDim2.new(), UDim2.new(), nil, column) up.LayoutOrder = 1
local down = button("▼ down", UDim2.new(), UDim2.new(), nil, column) down.LayoutOrder = 2
local zoomIn = button("zoom +", UDim2.new(), UDim2.new(), nil, column) zoomIn.LayoutOrder = 3
local zoomOut = button("zoom -", UDim2.new(), UDim2.new(), nil, column) zoomOut.LayoutOrder = 4
local speedButton = button("speed 1x", UDim2.new(), UDim2.new(), nil, column) speedButton.LayoutOrder = 5
local hideButton = button("hide UI", UDim2.new(), UDim2.new(), nil, column) hideButton.LayoutOrder = 6
local exitButton = button("exit", UDim2.new(), UDim2.new(), nil, column) exitButton.LayoutOrder = 7
exitButton.BackgroundColor3 = Color3.fromRGB(150, 30, 40)
-- (with the other menus hidden, a small button still brings them back)
local showButton = button("show UI", UDim2.fromOffset(86, 30), UDim2.new(1, -96, 0, 8), nil, screen)
showButton.Visible = false

local active = false
local state = { pos = Vector3.zero, yaw = 0, pitch = 0 }
local stick = Vector2.zero
local stickInput, lookInput, lastLook
local upHeld, downHeld = false, false
local speedIndex, fov0 = 1, 70
local hiddenGuis = {} -- gui -> its Enabled before "hide UI"
local touchGuiWas

local function isPress(input) return input.UserInputType == Enum.UserInputType.Touch or input.UserInputType == Enum.UserInputType.MouseButton1 end

local function setStick(position)
	local center = base.AbsolutePosition + base.AbsoluteSize / 2
	local delta = Vector2.new(position.X, position.Y) - center
	local radius = base.AbsoluteSize.X / 2
	if delta.Magnitude > radius then delta = delta.Unit * radius end
	stick = Vector2.new(delta.X / radius, delta.Y / radius)
	nub.Position = UDim2.new(0.5, delta.X, 0.5, delta.Y)
end
local function releaseStick() stick = Vector2.zero stickInput = nil nub.Position = UDim2.fromScale(0.5, 0.5) end

base.InputBegan:Connect(function(input) if isPress(input) and not stickInput then stickInput = input setStick(input.Position) end end)
lookPad.InputBegan:Connect(function(input) if isPress(input) and not lookInput then lookInput = input lastLook = input.Position end end)
UserInputService.InputChanged:Connect(function(input)
	if input == stickInput then setStick(input.Position)
	elseif input == lookInput and lastLook then
		local d = input.Position - lastLook
		lastLook = input.Position
		state.yaw -= math.rad(d.X * LOOK)
		state.pitch = math.clamp(state.pitch - math.rad(d.Y * LOOK), -math.rad(MAX_PITCH), math.rad(MAX_PITCH))
	end
end)
UserInputService.InputEnded:Connect(function(input)
	if input == stickInput then releaseStick() end
	if input == lookInput then lookInput, lastLook = nil, nil end
end)

local function hold(b, setter)
	b.InputBegan:Connect(function(input) if isPress(input) then setter(true) end end)
	b.InputEnded:Connect(function(input) if isPress(input) then setter(false) end end)
end
hold(up, function(v) upHeld = v end)
hold(down, function(v) downHeld = v end)

local function setHidden(hide)
	if hide then
		for _, g in ipairs(gui:GetChildren()) do
			if g:IsA("ScreenGui") and g ~= screen and g.Enabled and hiddenGuis[g] == nil then hiddenGuis[g] = true g.Enabled = false end
		end
	else
		for g in pairs(hiddenGuis) do if g.Parent then g.Enabled = true end end
		hiddenGuis = {}
	end
	showButton.Visible = hide and active
	panel.Visible = active and not hide
end

local function enter()
	if active then return end
	active = true
	local cf = camera.CFrame
	local _, yaw = cf:ToOrientation()
	state.pos = cf.Position
	local look = cf.LookVector
	state.yaw = math.atan2(-look.X, -look.Z)
	state.pitch = math.asin(math.clamp(look.Y, -1, 1))
	fov0 = camera.FieldOfView
	camera.CameraType = Enum.CameraType.Scriptable
	local touchGui = gui:FindFirstChild("TouchGui")
	touchGuiWas = touchGui and touchGui:IsA("ScreenGui") and touchGui.Enabled
	if touchGuiWas then touchGui.Enabled = false end
	open.Visible = false
	panel.Visible = true
	ReplicatedStorage:SetAttribute("ReggieFreecamOn", true) -- (tools/client-scripts/freecam-bubbles hides the chat bubbles)
	print("[freecam] on")
end

local function exit()
	if not active then return end
	setHidden(false)
	active = false
	releaseStick()
	upHeld, downHeld = false, false
	local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
	camera.CameraType = Enum.CameraType.Custom
	if humanoid then camera.CameraSubject = humanoid end
	camera.FieldOfView = fov0
	local touchGui = gui:FindFirstChild("TouchGui")
	if touchGuiWas and touchGui then touchGui.Enabled = true end
	panel.Visible = false
	showButton.Visible = false
	open.Visible = wanted()
	ReplicatedStorage:SetAttribute("ReggieFreecamOn", false)
	print("[freecam] off")
end

open.MouseButton1Click:Connect(enter)
exitButton.MouseButton1Click:Connect(exit)
showButton.MouseButton1Click:Connect(function() setHidden(false) end)
hideButton.MouseButton1Click:Connect(function() setHidden(true) end)
zoomIn.MouseButton1Click:Connect(function() camera.FieldOfView = math.clamp(camera.FieldOfView - 8, 15, 110) end)
zoomOut.MouseButton1Click:Connect(function() camera.FieldOfView = math.clamp(camera.FieldOfView + 8, 15, 110) end)
speedButton.MouseButton1Click:Connect(function()
	speedIndex = speedIndex % #SPEEDS + 1
	speedButton.Text = "speed " .. tostring(SPEEDS[speedIndex]) .. "x"
end)

RunService.RenderStepped:Connect(function(dt)
	open.Visible = wanted() and not active
	-- (test hooks) FreecamTest "on" / "off"; FreecamTestMove = Vector3(right, up, forward) a second; FreecamTestTurn = Vector2(yaw, pitch) degrees a second
	local test = ReplicatedStorage:GetAttribute("FreecamTest")
	if test == "on" and not active then enter() elseif test == "off" and active then exit() end
	if not active then return end
	local move = ReplicatedStorage:GetAttribute("FreecamTestMove")
	local turn = ReplicatedStorage:GetAttribute("FreecamTestTurn")
	if typeof(turn) == "Vector2" then state.yaw -= math.rad(turn.X) * dt state.pitch = math.clamp(state.pitch + math.rad(turn.Y) * dt, -math.rad(MAX_PITCH), math.rad(MAX_PITCH)) end
	local rotation = CFrame.Angles(0, state.yaw, 0) * CFrame.Angles(state.pitch, 0, 0)
	local speed = BASE_SPEED * SPEEDS[speedIndex]
	local right, forward, rise = stick.X, -stick.Y, (upHeld and 1 or 0) - (downHeld and 1 or 0)
	if typeof(move) == "Vector3" then right, rise, forward = right + move.X, rise + move.Y, forward + move.Z end
	state.pos += (rotation.RightVector * right + rotation.LookVector * forward + Vector3.yAxis * rise) * speed * dt
	camera.CFrame = CFrame.new(state.pos) * rotation
	ReplicatedStorage:SetAttribute("FreecamPos", state.pos)
end)
-- Once more after everything else that moves the camera this frame (the game's intro and the stock camera write it too).
RunService:BindToRenderStep("MobileFreecam", Enum.RenderPriority.Last.Value, function()
	if active then camera.CFrame = CFrame.new(state.pos) * CFrame.Angles(0, state.yaw, 0) * CFrame.Angles(state.pitch, 0, 0) end
end)
