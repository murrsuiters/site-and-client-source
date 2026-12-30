-- GOATED(ECH): a hex box in the Morph tab's Coloring menu (and the bot's). It shows the selected slot's colour as #RRGGBB; type a hex
-- code (#ff66aa, ff66aa or f6a) and press Enter, or SET CUSTOM COLOR, to set it. SET CUSTOM COLOR with the R / G / B boxes also works
-- for every slot now (the game's own request only knew slots 1-5). The server half is tools/server-scripts/morph-colors.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local remote = ReplicatedStorage:WaitForChild("ReggieMorphColor", 120)
if not remote then return end

local function toHex(c: Color3): string
	return string.format("#%02X%02X%02X", math.floor(c.R * 255 + 0.5), math.floor(c.G * 255 + 0.5), math.floor(c.B * 255 + 0.5))
end

local function fromHex(text: string): Color3?
	local h = string.gsub(string.gsub(text, "%s", ""), "^#", "")
	if string.find(h, "^%x%x%x$") then
		h = string.rep(string.sub(h, 1, 1), 2) .. string.rep(string.sub(h, 2, 2), 2) .. string.rep(string.sub(h, 3, 3), 2)
	end
	if not string.find(h, "^%x%x%x%x%x%x$") then return nil end
	return Color3.fromRGB(tonumber(string.sub(h, 1, 2), 16), tonumber(string.sub(h, 3, 4), 16), tonumber(string.sub(h, 5, 6), 16))
end

local function setUp(frame: Instance, bot: boolean)
	if frame:FindFirstChild("Hex") then return end
	local r, g, b = frame:WaitForChild("1R", 10), frame:WaitForChild("2G", 10), frame:WaitForChild("3B", 10)
	local selected = frame:WaitForChild("Selected", 10)
	local apply = frame:WaitForChild("CustomRGB", 10)
	local arrow = frame:FindFirstChild("<")
	if not (r and g and b and selected and apply) or not r:IsA("TextBox") then return end

	local hex = r:Clone()
	for _, c in ipairs(hex:GetChildren()) do if not c:IsA("UICorner") and not c:IsA("UIStroke") then c:Destroy() end end
	hex.Name = "Hex"
	hex.Text = ""
	hex.PlaceholderText = "#HEX"
	hex.ClearTextOnFocus = false
	-- (on the arrows' row, at the left, where nothing is)
	local y = r.Position.Y.Scale - 0.13
	if arrow and arrow:IsA("GuiObject") then
		local middle = arrow.Position.Y.Scale + arrow.Size.Y.Scale * (0.5 - arrow.AnchorPoint.Y)
		y = middle - hex.Size.Y.Scale * (0.5 - hex.AnchorPoint.Y)
	end
	hex.Position = UDim2.new(r.Position.X.Scale, r.Position.X.Offset, y, 0)
	hex.Parent = frame

	local function slot(): number
		local v = selected.Value
		return if type(v) == "number" then math.clamp(math.floor(v), 1, 8) else 1
	end
	local function current(): Color3Value?
		local v = gui:FindFirstChild((bot and "BOTColor" or "Color") .. slot())
		return if v and v:IsA("Color3Value") then v else nil
	end
	local function show()
		if hex:IsFocused() then return end
		local v = current()
		if v then hex.Text = toHex(v.Value) end
	end
	local function fillRGB(c: Color3)
		r.Text = tostring(math.floor(c.R * 255 + 0.5))
		g.Text = tostring(math.floor(c.G * 255 + 0.5))
		b.Text = tostring(math.floor(c.B * 255 + 0.5))
	end
	local function send(c: Color3)
		remote:FireServer(bot, slot(), c)
		hex.Text = toHex(c)
	end

	-- Enter in the hex box: that colour, now (and the R / G / B boxes say the same, so SET CUSTOM COLOR agrees)
	hex.FocusLost:Connect(function(enter)
		local c = fromHex(hex.Text)
		if c then
			fillRGB(c)
			if enter then send(c) end
		else
			show()
		end
	end)
	-- SET CUSTOM COLOR: the hex box if it has a colour the slot doesn't, else R / G / B
	apply.MouseButton1Click:Connect(function()
		local c = fromHex(hex.Text)
		local v = current()
		if c and (not v or toHex(v.Value) ~= toHex(c)) then
			fillRGB(c)
			send(c)
			return
		end
		local rr, gg, bb = tonumber(r.Text), tonumber(g.Text), tonumber(b.Text)
		if rr and gg and bb then send(Color3.fromRGB(math.clamp(rr, 0, 255), math.clamp(gg, 0, 255), math.clamp(bb, 0, 255))) end
	end)

	-- what the box shows: the selected slot's colour, whenever the slot or its colour changes
	selected.Changed:Connect(show)
	for i = 1, 8 do
		local v = gui:FindFirstChild((bot and "BOTColor" or "Color") .. i)
		if v and v:IsA("Color3Value") then v.Changed:Connect(function() if i == slot() then show() end end) end
	end
	show()
end

local function watchMenu(menu: Instance)
	for _, pair in ipairs({ { "Coloring", false }, { "BOTColoring", true } }) do
		task.spawn(function()
			local frame = menu:WaitForChild(pair[1], 60)
			if frame then setUp(frame, pair[2]) end
		end)
	end
end

local menu = gui:FindFirstChild("Menu")
if menu then watchMenu(menu) end
gui.ChildAdded:Connect(function(child)
	if child.Name == "Menu" then watchMenu(child) end
end)
