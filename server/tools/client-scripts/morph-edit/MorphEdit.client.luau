-- GOATED(ECH): "Edit pieces", a panel of the game's own Menu: a button under the Morph tab opens it (it slides in to the left of the Morph
-- panel, where the Colors panel opens). It lists the pieces of the morph you wear (Rod, Orbs, UpperL ...) and has, for the piece picked,
-- Size, Move left/right, down/up, back/front and Throb strength/speed (the piece pulses, for everyone): a slider with - and + buttons (a step each), and Reset piece / Reset all. Like the
-- accessory editor, each has a set range (size half to double, one stud each way). Moving a control changes the piece for everyone (the
-- game server applies it: tools/server-scripts/morph-edit) and it is kept between visits.
-- Everything is cloned from the game's own buttons and labels, so the fonts, colours and corners are the menu's.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local TweenService = game:GetService("TweenService")
local UserInputService = game:GetService("UserInputService")

local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local remote = ReplicatedStorage:WaitForChild("ReggieMorphEdit", 240)
if not remote then return end
local menu = gui:WaitForChild("Menu", 240)
local morph = menu and menu:WaitForChild("Morph", 60)
if not morph then return end

local PIECES = { "Rod", "Orbs", "UpperL", "UpperR", "LowerL", "LowerR", "UpperStatic", "UpperStaticA", "UpperStaticB", "LowerStatic", "LowerStaticA", "LowerStaticB", "RearStatic", "TorsoAcc", "Cage", "HeadAcc", "ArmL", "ArmR", "LegL", "LegR" }
-- (the same range as tools/server-scripts/morph-edit, which clamps whatever it is sent)
local CONTROLS = {
	{ key = "s", label = "Size", min = 0.5, max = 2, step = 0.05, default = 1, format = "%.2fx" },
	{ key = "x", label = "Move left / right", min = -1, max = 1, step = 0.05, default = 0, format = "%+.2f studs" },
	{ key = "y", label = "Move down / up", min = -1, max = 1, step = 0.05, default = 0, format = "%+.2f studs" },
	{ key = "z", label = "Move back / front", min = -1, max = 1, step = 0.05, default = 0, format = "%+.2f studs" },
	{ key = "t", label = "Throb strength", min = 0, max = 0.3, step = 0.02, default = 0, format = "%d%%", percent = true },
	{ key = "r", label = "Throb speed", min = 0.3, max = 3, step = 0.1, default = 1, format = "%.1f a second" },
}
local PINK = Color3.fromRGB(255, 0, 243)

-- The game's own look, to copy: its buttons (Reset Morph), its panel title and its corners.
local buttonTemplate = morph:FindFirstChild("2Reset") or morph:FindFirstChildWhichIsA("TextButton")
local titleTemplate = morph:FindFirstChild("TitleLabel")
local cornerTemplate = morph:FindFirstChildOfClass("UICorner")

local function stripScripts(root)
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("LuaSourceContainer") then d:Destroy() end
	end
	return root
end
local function corner(parent)
	local c = cornerTemplate and cornerTemplate:Clone() or Instance.new("UICorner")
	if not cornerTemplate then c.CornerRadius = UDim.new(0, 8) end
	c.Parent = parent
end
local function makeButton(text, size, parent, keepStyle)
	local b
	if buttonTemplate then
		b = stripScripts(buttonTemplate:Clone())
		b.Position = UDim2.new()
		b.AnchorPoint = Vector2.zero
	else
		b = Instance.new("TextButton")
		b.BackgroundColor3 = Color3.new(0, 0, 0)
		b.BackgroundTransparency = 0.75
		b.TextColor3 = Color3.new(1, 1, 1)
		b.Font = Enum.Font.GothamBold
		b.TextSize = 14
		corner(b)
	end
	b.Name = text
	b.Text = text
	b.Size = size
	if not keepStyle then
		b.TextScaled = false -- (some of the game's buttons scale their text to the button: one size for ours)
		b.TextSize = 14
		b.TextTruncate = Enum.TextTruncate.AtEnd
	end
	b.Parent = parent
	return b
end
local function label(text, parent, height)
	local l = Instance.new("TextLabel")
	l.BackgroundTransparency = 1
	l.Size = UDim2.new(1, 0, 0, height or 18)
	l.Text = text
	l.TextColor3 = Color3.new(1, 1, 1)
	l.Font = Enum.Font.GothamBold
	l.TextSize = 13
	l.TextXAlignment = Enum.TextXAlignment.Left
	l.Parent = parent
	return l
end

-- ---- the buttons under the Morph tab -----------------------------------------------------------------------------------
-- The Morph panel has seven buttons and no room for an eighth: it is made taller and what is in it is made as much shorter (a
-- fraction of a taller panel), so everything stays where and as big as it was. Under the Edit pieces row, on a touch screen, a
-- "Scripted keys" button opens a panel with the keys of the scripted morphs (Q R C T: Knot 3 raises, gets wet ...), which a phone has no
-- keyboard for.
local showKeys = UserInputService.TouchEnabled or me:GetAttribute("ReggieShowScriptedButtons") == true
local ROW = 0.105
local GROW = 1.25
if not morph:FindFirstChild("EditPieces") then
	local lastBottom = 0
	for _, c in ipairs(morph:GetChildren()) do
		if c:IsA("GuiObject") and c.Name ~= "Icon" and c.Name ~= "TitleLabel" then lastBottom = math.max(lastBottom, c.Position.Y.Scale + c.Size.Y.Scale) end
	end
	-- (rows: Edit pieces + Morphs ON/OFF, then Presets, then on a phone Scripted keys)
	GROW = math.max(GROW, lastBottom + 0.02 + (showKeys and 3 or 2) * (ROW + 0.02) + 0.01)
	morph.Size = UDim2.new(morph.Size.X.Scale, morph.Size.X.Offset, morph.Size.Y.Scale * GROW, morph.Size.Y.Offset)
	for _, c in ipairs(morph:GetChildren()) do
		if c:IsA("GuiObject") then
			c.Position = UDim2.new(c.Position.X.Scale, c.Position.X.Offset, c.Position.Y.Scale / GROW, c.Position.Y.Offset)
			c.Size = UDim2.new(c.Size.X.Scale, c.Size.X.Offset, c.Size.Y.Scale / GROW, c.Size.Y.Offset)
		end
	end
	local edit = makeButton("Edit pieces", UDim2.new(0.916, 0, ROW / GROW, 0), morph, true) -- (the other buttons' own text: same size and font)
	edit.Name = "EditPieces"
	edit.Position = UDim2.new(0.042, 0, (lastBottom + 0.02) / GROW, 0)
	-- Beside it: "Morphs: ON / OFF" (the server takes the body morphs off and puts them back: tools/server-scripts/morph-persist).
	edit.Size = UDim2.new(0.45, 0, ROW / GROW, 0)
	local toggle = makeButton("Morphs: ON", UDim2.new(0.45, 0, ROW / GROW, 0), morph, true)
	toggle.Name = "MorphsToggle"
	toggle.Position = UDim2.new(0.508, 0, (lastBottom + 0.02) / GROW, 0)
	-- Presets: opens the window of tools/client-scripts/morph-presets (save what you have on under a name, load it later).
	local presets = makeButton("Presets", UDim2.new(0.916, 0, ROW / GROW, 0), morph, true)
	presets.Name = "PresetsButton"
	presets.Position = UDim2.new(0.042, 0, (lastBottom + 0.02 + ROW + 0.02) / GROW, 0)
	if showKeys then
		local keys = makeButton("Scripted keys", UDim2.new(0.916, 0, ROW / GROW, 0), morph, true)
		keys.Name = "ScriptedKeysButton"
		keys.Position = UDim2.new(0.042, 0, (lastBottom + 0.02 + 2 * (ROW + 0.02)) / GROW, 0)
	end
end
local editButton = morph:FindFirstChild("EditPieces")
do
	local toggle = morph:FindFirstChild("MorphsToggle")
	local visibleRemote = toggle and ReplicatedStorage:WaitForChild("ReggieMorphVisible", 60)
	if toggle and visibleRemote then
		local function paint()
			local off = me:GetAttribute("ReggieMorphsOff") == true
			toggle.Text = off and "Morphs: OFF" or "Morphs: ON"
			toggle.TextColor3 = off and Color3.fromRGB(230, 110, 110) or Color3.fromRGB(110, 210, 110)
		end
		paint()
		me:GetAttributeChangedSignal("ReggieMorphsOff"):Connect(paint)
		toggle.MouseButton1Click:Connect(function()
			visibleRemote:FireServer(me:GetAttribute("ReggieMorphsOff") == true) -- (OFF now: put them back)
		end)
	end
end

-- ---- scripted morphs: the keys Q R C T on a phone -------------------------------------------------------------------------
-- A scripted rod (Knot 3 ...) or pussy comes with a LocalScript that listens for the keys Q, R, C and T and fires the morph's own
-- RemoteEvent (in the Rod / LowerStaticB model on the character) with a word; its server script does the rest. The buttons do the same
-- from a phone: they find those remotes on the character and send the same words, with the same toggles. Kinds (the Rod's RemoteEvent):
--   Knot ("Remote", next to a ServerScript with Raising): Q Raised / Lowered, R Wet / Dry, C Particle, T Sound;
--   Strap / Catboy / Dong ("Rem"): Q Normal / Soft, R Wet / Dry (Catboy: Wet / Normal), C Bus, T Noisy (the Dong has only C and T);
--   Scripted Pussy ("Rem" in LowerStaticB): Q Normal / Stretched, R Squirt, C Stuffed.
local keyState: { [Instance]: { [string]: boolean } } = setmetatable({}, { __mode = "k" }) :: any
local function scriptedRemotes()
	local found = {}
	local character = me.Character
	if not character then return found end
	for _, d in ipairs(character:GetDescendants()) do
		if d:IsA("RemoteEvent") and (d.Name == "Remote" or d.Name == "Rem") and d.Parent and d.Parent:IsA("Model") then
			local holder = d.Parent
			local kind
			if d.Name == "Remote" and holder:FindFirstChild("ServerScript") and holder.ServerScript:FindFirstChild("Raising") then kind = "knot"
			elseif d.Name == "Rem" and holder.Name == "LowerStaticB" then kind = "pussy"
			elseif d.Name == "Rem" and holder.Name == "Rod" then kind = "strap" end
			if kind then table.insert(found, { remote = d, kind = kind, holder = holder }) end
		end
	end
	return found
end
local function catboy(): boolean
	local slot = menu:FindFirstChild("MorphComplex") and menu.MorphComplex:FindFirstChild("4Blue")
	local value = slot and slot:FindFirstChild("Value")
	return value ~= nil and value:IsA("StringValue") and string.find(string.lower(value.Value), "catboy", 1, true) ~= nil
end
local function pressKey(key: string)
	for _, r in ipairs(scriptedRemotes()) do
		local st = keyState[r.remote]
		if not st then st = { raised = false, wet = false, soft = false, stretched = false } keyState[r.remote] = st end
		local remote: RemoteEvent = r.remote
		if r.kind == "knot" then
			if key == "Q" then
				local busy = r.holder.ServerScript.Raising
				if busy.Value == false then
					st.raised = not st.raised
					remote:FireServer(st.raised and "Raised" or "Lowered")
				end
			elseif key == "R" then
				st.wet = not st.wet
				remote:FireServer(st.wet and "Wet" or "Dry")
			elseif key == "C" then remote:FireServer("Particle")
			elseif key == "T" then remote:FireServer("Sound") end
		elseif r.kind == "strap" then
			if key == "Q" then
				st.soft = not st.soft
				remote:FireServer(st.soft and "Normal" or "Soft") -- (the first press sends Normal, the next Soft, as the script's own)
			elseif key == "R" then
				st.wet = not st.wet
				remote:FireServer(st.wet and "Wet" or (catboy() and "Normal" or "Dry"))
			elseif key == "C" then remote:FireServer("Bus")
			elseif key == "T" then remote:FireServer("Noisy") end
		elseif r.kind == "pussy" then
			if key == "Q" then
				st.stretched = not st.stretched
				remote:FireServer(st.stretched and "Normal" or "Stretched")
			elseif key == "R" then remote:FireServer("Squirt")
			elseif key == "C" then remote:FireServer("Stuffed") st.stretched = false end
		end
	end
end
-- The game's own Reset Morph button only resets eight slots to "None" (not Customize 1 / 2, and a "None" only replaces the pieces its
-- own category has): its click also asks the server to take the rest off (tools/server-scripts/morph-edit).
local resetButton = morph:FindFirstChild("2Reset")
if resetButton and resetButton:IsA("GuiButton") then
	resetButton.MouseButton1Click:Connect(function() remote:FireServer("resetmorph") end)
end

-- ---- the panel --------------------------------------------------------------------------------------------------------
local PANEL_SIZE = UDim2.new(0.2, 0, 0.64, 0) -- (tall enough for the sliders, Throb included, without scrolling on a normal screen)
local HIDDEN = UDim2.new(1 + PANEL_SIZE.X.Scale, 0, 0.5, 0)
local SHOWN = UDim2.new(0.81, -5, 0.5, 0) -- (where the Colors panel opens)
local panel = Instance.new("Frame")
panel.Name = "ReggieEditPieces"
panel.AnchorPoint = Vector2.new(1, 0.5)
panel.Size = PANEL_SIZE
panel.Position = HIDDEN
panel.BackgroundColor3 = Color3.new(0, 0, 0)
panel.BackgroundTransparency = 0.35
panel.BorderSizePixel = 0
panel.Active = true
corner(panel)
panel.Parent = menu
if titleTemplate then
	local title = stripScripts(titleTemplate:Clone())
	title.Text = "EDIT PIECES"
	title.Parent = panel
else
	local title = label("EDIT PIECES", panel, 30)
	title.Font = Enum.Font.SourceSansBold
	title.TextSize = 25
end
local body = Instance.new("ScrollingFrame")
body.Name = "Body"
body.BackgroundTransparency = 1
body.BorderSizePixel = 0
body.Size = UDim2.new(1, -12, 1, -46)
body.Position = UDim2.fromOffset(6, 42)
body.ScrollBarThickness = 3
body.CanvasSize = UDim2.new()
body.AutomaticCanvasSize = Enum.AutomaticSize.Y
body.ScrollingDirection = Enum.ScrollingDirection.Y
body.Parent = panel
local list = Instance.new("UIListLayout")
list.Padding = UDim.new(0, 5)
list.SortOrder = Enum.SortOrder.LayoutOrder
list.Parent = body

local edits = {} -- piece -> { s, x, y, z }, as the server has it
local selected
local rows = {}
local pieceButtons = {}
local open = false
local pending, sentAt = false, 0

local empty = label("Pick a morph first: its pieces show up here.", body, 34)
empty.LayoutOrder = 1
empty.TextWrapped = true
empty.Font = Enum.Font.Gotham
empty.Visible = false
local pieceFrame = Instance.new("Frame")
pieceFrame.Name = "Pieces"
pieceFrame.BackgroundTransparency = 1
pieceFrame.Size = UDim2.new(1, 0, 0, 30)
pieceFrame.AutomaticSize = Enum.AutomaticSize.Y
pieceFrame.LayoutOrder = 2
pieceFrame.Parent = body
local grid = Instance.new("UIGridLayout")
grid.CellSize = UDim2.new(0.5, -3, 0, 26)
grid.CellPadding = UDim2.fromOffset(6, 5)
grid.SortOrder = Enum.SortOrder.LayoutOrder
grid.Parent = pieceFrame

local function current(piece)
	local e = edits[piece]
	return { s = e and e[1] or 1, x = e and e[2] or 0, y = e and e[3] or 0, z = e and e[4] or 0, t = e and e[5] or 0, r = e and e[6] or 1 }
end
local function send()
	if not selected then return end
	local v = current(selected)
	remote:FireServer("set", selected, v.s, v.x, v.y, v.z, v.t, v.r)
end
local function changed()
	-- at most about ten a second
	if pending then return end
	pending = true
	task.delay(math.max(0, 0.1 - (os.clock() - sentAt)), function()
		pending = false
		sentAt = os.clock()
		send()
	end)
end

-- The piece picked is lit up on the character (a Highlight that shows through everything) while the panel is open.
local pieceLight: Highlight? = nil
local function updateLight()
	local character = me.Character
	local piece = open and selected and character and character:FindFirstChild(selected)
	if not piece then
		if pieceLight then pieceLight:Destroy() pieceLight = nil end
		return
	end
	if not pieceLight or pieceLight.Parent == nil then
		local h = Instance.new("Highlight")
		h.Name = "ReggiePieceHighlight"
		h.FillColor = PINK
		h.FillTransparency = 0.45
		h.OutlineColor = Color3.new(1, 1, 1)
		h.OutlineTransparency = 0
		h.DepthMode = Enum.HighlightDepthMode.AlwaysOnTop
		pieceLight = h
	end
	local h = pieceLight :: Highlight
	if h.Adornee ~= piece then h.Adornee = piece :: Instance end
	if h.Parent ~= character then h.Parent = character end
end

-- The biggest Size the piece may have: its longest side may not pass 20 studs times how big the player is (the server holds the same limit).
local function sizeLimit(): number
	local character = me.Character
	local piece = selected and character and character:FindFirstChild(selected)
	if not piece then return 2 end
	local ok, extent = pcall(function() return (piece :: Model):GetExtentsSize() end)
	if not ok or typeof(extent) ~= "Vector3" then return 2 end
	local scale = 1
	local okScale, value = pcall(function() return (character :: Model):GetScale() end)
	if okScale and type(value) == "number" and value > 0 then scale = value end
	local base = math.max(extent.X, extent.Y, extent.Z) / ((piece :: Instance):GetAttribute("ReggieSize") or 1)
	if base <= 0 then return 2 end
	return math.clamp(math.floor(20 * scale / base / 0.05) * 0.05, 1, 2)
end

local function paint()
	updateLight()
	CONTROLS[1].max = sizeLimit()
	local v = selected and current(selected)
	for _, c in ipairs(CONTROLS) do
		local row = rows[c.key]
		local value = v and v[c.key] or c.default
		if c.key == "s" then value = math.min(value, c.max) end
		row.knob.Position = UDim2.new((value - c.min) / (c.max - c.min), 0, 0.5, 0)
		row.text.Text = v and string.format("%s   %s", c.label, string.format(c.format, c.percent and math.floor(value * 100 + 0.5) or value)) or c.label
	end
end
local function setValue(c, value)
	if not selected then return end
	-- on the step grid, inside the range, and exactly the default when it is near it (so "back to 1x" is exactly 1x)
	if c.key == "s" then c.max = sizeLimit() end
	value = math.clamp(math.floor((value - c.min) / c.step + 0.5) * c.step + c.min, c.min, c.max)
	if math.abs(value - c.default) < c.step * 0.5 then value = c.default end
	local v = current(selected)
	if v[c.key] == value then return end
	v[c.key] = value
	edits[selected] = { v.s, v.x, v.y, v.z, v.t, v.r }
	paint()
	changed()
end

for i, c in ipairs(CONTROLS) do
	local holder = Instance.new("Frame")
	holder.Name = c.key
	holder.BackgroundTransparency = 1
	holder.Size = UDim2.new(1, 0, 0, 50)
	holder.LayoutOrder = 10 + i
	holder.Parent = body
	local text = label(c.label, holder, 18)
	local minus = makeButton("-", UDim2.fromOffset(26, 26), holder)
	minus.Position = UDim2.fromOffset(0, 22)
	local plus = makeButton("+", UDim2.fromOffset(26, 26), holder)
	plus.AnchorPoint = Vector2.new(1, 0)
	plus.Position = UDim2.new(1, 0, 0, 22)
	local track = Instance.new("Frame")
	track.BackgroundColor3 = Color3.new(0, 0, 0)
	track.BackgroundTransparency = 0.45
	track.BorderSizePixel = 0
	track.Size = UDim2.new(1, -64, 0, 8)
	track.Position = UDim2.new(0, 32, 0, 31)
	track.Parent = holder
	corner(track)
	local hit = Instance.new("Frame") -- (a bigger thing to touch than the thin track)
	hit.BackgroundTransparency = 1
	hit.Size = UDim2.new(1, 16, 0, 32)
	hit.Position = UDim2.new(0, -8, 0.5, -16)
	hit.Active = true
	hit.Parent = track
	local knob = Instance.new("Frame")
	knob.BackgroundColor3 = PINK
	knob.BorderSizePixel = 0
	knob.Size = UDim2.fromOffset(16, 16)
	knob.AnchorPoint = Vector2.new(0.5, 0.5)
	knob.Position = UDim2.fromScale(0.5, 0.5)
	knob.Parent = track
	local round = Instance.new("UICorner")
	round.CornerRadius = UDim.new(1, 0)
	round.Parent = knob
	rows[c.key] = { knob = knob, text = text }
	local dragging
	local function fromInput(input)
		setValue(c, c.min + (c.max - c.min) * math.clamp((input.Position.X - track.AbsolutePosition.X) / track.AbsoluteSize.X, 0, 1))
	end
	hit.InputBegan:Connect(function(input)
		if input.UserInputType == Enum.UserInputType.Touch or input.UserInputType == Enum.UserInputType.MouseButton1 then
			dragging = input
			body.ScrollingEnabled = false -- (a drag on a slider must not scroll the panel)
			fromInput(input)
		end
	end)
	UserInputService.InputChanged:Connect(function(input) if input == dragging then fromInput(input) end end)
	UserInputService.InputEnded:Connect(function(input)
		if input == dragging then dragging = nil body.ScrollingEnabled = true end
	end)
	minus.MouseButton1Click:Connect(function() if selected then setValue(c, current(selected)[c.key] - c.step) end end)
	plus.MouseButton1Click:Connect(function() if selected then setValue(c, current(selected)[c.key] + c.step) end end)
end

local actions = Instance.new("Frame")
actions.BackgroundTransparency = 1
actions.Size = UDim2.new(1, 0, 0, 30)
actions.LayoutOrder = 30
actions.Parent = body
local resetPiece = makeButton("Reset piece", UDim2.new(0.5, -3, 1, 0), actions)
local resetAll = makeButton("Reset all", UDim2.new(0.5, -3, 1, 0), actions)
resetAll.AnchorPoint = Vector2.new(1, 0)
resetAll.Position = UDim2.new(1, 0, 0, 0)
resetPiece.MouseButton1Click:Connect(function()
	if selected then
		edits[selected] = nil
		remote:FireServer("reset", selected)
		paint()
	end
end)
resetAll.MouseButton1Click:Connect(function()
	edits = {}
	remote:FireServer("resetall")
	paint()
end)

-- The pieces the character wears now.
local lastKey
local function refreshPieces()
	local character = me.Character
	local present = {}
	if character then
		for _, name in ipairs(PIECES) do
			local m = character:FindFirstChild(name)
			if m and m:IsA("Model") then table.insert(present, name) end
		end
	end
	local key = table.concat(present, ",")
	if lastKey == key then return end
	lastKey = key
	for _, b in pairs(pieceButtons) do b:Destroy() end
	pieceButtons = {}
	empty.Visible = #present == 0
	if selected and not table.find(present, selected) then selected = nil end
	if not selected then selected = present[1] end
	local function colour()
		for n, b in pairs(pieceButtons) do
			b.BackgroundColor3 = n == selected and PINK or Color3.new(0, 0, 0)
			b.BackgroundTransparency = n == selected and 0.2 or 0.75
		end
	end
	for i, name in ipairs(present) do
		local b = makeButton(name, UDim2.new(), pieceFrame)
		b.LayoutOrder = i
		b.TextSize = 12
		b.BackgroundTransparency = 0.6
		b.MouseButton1Click:Connect(function()
			selected = name
			colour()
			paint()
		end)
		pieceButtons[name] = b
	end
	colour()
	paint()
end

-- ---- opening and closing it, as the game's panels do ------------------------------------------------------------------
local function setOpen(on)
	open = on
	updateLight()
	TweenService:Create(panel, TweenInfo.new(0.125), { Position = on and SHOWN or HIDDEN }):Play()
	if on then lastKey = nil refreshPieces() end
end
editButton.MouseButton1Click:Connect(function() setOpen(not open) end)


-- ---- the Scripted keys panel (a phone) --------------------------------------------------------------------------------------
-- Opens where the Edit pieces panel does (one at a time): four big buttons, named for what the keys do for the morph worn.
local LABELS = {
	knot = { Q = { "Q Raise", "Q Lower" }, R = { "R Wet", "R Dry" }, C = { "C Cum" }, T = { "T Sound" } },
	strap = { Q = { "Q Soft", "Q Normal" }, R = { "R Wet", "R Dry" }, C = { "C Bus" }, T = { "T Noisy" } },
	pussy = { Q = { "Q Stretch", "Q Normal" }, R = { "R Squirt" }, C = { "C Stuff" } },
}
local keysButton = morph:FindFirstChild("ScriptedKeysButton")
local keysPanel, keysOpen
-- (higher than the Edit pieces panel: on a phone the block of game buttons at the bottom would cover its lower buttons)
local KEYS_HIDDEN = UDim2.new(HIDDEN.X.Scale, 0, 0.34, 0)
local KEYS_SHOWN = UDim2.new(SHOWN.X.Scale, SHOWN.X.Offset, 0.34, 0)
local keyButtons = {}
local function refreshKeys()
	if not keysPanel then return end
	local list = scriptedRemotes()
	local kind = list[1] and list[1].kind
	local st = list[1] and keyState[list[1].remote]
	keysPanel.Status.Text = kind and ({ knot = "Knot / scripted rod", strap = "Scripted rod", pussy = "Scripted pussy" })[kind] or "Pick a scripted morph (Knot 3 ...)"
	for _, key in ipairs({ "Q", "R", "C", "T" }) do
		local b = keyButtons[key]
		local names = kind and LABELS[kind][key]
		b.Visible = names ~= nil or kind == nil
		local second = st and ((kind == "knot" and key == "Q" and st.raised) or (kind == "knot" and key == "R" and st.wet) or (kind == "strap" and key == "Q" and st.soft)
			or (kind == "strap" and key == "R" and st.wet) or (kind == "pussy" and key == "Q" and st.stretched))
		b.Text = names and (second and names[2] or names[1]) or key
		b.TextTransparency = kind and 0 or 0.5
	end
end
if keysButton and keysButton:IsA("GuiButton") then
	keysPanel = Instance.new("Frame")
	keysPanel.Name = "ReggieScriptedKeys"
	keysPanel.AnchorPoint = Vector2.new(1, 0.5)
	keysPanel.Size = UDim2.new(0.2, 0, 0.55, 0)
	keysPanel.Position = KEYS_HIDDEN
	keysPanel.BackgroundColor3 = Color3.new(0, 0, 0)
	keysPanel.BackgroundTransparency = 0.35
	keysPanel.BorderSizePixel = 0
	keysPanel.Active = true
	corner(keysPanel)
	keysPanel.Parent = menu
	if titleTemplate then
		local title = stripScripts(titleTemplate:Clone())
		title.Text = "KEYS"
		title.Parent = keysPanel
	else
		local title = label("KEYS", keysPanel, 30)
		title.Font = Enum.Font.SourceSansBold
		title.TextSize = 25
	end
	local status = label("", keysPanel, 30)
	status.Name = "Status"
	status.Position = UDim2.fromOffset(8, 34)
	status.Size = UDim2.new(1, -16, 0, 30)
	status.TextWrapped = true
	status.TextSize = 11
	status.Font = Enum.Font.Gotham
	status.TextYAlignment = Enum.TextYAlignment.Top
	local grid = Instance.new("Frame")
	grid.BackgroundTransparency = 1
	grid.Position = UDim2.fromOffset(6, 68)
	grid.Size = UDim2.new(1, -12, 1, -72)
	grid.Parent = keysPanel
	local layout = Instance.new("UIGridLayout")
	layout.CellSize = UDim2.new(0.5, -4, 0, 44)
	layout.CellPadding = UDim2.fromOffset(6, 6)
	layout.SortOrder = Enum.SortOrder.LayoutOrder
	layout.Parent = grid
	for i, key in ipairs({ "Q", "R", "C", "T" }) do
		local b = makeButton(key, UDim2.new(), grid)
		b.LayoutOrder = i
		b.TextScaled = true
		b.TextTruncate = Enum.TextTruncate.None
		local pad = Instance.new("UIPadding")
		pad.PaddingLeft, pad.PaddingRight = UDim.new(0, 4), UDim.new(0, 4)
		pad.Parent = b
		b.MouseButton1Click:Connect(function()
			pressKey(key)
			refreshKeys()
		end)
		keyButtons[key] = b
	end
	local function setKeysOpen(on)
		keysOpen = on
		TweenService:Create(keysPanel, TweenInfo.new(0.125), { Position = on and KEYS_SHOWN or KEYS_HIDDEN }):Play()
		if on then
			setOpen(false)
			refreshKeys()
		end
	end
	keysButton.MouseButton1Click:Connect(function() setKeysOpen(not keysOpen) end)
	editButton.MouseButton1Click:Connect(function() if open then setKeysOpen(false) end end)
	refreshKeys()
	task.spawn(function()
		while keysPanel.Parent do
			if keysOpen then
				refreshKeys()
				if not menu.Enabled or morph.Position.X.Scale > 1 then setKeysOpen(false) end
				for _, name in ipairs({ "Coloring", "Whitelist", "CatalogAcc", "ColoringChat" }) do
					local other = menu:FindFirstChild(name)
					if other and other:IsA("GuiObject") and other.Position.X.Scale < 0.95 then setKeysOpen(false) break end
				end
			end
			task.wait(0.5)
		end
	end)
end
-- (tests, and anything else on this client, can press a key through the attribute)
me:GetAttributeChangedSignal("ReggieScriptedPress"):Connect(function()
	local key = me:GetAttribute("ReggieScriptedPress")
	if type(key) == "string" and #key == 1 then pressKey(string.upper(key)) refreshKeys() end
end)
-- (test hook) ReplicatedStorage attribute MorphKeysTest = "open": the Menu, its Morph tab and the Scripted keys panel
RunService.RenderStepped:Connect(function()
	if keysPanel and ReplicatedStorage:GetAttribute("MorphKeysTest") == "open" and not keysOpen then
		menu.Enabled = true
		morph.Position = UDim2.new(0.995, 0, 0.499, 0)
		keysOpen = true
		setOpen(false)
		TweenService:Create(keysPanel, TweenInfo.new(0.125), { Position = KEYS_SHOWN }):Play()
		refreshKeys()
	end
end)

remote.OnClientEvent:Connect(function(op, state)
	if op ~= "state" or type(state) ~= "table" then return end
	edits = {}
	for piece, v in pairs(state) do if type(v) == "table" then edits[piece] = v end end
	paint()
end)
remote:FireServer("hello")

task.spawn(function()
	while true do
		if open then
			refreshPieces()
			-- The game's own panels that open in the same place (Colors, the whitelist, the catalog): theirs wins.
			for _, name in ipairs({ "Coloring", "Whitelist", "CatalogAcc", "ColoringChat" }) do
				local other = menu:FindFirstChild(name)
				if other and other:IsA("GuiObject") and other.Position.X.Scale < 0.95 then setOpen(false) break end
			end
			if not menu.Enabled or morph.Position.X.Scale > 1 then setOpen(false) end -- (the Menu or the Morph tab was closed)
		end
		task.wait(0.4)
	end
end)

-- (test hook) ReplicatedStorage attribute MorphEditTest = "open": the Menu and its Morph tab on, and this panel; "close": shut it
RunService.RenderStepped:Connect(function()
	if ReplicatedStorage:GetAttribute("MorphEditTest") == "close" and open then setOpen(false) end
	if ReplicatedStorage:GetAttribute("MorphEditTest") == "open" and not open then
		menu.Enabled = true
		morph.Position = UDim2.new(0.995, 0, 0.499, 0)
		setOpen(true)
	end
end)
paint()
