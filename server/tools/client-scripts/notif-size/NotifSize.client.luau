-- GOATED(ECH)'s notifications (the sync requests, and the room invites that copy them: tools/client-scripts/rooms-ui) made
-- bigger: the game draws them about 150 x 50 pixels in the bottom-left corner, hard to read and to tap. Their stack
-- (PlayerGui.SyncRequestUI.Frame) gets a UIScale, pinned at its bottom-left corner so it grows up and to the right and stays
-- on screen. Smaller screens (phones) get a smaller step up. The game makes the GUI again at each respawn: done again then.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local function wanted()
	local camera = workspace.CurrentCamera
	local height = camera and camera.ViewportSize.Y or 720
	if height < 480 then return 1.35 end
	if height < 700 then return 1.6 end
	return 1.85
end

-- The same corner of the frame, with the anchor moved to the bottom-left (UIScale grows a frame about its anchor).
local function pinBottomLeft(frame)
	if frame:GetAttribute("ReggiePinned") then return end
	local a, p, s = frame.AnchorPoint, frame.Position, frame.Size
	local left = UDim.new(p.X.Scale - s.X.Scale * a.X, p.X.Offset - s.X.Offset * a.X)
	local bottom = UDim.new(p.Y.Scale + s.Y.Scale * (1 - a.Y), p.Y.Offset + s.Y.Offset * (1 - a.Y))
	frame.AnchorPoint = Vector2.new(0, 1)
	frame.Position = UDim2.new(left, bottom)
	frame:SetAttribute("ReggiePinned", true)
end

local function setUp(syncUI)
	local stack = syncUI:WaitForChild("Frame", 30)
	if not stack or not stack:IsA("GuiObject") then return end
	pinBottomLeft(stack)
	local scale = stack:FindFirstChild("ReggieNotifScale") or Instance.new("UIScale")
	scale.Name = "ReggieNotifScale"
	scale.Scale = wanted()
	scale.Parent = stack
end

local function watch(child)
	if child.Name == "SyncRequestUI" and child:IsA("ScreenGui") then task.spawn(setUp, child) end
end
gui.ChildAdded:Connect(watch)
for _, child in ipairs(gui:GetChildren()) do watch(child) end

-- A window resized (a phone turned): the step up follows.
local function resized()
	local syncUI = gui:FindFirstChild("SyncRequestUI")
	local scale = syncUI and syncUI:FindFirstChild("Frame") and syncUI.Frame:FindFirstChild("ReggieNotifScale")
	if scale then scale.Scale = wanted() end
end
local function hook()
	local camera = workspace.CurrentCamera
	if camera then camera:GetPropertyChangedSignal("ViewportSize"):Connect(resized) end
end
hook()
workspace:GetPropertyChangedSignal("CurrentCamera"):Connect(hook)
