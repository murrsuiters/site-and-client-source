-- Chat window for this private server (3.6). The web client does not load
-- Roblox's own chat UI offline (CoreGui, 3.5), but TextChatService works:
-- this shows the last messages at the bottom left, a box to type in ("/" to
-- focus, Enter to send through RBXGeneral) and a bubble over the speaker.
local Players = game:GetService("Players")
local TextChatService = game:GetService("TextChatService")
local UserInputService = game:GetService("UserInputService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
if gui:FindFirstChild("PrivateServerChat") then return end -- already running (respawn)

local screen = Instance.new("ScreenGui")
screen.Name = "PrivateServerChat"
screen.ResetOnSpawn = false
screen.Parent = gui

local frame = Instance.new("Frame")
frame.Size = UDim2.new(0, 380, 0, 190)
frame.Position = UDim2.new(0, 12, 0, 56)
frame.BackgroundColor3 = Color3.new(0, 0, 0)
frame.BackgroundTransparency = 0.55
frame.BorderSizePixel = 0
frame.Parent = screen
local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 8)
corner.Parent = frame

local list = Instance.new("TextLabel")
list.Size = UDim2.new(1, -16, 1, -44)
list.Position = UDim2.new(0, 8, 0, 6)
list.BackgroundTransparency = 1
list.TextColor3 = Color3.new(1, 1, 1)
list.Font = Enum.Font.GothamMedium
list.TextSize = 15
list.TextXAlignment = Enum.TextXAlignment.Left
list.TextYAlignment = Enum.TextYAlignment.Bottom
list.TextWrapped = true
list.RichText = true
list.Text = ""
list.Parent = frame

local box = Instance.new("TextBox")
box.Size = UDim2.new(1, -16, 0, 28)
box.Position = UDim2.new(0, 8, 1, -34)
box.BackgroundColor3 = Color3.new(1, 1, 1)
box.BackgroundTransparency = 0.85
box.TextColor3 = Color3.new(1, 1, 1)
box.PlaceholderText = 'Press "/" to chat'
box.PlaceholderColor3 = Color3.fromRGB(200, 200, 200)
box.Font = Enum.Font.Gotham
box.TextSize = 15
box.TextXAlignment = Enum.TextXAlignment.Left
box.ClearTextOnFocus = false
box.Text = ""
box.Parent = frame

local lines = {}
local function escape(text)
	return (text:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"))
end

-- Bubbles over the speaker's head. Drawn in the screen GUI and moved every
-- frame: this client does not draw text inside BillboardGuis.
local RunService = game:GetService("RunService")
local bubbles = {} -- player -> { label, untilTime }
local function bubble(player, text)
	local entry = bubbles[player]
	if not entry then
		local label = Instance.new("TextLabel")
		label.AnchorPoint = Vector2.new(0.5, 1)
		label.Size = UDim2.new(0, 220, 0, 44)
		label.BackgroundColor3 = Color3.new(1, 1, 1)
		label.TextColor3 = Color3.fromRGB(30, 30, 30)
		label.Font = Enum.Font.GothamMedium
		label.TextSize = 15
		label.TextWrapped = true
		local round = Instance.new("UICorner")
		round.CornerRadius = UDim.new(0, 12)
		round.Parent = label
		label.Parent = screen
		entry = { label = label }
		bubbles[player] = entry
	end
	entry.label.Text = text
	entry.untilTime = os.clock() + 8
end
RunService.RenderStepped:Connect(function()
	local camera = workspace.CurrentCamera
	for player, entry in pairs(bubbles) do
		local head = player.Parent and player.Character and player.Character:FindFirstChild("Head")
		local visible = false
		if head and os.clock() < entry.untilTime then
			local point, onScreen = camera:WorldToViewportPoint(head.Position + Vector3.new(0, 1.6, 0))
			local distance = (camera.CFrame.Position - head.Position).Magnitude
			if onScreen and distance < 80 then
				visible = true
				entry.label.Position = UDim2.new(0, point.X, 0, point.Y - 36)
			end
		end
		entry.label.Visible = visible
		if not player.Parent then entry.label:Destroy(); bubbles[player] = nil end
	end
end)

TextChatService.MessageReceived:Connect(function(message)
	local player = message.TextSource and Players:GetPlayerByUserId(message.TextSource.UserId)
	local name = player and player.DisplayName or "System"
	local text = tostring(message.Text)
	table.insert(lines, string.format('<b><font color="#9ad0ff">%s:</font></b> %s', escape(name), escape(text)))
	while #lines > 8 do table.remove(lines, 1) end
	list.Text = table.concat(lines, "\n")
	if player then bubble(player, text) end
end)

local function general()
	local channels = TextChatService:FindFirstChild("TextChannels")
	return channels and channels:FindFirstChild("RBXGeneral")
end

box.FocusLost:Connect(function(enter)
	local text = box.Text
	box.Text = ""
	if enter and text:match("%S") then
		local channel = general()
		if channel then pcall(function() channel:SendAsync(text) end) end
	end
end)

UserInputService.InputBegan:Connect(function(input, processed)
	if processed then return end
	if input.KeyCode == Enum.KeyCode.Slash then
		task.defer(function() box:CaptureFocus(); box.Text = "" end)
	end
end)
