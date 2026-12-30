-- GOATED(ECH): a size box in the BOT Morph panel, like the Morph panel's (>>>Size Changer<<<): type a number from 0.8 to 1.5 and press Enter,
-- and your bot is that many times as big (tools/server-scripts/bot-size). The panel is made taller for it, as tools/client-scripts/morph-edit
-- does for the Morph panel: what is in it keeps its place and size.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local me = Players.LocalPlayer
local menu = me:WaitForChild("PlayerGui"):WaitForChild("Menu", 240)
local panel = menu and menu:WaitForChild("BOTMorph", 60)
local morph = menu and menu:WaitForChild("Morph", 60)
local remote = ReplicatedStorage:WaitForChild("ReggieBotSize", 240)
if not (panel and remote) or panel:FindFirstChild("BotSize") then return end

local MIN, MAX = 0.8, 1.5
local ROW = 0.125

local template = morph and morph:FindFirstChild("1Size")
local box
if template and template:IsA("TextBox") then
	box = template:Clone()
	for _, d in ipairs(box:GetDescendants()) do if d:IsA("LuaSourceContainer") then d:Destroy() end end
else
	box = Instance.new("TextBox")
	box.BackgroundColor3 = Color3.new(0, 0, 0)
	box.BackgroundTransparency = 0.75
	box.TextColor3 = Color3.new(1, 1, 1)
	box.Font = Enum.Font.GothamBold
	box.TextScaled = true
	local corner = Instance.new("UICorner")
	corner.Parent = box
end
for _, c in ipairs(box:GetChildren()) do if c:IsA("LuaSourceContainer") then c:Destroy() end end
box.Name = "BotSize"
box.Text = ""
box.PlaceholderText = ">>>Bot Size<<< (Min 0.8 - Max 1.5)"
box.ClearTextOnFocus = true

-- room under what is there
local lastBottom = 0
for _, c in ipairs(panel:GetChildren()) do
	if c:IsA("GuiObject") and c.Name ~= "Icon" and c.Name ~= "TitleLabel" then lastBottom = math.max(lastBottom, c.Position.Y.Scale + c.Size.Y.Scale) end
end
local grow = lastBottom + 0.02 + ROW + 0.02
if grow > 1 then
	panel.Size = UDim2.new(panel.Size.X.Scale, panel.Size.X.Offset, panel.Size.Y.Scale * grow, panel.Size.Y.Offset)
	for _, c in ipairs(panel:GetChildren()) do
		if c:IsA("GuiObject") then
			c.Position = UDim2.new(c.Position.X.Scale, c.Position.X.Offset, c.Position.Y.Scale / grow, c.Position.Y.Offset)
			c.Size = UDim2.new(c.Size.X.Scale, c.Size.X.Offset, c.Size.Y.Scale / grow, c.Size.Y.Offset)
		end
	end
else
	grow = 1
end
box.AnchorPoint = Vector2.zero
box.Position = UDim2.new(0.042, 0, (lastBottom + 0.02) / grow, 0)
box.Size = UDim2.new(0.916, 0, ROW / grow, 0)
box.Parent = panel

local function send(size: number)
	remote:FireServer(math.clamp(math.abs(size), MIN, MAX))
end
box.FocusLost:Connect(function(enterPressed)
	if not enterPressed then return end
	local n = tonumber(box.Text)
	if n then send(n) end
	box.Text = ""
end)
-- (tests can send a size through the attribute)
me:GetAttributeChangedSignal("ReggieBotSizeTest"):Connect(function()
	local n = me:GetAttribute("ReggieBotSizeTest")
	if type(n) == "number" then send(n) end
end)
