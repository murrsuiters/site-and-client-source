-- GOATED(ECH): Morph presets. The Presets button in the Morph tab (made by tools/client-scripts/morph-edit) opens this window: type a name and
-- press Save to keep what you have on (every morph, its colours and the order it went on in); press Load on a preset to put it on, Delete
-- (twice) to remove it. The server keeps them per account (tools/server-scripts/morph-persist, "Morph presets").
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local UserInputService = game:GetService("UserInputService")

local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local menu = gui:WaitForChild("Menu", 240)
local morph = menu and menu:WaitForChild("Morph", 60)
local button = morph and morph:WaitForChild("PresetsButton", 120)
local remote = ReplicatedStorage:WaitForChild("ReggieMorphPresets", 240)
if not (button and remote) or gui:FindFirstChild("ReggieMorphPresets") then return end

local touch = UserInputService.TouchEnabled
local names: { string } = {}
local note = ""

local screen = Instance.new("ScreenGui")
screen.Name = "ReggieMorphPresets"
screen.ResetOnSpawn = false
screen.DisplayOrder = 40
screen.Enabled = false
screen.Parent = gui

-- The look of the game's own menus (the Animations panel): a black panel at 35 % see-through with round corners, the title in the menu's
-- font and colour, and black see-through buttons with coloured text. The font and title colour are read from the menu itself.
local animPanel = menu:FindFirstChild("Animation")
local titleTemplate = (morph:FindFirstChild("TitleLabel") or (animPanel and animPanel:FindFirstChild("TitleLabel"))) :: TextLabel?
local menuFont = titleTemplate and titleTemplate.FontFace or Font.fromEnum(Enum.Font.FredokaOne)
local titleColor = titleTemplate and titleTemplate.TextColor3 or Color3.fromRGB(155, 183, 255)

local frame = Instance.new("Frame")
frame.AnchorPoint = Vector2.new(0.5, 0.5)
frame.Position = UDim2.fromScale(0.5, 0.5)
frame.Size = UDim2.fromOffset(touch and 330 or 340, touch and 300 or 360)
frame.BackgroundColor3 = Color3.new(0, 0, 0)
frame.BackgroundTransparency = 0.35
frame.Parent = screen
Instance.new("UICorner", frame)

local function text(parent: Instance, props: { [string]: any }, class: string?): any
	local t = Instance.new(class or "TextLabel")
	t.BackgroundTransparency = 1
	t.TextColor3 = Color3.new(1, 1, 1)
	t.FontFace = menuFont
	t.TextSize = 14
	for k, v in pairs(props) do (t :: any)[k] = v end
	t.Parent = parent
	return t
end
-- (color: the text's colour on a button; the button itself is black and see-through like the menu's)
local function round(g: GuiObject, color: Color3?)
	g.BackgroundColor3 = Color3.new(0, 0, 0)
	g.BackgroundTransparency = g:IsA("Frame") and 0.75 or 0.5
	if color and (g:IsA("TextButton") or g:IsA("TextBox")) then (g :: any).TextColor3 = color end
	Instance.new("UICorner", g).CornerRadius = UDim.new(0, 6)
end

text(frame, { Text = "PRESETS", Size = UDim2.new(1, -50, 0, 30), Position = UDim2.fromOffset(12, 6), TextXAlignment = Enum.TextXAlignment.Left, TextSize = 22, TextColor3 = titleColor })
local close = text(frame, { Text = "X", Size = UDim2.fromOffset(30, 26), Position = UDim2.new(1, -38, 0, 8) }, "TextButton")
round(close, Color3.fromRGB(255, 110, 110))

local nameBox = text(frame, { Text = "", PlaceholderText = "Preset name", Size = UDim2.new(1, -112, 0, 32), Position = UDim2.fromOffset(12, 42), ClearTextOnFocus = false, TextSize = 14 }, "TextBox")
round(nameBox, Color3.new(1, 1, 1))
nameBox.PlaceholderColor3 = Color3.fromRGB(150, 150, 160)
nameBox.MaxVisibleGraphemes = 24
local save = text(frame, { Text = "Save", Size = UDim2.fromOffset(86, 32), Position = UDim2.new(1, -98, 0, 42) }, "TextButton")
round(save, Color3.fromRGB(120, 230, 150))

local scroll = Instance.new("ScrollingFrame")
scroll.Position = UDim2.fromOffset(10, 84)
scroll.Size = UDim2.new(1, -20, 1, -126)
scroll.BackgroundTransparency = 1
scroll.BorderSizePixel = 0
scroll.ScrollBarThickness = 4
scroll.AutomaticCanvasSize = Enum.AutomaticSize.Y
scroll.CanvasSize = UDim2.new()
scroll.Parent = frame
local layout = Instance.new("UIListLayout")
layout.Padding = UDim.new(0, 4)
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Parent = scroll

local noteLabel = text(frame, { Text = "", Size = UDim2.new(1, -24, 0, 34), Position = UDim2.new(0, 12, 1, -40), TextSize = 12, TextWrapped = true, TextXAlignment = Enum.TextXAlignment.Left, TextColor3 = Color3.fromRGB(190, 190, 200) })

local sure: string? = nil
local function render()
	for _, c in ipairs(scroll:GetChildren()) do if not c:IsA("UIListLayout") then c:Destroy() end end
	if #names == 0 then
		local empty = text(scroll, { Text = "No presets yet: wear what you like, type a name and press Save.", Size = UDim2.new(1, -8, 0, 50), TextWrapped = true, TextSize = 13, TextColor3 = Color3.fromRGB(170, 170, 180) })
		empty.LayoutOrder = 0
	end
	for i, name in ipairs(names) do
		local row = Instance.new("Frame")
		row.LayoutOrder = i
		row.Size = UDim2.new(1, -8, 0, 36)
		round(row)
		row.Parent = scroll
		local label = text(row, { Text = name, Size = UDim2.new(1, -150, 1, 0), Position = UDim2.fromOffset(10, 0), TextXAlignment = Enum.TextXAlignment.Left, TextTruncate = Enum.TextTruncate.AtEnd })
		label.Active = false
		local load = text(row, { Text = "Load", Size = UDim2.fromOffset(60, 26), Position = UDim2.new(1, -134, 0.5, -13), TextSize = 13 }, "TextButton")
		round(load, Color3.fromRGB(155, 183, 255))
		local del = text(row, { Text = sure == name and "Sure?" or "Delete", Size = UDim2.fromOffset(64, 26), Position = UDim2.new(1, -68, 0.5, -13), TextSize = 13 }, "TextButton")
		round(del, sure == name and Color3.fromRGB(255, 110, 110) or Color3.fromRGB(200, 200, 210))
		load.Activated:Connect(function() sure = nil remote:FireServer("load", name) end)
		del.Activated:Connect(function()
			if sure == name then
				sure = nil
				remote:FireServer("delete", name)
			else
				sure = name
				render()
				task.delay(3, function() if sure == name then sure = nil render() end end)
			end
		end)
	end
	noteLabel.Text = note
end

remote.OnClientEvent:Connect(function(op, value)
	if op == "list" and type(value) == "table" then
		names = value
		render()
	elseif op == "note" and type(value) == "string" then
		note = value
		noteLabel.Text = note
	end
end)

local function doSave()
	remote:FireServer("save", nameBox.Text)
end
save.Activated:Connect(doSave)
nameBox.FocusLost:Connect(function(enter) if enter then doSave() end end)
close.Activated:Connect(function() screen.Enabled = false end)
button.Activated:Connect(function()
	screen.Enabled = not screen.Enabled
	if screen.Enabled then note = "" remote:FireServer("list") render() end
end)
-- test hook: the attribute opens / closes the window
script:GetAttributeChangedSignal("Open"):Connect(function() screen.Enabled = script:GetAttribute("Open") == true if screen.Enabled then remote:FireServer("list") end end)
render()
remote:FireServer("list")
