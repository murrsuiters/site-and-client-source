-- Reggie's Client top bar, game side. The bar itself is drawn by the play
-- page (client/web/index.html, #reggie-topbar) over Roblox's classic top bar,
-- because Roblox's own UI always draws above anything a game script makes.
-- This script does what the page can't:
--   * F13 (the page's chat button) shows/hides the chat window;
--   * tells the page when the chat window or the menu opens and closes, as
--     "[reggie-ui] state chat=0|1 menu=0|1" lines (client/web/local-urls.js).
local StarterGui = game:GetService("StarterGui")
local GuiService = game:GetService("GuiService")
local UserInputService = game:GetService("UserInputService")
local Players = game:GetService("Players")

-- Games that add their own buttons to the top bar with TopbarPlus (GOATED(ECH)'s chat show/hide button) get them laid out from
-- the left edge (x = 12), where Roblox's own buttons would normally sit before them: here those are the page's bar (the round
-- Roblox button and the pill: x = 10 to 138), drawn on top of them, so the game's buttons were hidden under it. Their holder
-- ("TopbarStandard" ScreenGui, Holders.Left) starts after the page's bar instead.
local BAR_RIGHT = 146 -- the page's bar ends at 138 (client/web/topbar.js: 10 + 40 + 8 + 80), plus a gap
task.spawn(function()
	local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
	local standard = gui:WaitForChild("TopbarStandard", 90)
	local holders = standard and standard:WaitForChild("Holders", 10)
	local left = holders and holders:WaitForChild("Left", 10)
	if not left then return end
	local startX = left.Position.X.Offset
	if startX >= BAR_RIGHT then return end
	local baseWidth = left.Size.X.Offset -- (TopbarPlus sets it again whenever the inset changes: so does the position)
	local function fix()
		local position, size = left.Position, left.Size
		if position.X.Offset ~= BAR_RIGHT then
			left.Position = UDim2.new(position.X.Scale, BAR_RIGHT, position.Y.Scale, position.Y.Offset)
		end
		if size.X.Offset ~= baseWidth - (BAR_RIGHT - startX) then
			left.Size = UDim2.new(size.X.Scale, baseWidth - (BAR_RIGHT - startX), size.Y.Scale, size.Y.Offset)
		end
	end
	fix()
	left:GetPropertyChangedSignal("Position"):Connect(fix)
	left:GetPropertyChangedSignal("Size"):Connect(fix)

	-- The chat button's picture is a Roblox asset (14376097365) that is gone, so the button was an empty see-through pill.
	-- It shows Roblox's own chat glyph instead (the outline one, chatOff, is too faint on a dark game): bright while the chat
	-- window is open, dimmed while it is hidden.
	local GLYPH = "rbxasset://textures/ui/TopBar/chatOn.png"
	local function glyph()
		local button = left:FindFirstChild("Chat")
		local image = button and button:FindFirstChild("IconImage", true)
		if not (image and image:IsA("ImageLabel")) then return false end
		local chatGui = Players.LocalPlayer.PlayerGui:FindFirstChild("ChatGui")
		if image.Image ~= GLYPH then image.Image = GLYPH end
		local transparency = (chatGui ~= nil and chatGui.Enabled) and 0 or 0.55
		if image.ImageTransparency ~= transparency then image.ImageTransparency = transparency end
		return true
	end
	while left.Parent do
		glyph()
		task.wait(0.25)
	end
end)

local function chatActive()
	local ok, active = pcall(StarterGui.GetCore, StarterGui, "ChatActive")
	return ok and active == true
end

local reported
local function report()
	local state = string.format("chat=%d menu=%d", chatActive() and 1 or 0, GuiService.MenuIsOpen and 1 or 0)
	if state ~= reported then
		reported = state
		print("[reggie-ui] state " .. state)
	end
end

UserInputService.InputBegan:Connect(function(input)
	if input.KeyCode == Enum.KeyCode.F13 then
		pcall(StarterGui.SetCore, StarterGui, "ChatActive", not chatActive())
		task.wait()
		report()
	end
end)
GuiService.MenuOpened:Connect(report)
GuiService.MenuClosed:Connect(report)

-- ChatActive has no change event: check a few times a second.
while true do
	report()
	task.wait(0.3)
end
