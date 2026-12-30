-- TextBox probe: what the client's text entry does. Makes a TextBox in the
-- middle of the screen (640x425 at 1280x720: 400x50 from 440,400) and prints
-- "[textbox] ..." lines: focus, live Text changes while typing, focus lost
-- (and whether by Enter), and chat messages sent and received.
local Players = game:GetService("Players")
local UserInputService = game:GetService("UserInputService")
local TextChatService = game:GetService("TextChatService")

local gui = Instance.new("ScreenGui")
gui.Name = "TextBoxProbe"
gui.IgnoreGuiInset = true
gui.ResetOnSpawn = false
local box = Instance.new("TextBox")
box.Name = "ProbeBox"
box.Position = UDim2.fromOffset(440, 400)
box.Size = UDim2.fromOffset(400, 50)
box.BackgroundColor3 = Color3.fromRGB(30, 30, 36)
box.TextColor3 = Color3.fromRGB(255, 255, 255)
box.PlaceholderText = "type here"
box.TextSize = 24
box.Text = ""
box.ClearTextOnFocus = false
box.Parent = gui
local shown = Instance.new("TextLabel")
shown.Name = "Committed"
shown.Position = UDim2.fromOffset(440, 460)
shown.Size = UDim2.fromOffset(400, 30)
shown.BackgroundTransparency = 1
shown.TextColor3 = Color3.fromRGB(255, 220, 0)
shown.TextSize = 20
shown.Text = "committed: (none)"
shown.Parent = gui
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")

box:GetPropertyChangedSignal("Text"):Connect(function() print("[textbox] text=" .. box.Text) end)
box.Focused:Connect(function() print("[textbox] probe box focused") end)
box.FocusLost:Connect(function(enter)
	print("[textbox] probe box focus lost enter=" .. tostring(enter) .. " text=" .. box.Text)
	shown.Text = "committed: " .. box.Text
end)
UserInputService.TextBoxFocused:Connect(function(b) print("[textbox] focused " .. b:GetFullName()) end)
TextChatService.SendingMessage:Connect(function(message) print("[textbox] chat sending " .. message.Text) end)
TextChatService.MessageReceived:Connect(function(message) print("[textbox] chat received " .. message.Text) end)
print("[textbox] probe ready")

-- The chat UI's configuration objects as this client sees them.
task.delay(8, function()
	for _, name in ipairs({ "ChatWindowConfiguration", "ChatInputBarConfiguration", "ChannelTabsConfiguration" }) do
		local config = TextChatService:FindFirstChildOfClass(name)
		if not config then
			print("[textbox] " .. name .. " missing")
			continue
		end
		local bits = {}
		for _, prop in ipairs({ "Enabled", "BackgroundColor3", "BackgroundTransparency", "TextColor3", "TextSize", "PlaceholderColor3",
			"TextStrokeTransparency", "FontFace", "KeyboardKeyCode", "HeightScale", "WidthScale", "HorizontalAlignment", "VerticalAlignment" }) do
			local ok, value = pcall(function() return config[prop] end)
			if ok then table.insert(bits, prop .. "=" .. tostring(value)) end
		end
		print("[textbox] " .. name .. " " .. table.concat(bits, " "))
	end
end)

-- A CanvasGroup (red, "canvas group") beside a plain Frame (green, "frame"),
-- below the TextBox: Roblox's chat input bar draws its send button in one.
local group = Instance.new("CanvasGroup")
group.Name = "ProbeCanvasGroup"
group.Position = UDim2.fromOffset(440, 500)
group.Size = UDim2.fromOffset(195, 50)
group.BackgroundColor3 = Color3.fromRGB(200, 40, 40)
group.GroupTransparency = 0
group.Parent = gui
local inGroup = Instance.new("TextLabel")
inGroup.Size = UDim2.fromScale(1, 1)
inGroup.BackgroundTransparency = 1
inGroup.TextColor3 = Color3.new(1, 1, 1)
inGroup.TextSize = 20
inGroup.Text = "canvas group"
inGroup.Parent = group
local plain = Instance.new("Frame")
plain.Name = "ProbeFrame"
plain.Position = UDim2.fromOffset(645, 500)
plain.Size = UDim2.fromOffset(195, 50)
plain.BackgroundColor3 = Color3.fromRGB(40, 160, 60)
plain.Parent = gui
local inFrame = inGroup:Clone()
inFrame.Text = "frame"
inFrame.Parent = plain

-- Whether a game TextBox is set as the chat bar's (Roblox's chat input bar
-- hides itself then), and every TextBox in PlayerGui.
task.delay(10, function()
	local config = TextChatService:FindFirstChildOfClass("ChatInputBarConfiguration")
	print("[textbox] ChatInputBarConfiguration.TextBox = " .. (config and config.TextBox and config.TextBox:GetFullName() or "nil"))
	for _, d in ipairs(Players.LocalPlayer.PlayerGui:GetDescendants()) do
		if d:IsA("TextBox") then print("[textbox] PlayerGui TextBox " .. d:GetFullName() .. " visible=" .. tostring(d.Visible)) end
	end
end)

-- The chat bar's target channel (Roblox's servers set RBXGeneral): printed,
-- and set here when empty, to see whether the bar then shows.
task.delay(12, function()
	local config = TextChatService:FindFirstChildOfClass("ChatInputBarConfiguration")
	print("[textbox] TargetTextChannel before = " .. tostring(config and config.TargetTextChannel))
	local general = TextChatService:FindFirstChild("TextChannels") and TextChatService.TextChannels:FindFirstChild("RBXGeneral")
	if config and not config.TargetTextChannel and general then
		config.TargetTextChannel = general
		print("[textbox] TargetTextChannel set to " .. general:GetFullName())
	end
end)
