-- Favorite morphs in GOATED(ECH)'s morph menu. Picking a colour slot fills PlayerGui.Menu.Selection.List (BOTSelection.List for
-- a bot) with one button per morph of that slot's folder (ServerStorage.Menu.MorphHandler ListStuff: Text = the morph's name, a
-- StringValue CategoryFolderID = the folder). This puts a star on the right of each: tap it to pin that morph; pinned ones go
-- to the top of the list (under a "Favorites" line), the rest keep their order. The buttons stay the menu's own (their click
-- still picks the morph). Kept between visits by the game server (ReggieRooms.Prefs "morphs", tools/server-scripts/rooms), as
-- "<folder>|<morph name>".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local FAV_MAX = 120
local GOLD, GREY = Color3.fromRGB(255, 205, 70), Color3.fromRGB(150, 150, 150)

local favorites = {} -- "<folder>|<name>", in the order they were pinned
local arrival = setmetatable({}, { __mode = "k" }) -- button -> its place in the list as the menu made it
local headings = {} -- list -> its "Favorites" label
local lists = {}
local prefs
local saveSoon = false

local function keyOf(button)
	local folder = button:FindFirstChild("CategoryFolderID")
	return (folder and folder:IsA("StringValue") and folder.Value or "?") .. "|" .. button.Text
end

local function save()
	if saveSoon then return end
	saveSoon = true
	task.delay(2, function()
		saveSoon = false
		if prefs then prefs:FireServer("save", "morphs", favorites) end
	end)
end

local function place(button)
	local at = table.find(favorites, keyOf(button))
	button.LayoutOrder = at and (-5000 + at) or (arrival[button] or 0)
	local star = button:FindFirstChild("ZZFavStar")
	if star then
		star.Text = at and "★" or "☆"
		star.TextColor3 = at and GOLD or GREY
	end
end

local function refresh(list)
	local any = false
	for _, c in ipairs(list:GetChildren()) do
		if c:IsA("GuiButton") and c:FindFirstChild("ZZFavStar") then
			place(c)
			if c.Visible and table.find(favorites, keyOf(c)) then any = true end
		end
	end
	if headings[list] then headings[list].Visible = any end
end

local function refreshAll()
	for list in pairs(lists) do
		if list.Parent then refresh(list) end
	end
end

local function toggle(button)
	local key = keyOf(button)
	local at = table.find(favorites, key)
	if at then table.remove(favorites, at)
	elseif #favorites < FAV_MAX then table.insert(favorites, key) end
	refreshAll()
	save()
end

local counter = 0
local function decorate(list, button)
	if not button:IsA("TextButton") or button:FindFirstChild("ZZFavStar") or button.Name == "ZZFavStar" then return end
	counter += 1
	arrival[button] = counter
	local star = Instance.new("TextButton")
	star.Name = "ZZFavStar"
	star.AnchorPoint = Vector2.new(1, 0.5)
	star.Position = UDim2.new(1, -4, 0.5, 0)
	star.Size = UDim2.new(0, 28, 1, -2)
	star.BackgroundTransparency = 1
	star.Font = Enum.Font.SourceSansBold
	star.TextScaled = true
	star.Text = "☆"
	star.TextColor3 = GREY
	star.ZIndex = button.ZIndex + 2
	star.AutoButtonColor = false
	star.Parent = button
	star.MouseButton1Click:Connect(function() toggle(button) end)
	-- The name arrives just after the button (the server sets Text once it is in the list).
	button:GetPropertyChangedSignal("Text"):Connect(function() refresh(list) end)
	place(button)
end

local function hookList(list)
	if lists[list] then return end
	lists[list] = true
	local layout = list:FindFirstChildOfClass("UIListLayout")
	if layout then layout.SortOrder = Enum.SortOrder.LayoutOrder end
	local label = Instance.new("TextLabel")
	label.Name = "ZZHeadingFavorites"
	label.Size = UDim2.new(1, -8, 0, 20)
	label.BackgroundTransparency = 1
	label.Font = Enum.Font.SourceSansBold
	label.TextSize = 16
	label.TextColor3 = GOLD
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.Text = "  Favorites"
	label.LayoutOrder = -9000
	label.Visible = false
	label.Parent = list
	headings[list] = label
	local pending = false
	list.ChildAdded:Connect(function(c)
		decorate(list, c)
		if pending then return end
		pending = true
		task.delay(0.3, function() -- a slot's buttons come one after the other
			pending = false
			refresh(list)
		end)
	end)
	for _, c in ipairs(list:GetChildren()) do decorate(list, c) end
	-- The menu's search hides buttons (Visible): the heading follows.
	local panel = list.Parent
	local bar = panel and panel:FindFirstChild("SearchBar")
	if bar and bar:IsA("TextBox") then bar:GetPropertyChangedSignal("Text"):Connect(function() task.defer(refresh, list) end) end
	refresh(list)
end

local function hookMenu(menu)
	for _, name in ipairs({ "Selection", "BOTSelection" }) do
		task.spawn(function()
			local panel = menu:WaitForChild(name, 60)
			local list = panel and panel:WaitForChild("List", 30)
			if list then hookList(list) end
		end)
	end
end

task.spawn(function()
	local menu = gui:WaitForChild("Menu", 180)
	if menu then hookMenu(menu) end
end)
gui.ChildAdded:Connect(function(child)
	if child.Name == "Menu" then hookMenu(child) end
end)

-- What this player kept from earlier visits.
task.spawn(function()
	local folder = RS:WaitForChild("ReggieRooms", 240)
	prefs = folder and folder:WaitForChild("Prefs", 60)
	if not prefs then return end
	prefs.OnClientEvent:Connect(function(op, doc)
		if op ~= "load" or type(doc) ~= "table" then return end
		favorites = {}
		for _, v in ipairs(doc.morphs or {}) do
			if #favorites < FAV_MAX and type(v) == "string" then table.insert(favorites, v) end
		end
		refreshAll()
	end)
	prefs:FireServer("hello")
end)
