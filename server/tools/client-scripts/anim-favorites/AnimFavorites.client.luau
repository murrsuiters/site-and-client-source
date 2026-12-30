-- Favorite and recently used animations in GOATED(ECH)'s Animations tab (PlayerGui.Menu.Animation).
--   - A star on the right of every animation button: click it to pin that animation. Pinned ones go to the top of every
--     list (under a "Favorites" line); the rest stay as they were. Played animations do NOT move (a button that jumps to the
--     top makes it hard to find and press again to stop it); the list of recent ones is still kept, but unused.
--   - Hold Left Alt and press 1 to 9 to play the 1st to 9th favorite without opening the menu (the same key again stops it).
-- The buttons are the menu's own: they keep their text, name and the menu's click handlers; this only changes their
-- LayoutOrder, adds a star and two heading labels (which the menu's search and pairing code ignore, they look at buttons).
-- The two lists are kept between visits by the game server (ReggieRooms.Prefs "favorites" / "recent", tools/server-scripts/rooms).
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local UserInputService = game:GetService("UserInputService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local LISTS = { "Men_List", "Women_List", "Emote_List", "Plus_List", "All_List" }
local RECENT_MAX = 6
local FAV_MAX = 60
local GOLD, GREY = Color3.fromRGB(255, 205, 70), Color3.fromRGB(150, 150, 150)

local favorites = {} -- animation names, in the order they were pinned
local recent = {} -- animation names, the last played first
local buttons = {} -- button -> true (every animation button of the five lists)
local rankOf = {} -- button -> its place in the list when it is alphabetical (the lists sort by Name; this takes over the sorting)
local headings = {} -- list -> { favorites = label, recent = label }
local prefs
local saveSoon = false

local function indexOf(list, name)
	for i, v in ipairs(list) do if v == name then return i end end
end

local function save()
	if saveSoon then return end
	saveSoon = true
	task.delay(2, function()
		saveSoon = false
		if prefs then
			prefs:FireServer("save", "favorites", favorites)
			prefs:FireServer("save", "recent", recent)
		end
	end)
end

-- Where a button sits: pinned first (in the order pinned), then the rest alphabetically. Recently played ones stay put.
local function place(button)
	local name = button.Text
	local f = indexOf(favorites, name)
	button.LayoutOrder = f and (-2000 + f) or (rankOf[button] or 0)
	local star = button:FindFirstChild("ZZFavStar")
	if star then
		star.Text = f and "★" or "☆"
		star.TextColor3 = f and GOLD or GREY
	end
end

local function refreshHeadings()
	for list, h in pairs(headings) do
		local searching = false
		local bar = list.Parent and list.Parent:FindFirstChild("Searchbar")
		if bar and bar.Text ~= "" then searching = true end
		h.favorites.Visible = #favorites > 0 and not searching
		h.recent.Visible = false
	end
end

local function refreshAll()
	for button in pairs(buttons) do
		if button.Parent then place(button) end
	end
	refreshHeadings()
end

local function toggleFavorite(name)
	local at = indexOf(favorites, name)
	if at then table.remove(favorites, at)
	elseif #favorites < FAV_MAX then table.insert(favorites, name) end
	refreshAll()
	save()
end

local function played(name)
	local at = indexOf(recent, name)
	if at then table.remove(recent, at) end
	table.insert(recent, 1, name)
	while #recent > RECENT_MAX do table.remove(recent) end
	refreshAll()
	save()
end

local function decorate(button)
	if not button:IsA("TextButton") or buttons[button] or button:FindFirstChild("ZZFavStar") then return end
	buttons[button] = true
	local star = Instance.new("TextButton")
	star.Name = "ZZFavStar"
	star.AnchorPoint = Vector2.new(1, 0.5)
	star.Position = UDim2.new(1, -4, 0.5, 0)
	star.Size = UDim2.fromOffset(26, 26)
	star.BackgroundTransparency = 1
	star.Font = Enum.Font.SourceSansBold
	star.TextSize = 22
	star.Text = "☆"
	star.TextColor3 = GREY
	star.ZIndex = button.ZIndex + 2
	star.AutoButtonColor = false
	star.Parent = button
	star.MouseButton1Click:Connect(function() toggleFavorite(button.Text) end)
	button.MouseButton1Click:Connect(function() played(button.Text) end)
	place(button)
end

local function heading(list, text, order)
	local label = Instance.new("TextLabel")
	label.Name = "ZZHeading" .. text
	label.Size = UDim2.new(1, -8, 0, 20)
	label.BackgroundTransparency = 1
	label.Font = Enum.Font.SourceSansBold
	label.TextSize = 16
	label.TextColor3 = GOLD
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.Text = "  " .. text
	label.LayoutOrder = order
	label.Visible = false
	label.Parent = list
	return label
end

-- The menu's lists sort by button Name (UIListLayout.SortOrder = Name). To put some buttons first they are sorted by
-- LayoutOrder instead: everything gets its alphabetical place as its LayoutOrder, pinned and recent ones a negative one.
local function rank(list)
	local all = {}
	for _, c in ipairs(list:GetChildren()) do
		if c:IsA("TextButton") then table.insert(all, c) end
	end
	table.sort(all, function(a, b) return a.Name < b.Name end)
	for i, b in ipairs(all) do
		rankOf[b] = i
		place(b)
	end
end

local function hookList(list)
	if headings[list] then return end
	headings[list] = { favorites = heading(list, "Favorites", -2500), recent = heading(list, "Recent", -1500) }
	local layout = list:FindFirstChildOfClass("UIListLayout")
	if layout then layout.SortOrder = Enum.SortOrder.LayoutOrder end
	local pending = false
	local function later() -- the menu's script adds hundreds of buttons one after the other: sort once they have come
		if pending then return end
		pending = true
		task.delay(0.5, function()
			pending = false
			rank(list)
		end)
	end
	for _, c in ipairs(list:GetChildren()) do decorate(c) end
	rank(list)
	list.ChildAdded:Connect(function(c)
		decorate(c)
		later()
	end)
	local bar = list.Parent and list.Parent:FindFirstChild("Searchbar")
	if bar then bar:GetPropertyChangedSignal("Text"):Connect(refreshHeadings) end
	refreshHeadings()
end

local function hookMenu(menu)
	local panel = menu:WaitForChild("Animation", 60)
	if not panel then return end
	for _, name in ipairs(LISTS) do
		local list = panel:WaitForChild(name, 30)
		if list then hookList(list) end
	end
end

task.spawn(function()
	local menu = gui:WaitForChild("Menu", 180)
	if menu then hookMenu(menu) end
end)
gui.ChildAdded:Connect(function(child)
	if child.Name == "Menu" then task.spawn(hookMenu, child) end
end)

-- Hotkeys: Left Alt + 1..9 plays that favorite (the menu's own call; a partner who is synced to this player is refreshed as
-- the menu does). The same key twice stops it.
local KEYS = { Enum.KeyCode.One, Enum.KeyCode.Two, Enum.KeyCode.Three, Enum.KeyCode.Four, Enum.KeyCode.Five, Enum.KeyCode.Six, Enum.KeyCode.Seven, Enum.KeyCode.Eight, Enum.KeyCode.Nine }
local playing
local function buttonFor(name)
	for button in pairs(buttons) do
		if button.Parent and button.Text == name then return button end
	end
end
local function animationOf(button)
	for _, c in ipairs(button:GetChildren()) do
		if c:IsA("ObjectValue") then return c.Value end
		if c:IsA("StringValue") then return c.Value end
	end
end
UserInputService.InputBegan:Connect(function(input, processed)
	if processed or not UserInputService:IsKeyDown(Enum.KeyCode.LeftAlt) then return end
	local n = table.find(KEYS, input.KeyCode)
	local name = n and favorites[n]
	if not name then return end
	local button = buttonFor(name)
	local animation = button and animationOf(button)
	local char = me.Character
	local api = RS:FindFirstChild("LocalScriptAPI")
	if not (animation and char and api) then return end
	if playing == name then
		playing = nil
		pcall(function() api.StopAnimationOnHumanoid:FireServer(char:FindFirstChildOfClass("Humanoid")) end)
		return
	end
	playing = name
	task.spawn(function()
		pcall(function() api.PlayAnimation:InvokeServer(animation, char) end)
		local syncs = gui:FindFirstChild("Syncs")
		local folder = workspace:FindFirstChild("GoatAnimFol")
		for _, s in ipairs(syncs and syncs:GetChildren() or {}) do
			local mine = folder and folder:FindFirstChild(s.Name)
			if mine and Players:FindFirstChild(s.Name) then pcall(function() mine.Refresh:FireServer() end) end
		end
	end)
	played(name)
end)

-- What this player kept from earlier visits.
task.spawn(function()
	local folder = RS:WaitForChild("ReggieRooms", 240)
	prefs = folder and folder:WaitForChild("Prefs", 60)
	if not prefs then return end
	prefs.OnClientEvent:Connect(function(op, doc)
		if op ~= "load" or type(doc) ~= "table" then return end
		favorites, recent = {}, {}
		for _, v in ipairs(doc.favorites or {}) do if #favorites < FAV_MAX and type(v) == "string" then table.insert(favorites, v) end end
		for _, v in ipairs(doc.recent or {}) do if #recent < RECENT_MAX and type(v) == "string" then table.insert(recent, v) end end
		refreshAll()
	end)
	prefs:FireServer("hello")
end)
