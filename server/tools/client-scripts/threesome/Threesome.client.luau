-- GOATED(ECH): the Threesome setting, a button at the top right of the Animations panel (beside its ANIMATIONS title): 3some: OFF -> MMF (2 male + 1 female) -> MFF (1 male + 2 female).
-- With it on, a third player synced with you plays too (tools/server-scripts/anim-groups: an extra male or female seat where the first one is,
-- and animations for three that are in the Plus and Emote lists use all three roles). One player (the one who synced with both of the others)
-- plays the animations for all three.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local me = Players.LocalPlayer
local menu = me:WaitForChild("PlayerGui"):WaitForChild("Menu", 240)
local panel = menu and menu:WaitForChild("Animation", 60)
local remote = ReplicatedStorage:WaitForChild("ReggieThreesome", 240)
if not (panel and remote) then return end
if panel:FindFirstChild("ThreesomeButton") then return end

-- The panel's own buttons (Anchor, Move seats) to copy the look from.
local template = panel:FindFirstChild("AnchorButton") or panel:FindFirstChildWhichIsA("TextButton")
local button
if template then
	button = template:Clone()
	for _, d in ipairs(button:GetDescendants()) do if d:IsA("LuaSourceContainer") then d:Destroy() end end
else
	button = Instance.new("TextButton")
	button.BackgroundColor3 = Color3.new(0, 0, 0)
	button.BackgroundTransparency = 0.6
	button.TextColor3 = Color3.new(1, 1, 1)
	button.Font = Enum.Font.GothamBold
	button.TextSize = 11
end
button.Name = "ThreesomeButton"
button.AnchorPoint = Vector2.zero
button.Position = UDim2.new(0.715, 0, 0.008, 0)
button.Size = UDim2.new(0.275, 0, 0.08, 0)
button.TextScaled = false
button.TextSize = 10
button.TextTruncate = Enum.TextTruncate.None
button.ZIndex = math.max(button.ZIndex, 5)
button.Parent = panel

local LABEL = { mmf = "3some: MMF", mff = "3some: MFF" }
local COLOR = { mmf = Color3.fromRGB(110, 170, 255), mff = Color3.fromRGB(255, 130, 200) }
local function paint()
	local mode = me:GetAttribute("ReggieThreesome")
	button.Text = LABEL[mode] or "3some: OFF"
	button.TextColor3 = COLOR[mode] or Color3.fromRGB(230, 230, 230)
end
paint()
me:GetAttributeChangedSignal("ReggieThreesome"):Connect(paint)
button.MouseButton1Click:Connect(function()
	local mode = me:GetAttribute("ReggieThreesome")
	remote:FireServer(mode == nil and "mmf" or mode == "mmf" and "mff" or "off")
end)
