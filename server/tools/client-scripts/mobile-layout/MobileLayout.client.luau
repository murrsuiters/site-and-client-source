-- Phone layout for GOATED(ECH): on a touch screen the game's own buttons (Themes, Teleports, Settings, Collide, and the Rooms and Tags
-- buttons this client adds) sit on Roblox's jump button and are 16 pixels tall. This moves them into a 2x3 block of 30 pixel buttons
-- left of the jump button (the panels they open stay where they are, above the block).
-- Only when the screen is a touch screen no taller than 600 pixels; a computer is not changed.
local Players = game:GetService("Players")
local UIS = game:GetService("UserInputService")
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
local camera = workspace.CurrentCamera
if not UIS.TouchEnabled or camera.ViewportSize.Y > 600 then return end

-- AbsolutePosition here is measured from under the top bar (36 pixels), so a screen y of 312 is 276.
local INSET = 36
local W, H, STEP = 92, 30, 32
-- {gui, button, column, row}: column 0 is the left one of the block. Rows count from the top.
local BUTTONS = {
	{ "ReggieTagsButton", "Toggle", 0, 0 }, { "RoomsUI", "RoomsButton", 1, 0 },
	{ "ThemesGui", "ThemesButton", 0, 1 }, { "Settings", "Teleport", 1, 1 },
	{ "Settings", "Collide", 0, 2 }, { "Settings", "TextButton", 1, 2 },
}

local function target(column, row)
	local view = camera.ViewportSize
	local x = view.X - 112 - (2 - column) * (W + 6) -- right edge 112 pixels from the screen's, clear of the jump button
	local y = view.Y - 3 * STEP - 6 + row * STEP
	return x, y - INSET
end

local function place(button, column, row)
	local x, y = target(column, row)
	button.AnchorPoint = Vector2.zero
	button.Size = UDim2.fromOffset(W, H)
	-- Move by what is missing (the button's gui may start somewhere else than under the top bar).
	local now = button.AbsolutePosition
	local offset = button.Position
	button.Position = UDim2.new(offset.X.Scale, offset.X.Offset + (x - now.X), offset.Y.Scale, offset.Y.Offset + (y - now.Y))
	button.TextScaled = true
	button.ZIndex = math.max(button.ZIndex, 5)
end

task.spawn(function()
	while true do
		for _, entry in ipairs(BUTTONS) do
			local sg = gui:FindFirstChild(entry[1])
			local button = sg and sg:FindFirstChild(entry[2])
			if button and button:IsA("GuiObject") then
				local x, y = target(entry[3], entry[4])
				local now, size = button.AbsolutePosition, button.AbsoluteSize
				if math.abs(now.X - x) > 1 or math.abs(now.Y - y) > 1 or math.abs(size.X - W) > 1 or math.abs(size.Y - H) > 1 then place(button, entry[3], entry[4]) end
			end
		end
		task.wait(1)
	end
end)
-- (The chat window is the engine's own: ChatWindowConfiguration.Size does nothing here and setting .Position dropped the connection, so it is left alone; its arrow at the left folds it away.)
