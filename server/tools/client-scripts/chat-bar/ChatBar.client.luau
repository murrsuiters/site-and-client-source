-- Reggie's Client chat bar: Roblox's chat input bar look, for games that use
-- Roblox's own chat (TextChatService, CoreGui chat on). In the web client
-- Roblox's own bar never draws here, so this draws one
-- under Roblox's chat window. "/" focuses it (taking over from Roblox's hidden
-- bar), Enter or the send button sends to the chat's target channel
-- (RBXGeneral), so messages show in Roblox's chat window and as bubbles. It is
-- not handed to Roblox's chat as ChatInputBarConfiguration.TextBox: with one
-- set, the character stopped walking (the regression's walk check). Games with
-- their own chat (CoreGui chat turned off, e.g. GOATED(ECH)) don't get it.
local Players = game:GetService("Players")
local StarterGui = game:GetService("StarterGui")
local TextChatService = game:GetService("TextChatService")
local TweenService = game:GetService("TweenService")
local UserInputService = game:GetService("UserInputService")

-- The service's properties arrive with the place, after this script starts.
local config = TextChatService:WaitForChild("ChatInputBarConfiguration", 30)
if not config then
	return
end
if TextChatService.ChatVersion ~= Enum.ChatVersion.TextChatService then
	local deadline = os.clock() + 15
	repeat
		task.wait(0.25)
	until TextChatService.ChatVersion == Enum.ChatVersion.TextChatService or os.clock() > deadline
	if TextChatService.ChatVersion ~= Enum.ChatVersion.TextChatService then
		return
	end
end

local gui = Instance.new("ScreenGui")
gui.Name = "ReggieChatBar"
gui.ResetOnSpawn = false
gui.IgnoreGuiInset = true
gui.DisplayOrder = 10

local bar = Instance.new("Frame")
bar.Name = "Bar"
bar.BackgroundColor3 = config.BackgroundColor3
bar.BackgroundTransparency = 0.45
bar.BorderSizePixel = 0
bar.Parent = gui
local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 8)
corner.Parent = bar
local stroke = Instance.new("UIStroke")
stroke.Color = Color3.new(1, 1, 1)
stroke.Transparency = 1
stroke.Thickness = 1
stroke.ApplyStrokeMode = Enum.ApplyStrokeMode.Border
stroke.Parent = bar

local box = Instance.new("TextBox")
box.Name = "ChatInput"
box.BackgroundTransparency = 1
box.Position = UDim2.new(0, 12, 0, 0)
box.Size = UDim2.new(1, -52, 1, 0)
box.ClearTextOnFocus = false
box.Text = ""
box.PlaceholderText = 'To chat click here or press "/" key'
box.PlaceholderColor3 = config.PlaceholderColor3
box.TextColor3 = config.TextColor3
box.TextStrokeColor3 = config.TextStrokeColor3
box.TextStrokeTransparency = 1
box.FontFace = config.FontFace
box.TextSize = config.TextSize
box.TextXAlignment = Enum.TextXAlignment.Left
box.TextTruncate = Enum.TextTruncate.AtEnd
box.Parent = bar

local send = Instance.new("ImageButton")
send.Name = "SendButton"
send.AnchorPoint = Vector2.new(1, 0.5)
send.Position = UDim2.new(1, -8, 0.5, 0)
send.Size = UDim2.fromOffset(26, 26)
send.BackgroundTransparency = 1
send.Image = "rbxasset://textures/ui/LuaChat/icons/ic-send.png"
send.ImageTransparency = 0.5
send.Parent = bar

-- Under Roblox's chat window: the same left edge and width, and the window's
-- height is a quarter of the screen's (measured: its own hidden bar's text
-- sits 238 px down at 720 px, 328 px at 1080 px).
local function layout()
	local size = workspace.CurrentCamera and workspace.CurrentCamera.ViewportSize or Vector2.new(1280, 720)
	bar.Size = UDim2.fromOffset(math.min(475, size.X - 16), 34)
	bar.Position = UDim2.fromOffset(8, math.floor(size.Y * 0.25 + 47))
end
layout()
workspace:GetPropertyChangedSignal("CurrentCamera"):Connect(function()
	layout()
	workspace.CurrentCamera:GetPropertyChangedSignal("ViewportSize"):Connect(layout)
end)
if workspace.CurrentCamera then
	workspace.CurrentCamera:GetPropertyChangedSignal("ViewportSize"):Connect(layout)
end

-- Brighter while typing or hovered.
local hovered = false
local typingElsewhere = function() return false end
local function restyle()
	local focused = box:IsFocused() or typingElsewhere()
	local active = focused or hovered
	local info = TweenInfo.new(0.15)
	TweenService:Create(bar, info, { BackgroundTransparency = active and config.BackgroundTransparency or 0.45 }):Play()
	TweenService:Create(stroke, info, { Transparency = focused and 0.75 or 1 }):Play()
	send.ImageTransparency = box.Text ~= "" and 0 or 0.5
end
bar.MouseEnter:Connect(function() hovered = true restyle() end)
bar.MouseLeave:Connect(function() hovered = false restyle() end)
-- While typing, Roblox's chat window shows (as with Roblox's own bar):
-- marking chat active resets the window's fade, so keep doing that.
local function showWindow()
	pcall(StarterGui.SetCore, StarterGui, "ChatActive", true)
end
box.Focused:Connect(function()
	restyle()
	showWindow()
	task.spawn(function()
		while box:IsFocused() do
			task.wait(2)
			if box:IsFocused() then
				showWindow()
			end
		end
	end)
end)
box:GetPropertyChangedSignal("Text"):Connect(restyle)

-- Sending: to the chat's target channel, as Roblox's bar does.
local function channel()
	local target = config.TargetTextChannel
	if target then
		return target
	end
	local channels = TextChatService:FindFirstChild("TextChannels")
	return channels and channels:FindFirstChild("RBXGeneral")
end
local function sendText(text)
	text = text:gsub("^%s+", ""):gsub("%s+$", "")
	box.Text = ""
	if text == "" then
		return
	end
	local target = channel()
	if target then
		task.spawn(function()
			local ok, err = pcall(target.SendAsync, target, text)
			if not ok then
				warn("[chat-bar] " .. tostring(err))
			end
		end)
	end
end
box.FocusLost:Connect(function(enterPressed)
	restyle()
	if not enterPressed then
		return
	end
	sendText(box.Text)
end)
send.Activated:Connect(function()
	if box.Text ~= "" then
		sendText(box.Text)
	end
end)

-- "/" (the chat's key) focuses the bar, not while a TextBox of the game's
-- own (one in a ScreenGui) is being typed in.
local chatKey = config.KeyboardKeyCode
local function typingInGame()
	local focused = UserInputService:GetFocusedTextBox()
	return focused ~= nil and focused ~= box and focused:FindFirstAncestorWhichIsA("LayerCollector") ~= nil
end
UserInputService.InputBegan:Connect(function(input)
	if input.KeyCode ~= chatKey and input.KeyCode ~= Enum.KeyCode.Slash then
		return
	end
	if not gui.Enabled or box:IsFocused() or typingInGame() then
		return
	end
	-- Roblox's hidden bar answers the key in games where it is there; where
	-- it isn't (nothing took the focus), this bar does.
	task.delay(0.2, function()
		if UserInputService:GetFocusedTextBox() == nil and gui.Enabled then
			box:CaptureFocus()
			if box.Text == "/" then
				box.Text = ""
			end
		end
	end)
end)

-- Shown while the game uses Roblox's chat: CoreGui chat on, the bar enabled,
-- chat not closed from the top bar (ChatActive).
local function chatShown()
	local ok, enabled = pcall(StarterGui.GetCoreGuiEnabled, StarterGui, Enum.CoreGuiType.Chat)
	if ok and not enabled then
		return false
	end
	if not config.Enabled then
		return false
	end
	local okActive, active = pcall(StarterGui.GetCore, StarterGui, "ChatActive")
	return not okActive or active ~= false
end

-- Roblox's hidden bar takes "/" (Roblox's chat keeps the focus there) and
-- sends what is typed in it; its text shows inside this bar. While it has the
-- focus, this bar is its look: no placeholder, the focused style. (Game
-- scripts see it as a TextBox outside any ScreenGui.)
local PLACEHOLDER = box.PlaceholderText
local robloxTyping = false
typingElsewhere = function() return robloxTyping end
local function isRobloxBar(textBox)
	return textBox ~= box and not textBox:FindFirstAncestorWhichIsA("LayerCollector")
end
UserInputService.TextBoxFocused:Connect(function(focused)
	if isRobloxBar(focused) then
		robloxTyping = true
		box.PlaceholderText = ""
		showWindow()
		restyle()
	end
end)
UserInputService.TextBoxFocusReleased:Connect(function(released)
	if isRobloxBar(released) then
		robloxTyping = false
		box.PlaceholderText = PLACEHOLDER
		restyle()
	end
end)
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")
while true do
	local shown = chatShown()
	if gui.Enabled ~= shown then
		gui.Enabled = shown
		if not shown and box:IsFocused() then
			box:ReleaseFocus(false)
		end
	end
	task.wait(0.5)
end
