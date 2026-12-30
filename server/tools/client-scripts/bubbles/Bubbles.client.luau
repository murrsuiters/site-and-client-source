-- Chat bubbles in Roblox's style, drawn by this script. This client draws no
-- text inside BillboardGuis, so Roblox's own bubbles came out empty; these are
-- drawn in a screen GUI and moved over each speaker's head every frame.
-- Up to 3 bubbles per player, newest at the bottom with a tail; each fades out
-- after 15 s, smaller with distance, hidden beyond 100 studs (Roblox's
-- BubbleChatConfiguration defaults). gameserver/place-source.mjs turns
-- Roblox's bubbles off while this runs.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local TextChatService = game:GetService("TextChatService")
local TextService = game:GetService("TextService")
local TweenService = game:GetService("TweenService")

local playerGui = Players.LocalPlayer:WaitForChild("PlayerGui")
if playerGui:FindFirstChild("ReggieBubbles") then return end

local DURATION = 15
local MAX_BUBBLES = 3
local MAX_DISTANCE = 100
local FULL_SIZE_DISTANCE = 20
local MAX_WIDTH = 260
local TEXT_SIZE = 16
local PAD_X, PAD_Y = 12, 8
local SPACING = 6
local BACKGROUND = Color3.fromRGB(250, 250, 250)
local TEXT = Color3.fromRGB(57, 59, 61)
local FONT = Font.new("rbxasset://fonts/families/BuilderSans.json", Enum.FontWeight.Medium)

local screen = Instance.new("ScreenGui")
screen.Name = "ReggieBubbles"
screen.IgnoreGuiInset = true
screen.ResetOnSpawn = false
screen.DisplayOrder = 5
screen.Parent = playerGui

local stacks = {} -- player -> { holder: Frame, scale: UIScale, bubbles: { {frame, untilTime} } }

local function textSize(text)
	local params = Instance.new("GetTextBoundsParams")
	params.Text = text
	params.Font = FONT
	params.Size = TEXT_SIZE
	params.Width = MAX_WIDTH - PAD_X * 2
	local ok, bounds = pcall(TextService.GetTextBoundsAsync, TextService, params)
	if ok then return bounds end
	return Vector2.new(math.min(#text * 8, MAX_WIDTH - PAD_X * 2), TEXT_SIZE + 4)
end

local function stackFor(player)
	local stack = stacks[player]
	if stack then return stack end
	local holder = Instance.new("Frame")
	holder.Name = player.Name
	holder.AnchorPoint = Vector2.new(0.5, 1)
	holder.Size = UDim2.fromOffset(MAX_WIDTH, 300)
	holder.BackgroundTransparency = 1
	holder.Visible = false
	holder.Parent = screen
	local layout = Instance.new("UIListLayout")
	layout.SortOrder = Enum.SortOrder.LayoutOrder
	layout.VerticalAlignment = Enum.VerticalAlignment.Bottom
	layout.HorizontalAlignment = Enum.HorizontalAlignment.Center
	layout.Padding = UDim.new(0, SPACING)
	layout.Parent = holder
	local scale = Instance.new("UIScale")
	scale.Parent = holder
	stack = { holder = holder, scale = scale, bubbles = {}, order = 0 }
	stacks[player] = stack
	return stack
end

local function setTail(entry, on)
	entry.tail.Visible = on
end

local function remove(stack, entry)
	for i, other in ipairs(stack.bubbles) do
		if other == entry then table.remove(stack.bubbles, i) break end
	end
	entry.frame:Destroy()
	local newest = stack.bubbles[#stack.bubbles]
	if newest then setTail(newest, true) end
end

local function fadeOut(stack, entry)
	if entry.fading then return end
	entry.fading = true
	local info = TweenInfo.new(0.25)
	TweenService:Create(entry.box, info, { BackgroundTransparency = 1 }):Play()
	TweenService:Create(entry.label, info, { TextTransparency = 1 }):Play()
	TweenService:Create(entry.tail, info, { BackgroundTransparency = 1 }):Play()
	task.delay(0.26, function() remove(stack, entry) end)
end

local function addBubble(player, text)
	local stack = stackFor(player)
	local bounds = textSize(text)
	local width, height = math.ceil(bounds.X) + PAD_X * 2, math.ceil(bounds.Y) + PAD_Y * 2

	stack.order += 1
	local frame = Instance.new("Frame")
	frame.Name = "Bubble"
	frame.LayoutOrder = stack.order
	frame.Size = UDim2.fromOffset(width, height + 8)
	frame.BackgroundTransparency = 1
	frame.Parent = stack.holder

	local box = Instance.new("Frame")
	box.Name = "Box"
	box.Size = UDim2.fromOffset(width, height)
	box.BackgroundColor3 = BACKGROUND
	box.BackgroundTransparency = 0.05
	box.Parent = frame
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, 12)
	corner.Parent = box

	local label = Instance.new("TextLabel")
	label.Size = UDim2.new(1, -PAD_X * 2, 1, -PAD_Y * 2)
	label.Position = UDim2.fromOffset(PAD_X, PAD_Y)
	label.BackgroundTransparency = 1
	label.FontFace = FONT
	label.TextSize = TEXT_SIZE
	label.TextColor3 = TEXT
	label.TextWrapped = true
	label.Text = text
	label.Parent = box

	-- The tail: a small rotated square under the newest bubble.
	local tail = Instance.new("Frame")
	tail.Name = "Tail"
	tail.AnchorPoint = Vector2.new(0.5, 0.5)
	tail.Size = UDim2.fromOffset(10, 10)
	tail.Position = UDim2.new(0.5, 0, 0, height)
	tail.Rotation = 45
	tail.BorderSizePixel = 0
	tail.BackgroundColor3 = BACKGROUND
	tail.BackgroundTransparency = 0.05
	tail.ZIndex = 0
	tail.Parent = frame

	local entry = { frame = frame, box = box, label = label, tail = tail, untilTime = os.clock() + DURATION }
	local previous = stack.bubbles[#stack.bubbles]
	if previous then setTail(previous, false) end
	table.insert(stack.bubbles, entry)
	while #stack.bubbles > MAX_BUBBLES do remove(stack, stack.bubbles[1]) end

	-- Pop in.
	local scale = Instance.new("UIScale")
	scale.Scale = 0.6
	scale.Parent = frame
	TweenService:Create(scale, TweenInfo.new(0.18, Enum.EasingStyle.Back, Enum.EasingDirection.Out), { Scale = 1 }):Play()
end

RunService.RenderStepped:Connect(function()
	local camera = workspace.CurrentCamera
	if not camera then return end
	local now = os.clock()
	for player, stack in pairs(stacks) do
		for _, entry in ipairs(stack.bubbles) do
			if now >= entry.untilTime then fadeOut(stack, entry) end
		end
		local head = player.Parent and player.Character and player.Character:FindFirstChild("Head")
		local visible = false
		if head and #stack.bubbles > 0 then
			local point, onScreen = camera:WorldToViewportPoint(head.Position + Vector3.new(0, head.Size.Y / 2 + 1.2, 0))
			local distance = (camera.CFrame.Position - head.Position).Magnitude
			if onScreen and point.Z > 0 and distance < MAX_DISTANCE then
				visible = true
				stack.holder.Position = UDim2.fromOffset(point.X, point.Y)
				stack.scale.Scale = math.clamp(FULL_SIZE_DISTANCE / math.max(distance, 1), 0.45, 1)
			end
		end
		stack.holder.Visible = visible
		if not player.Parent then
			stack.holder:Destroy()
			stacks[player] = nil
		end
	end
end)

TextChatService.MessageReceived:Connect(function(message)
	local player = message.TextSource and Players:GetPlayerByUserId(message.TextSource.UserId)
	local text = message.Text
	if player and type(text) == "string" and text ~= "" then addBubble(player, text) end
end)
