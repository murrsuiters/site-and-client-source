-- GOATED(ECH)'s Minutes (leaderstats.Minutes, +1 a minute in the game, from 0 each visit) are kept:
--   - the site counts a player's minutes from the servers' presence lists and puts the total on the join (Player attribute ReggieMinutes);
--     this adds it to the leaderstat when the game's own script has made it, so the number carries on from the last visit;
--   - each server saves the totals of its players (an OrderedDataStore, every minute and when a player leaves);
--   - the top 10 are written on the Beach map's MinutesBoard part (in the place file, on the deck by the chess tables);
--     it shows display names (each server saves a player's display name beside the minutes).
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")
local Workspace = game:GetService("Workspace")

local store = DataStoreService:GetOrderedDataStore("ReggieMinutes")
local nameStore = DataStoreService:GetDataStore("ReggieMinutesNames")
local names = {}

local function nameOf(userId)
	userId = tostring(userId)
	for _, p in ipairs(Players:GetPlayers()) do
		if tostring(p.UserId) == userId then return p.DisplayName end
	end
	local n = names[userId]
	if n then return n end
	-- the display name its server saved; the account name for someone who has not played since
	local ok, shown = pcall(function() return nameStore:GetAsync(userId) end)
	if ok and type(shown) == "string" and shown ~= "" then
		n = shown
	else
		local ok2, got = pcall(function() return Players:GetNameFromUserIdAsync(tonumber(userId)) end)
		n = ok2 and got or ("Player " .. userId)
	end
	names[userId] = n
	return n
end

local function minutesOf(player)
	local stats = player:FindFirstChild("leaderstats")
	local m = stats and stats:FindFirstChild("Minutes")
	return m
end

local function save(player)
	local m = minutesOf(player)
	if m and m.Value > 0 then
		pcall(function() store:SetAsync(tostring(player.UserId), m.Value) end)
		pcall(function() nameStore:SetAsync(tostring(player.UserId), player.DisplayName) end)
	end
end

local function track(player)
	task.spawn(function()
		local stats = player:WaitForChild("leaderstats", 60)
		local m = stats and stats:WaitForChild("Minutes", 60)
		if not m then return end
		local saved = player:GetAttribute("ReggieMinutes")
		if type(saved) == "number" and saved > 0 then m.Value = m.Value + math.floor(saved) end
		while player.Parent == Players do
			task.wait(60)
			if player.Parent == Players then save(player) end
		end
	end)
end
for _, p in ipairs(Players:GetPlayers()) do track(p) end
Players.PlayerAdded:Connect(track)
Players.PlayerRemoving:Connect(save)

-- the boards
local boards = {}
local function render(frame)
	local ok, page = pcall(function() return store:GetSortedAsync(false, 10):GetCurrentPage() end)
	if not ok or not page then return end
	-- (players here now count with what they have this minute)
	local live = {}
	for _, p in ipairs(Players:GetPlayers()) do
		local m = minutesOf(p)
		if m then live[tostring(p.UserId)] = m.Value end
	end
	local rows = {}
	local seen = {}
	for _, e in ipairs(page) do
		local k = tostring(e.key)
		seen[k] = true
		table.insert(rows, { k, math.max(e.value, live[k] or 0) })
	end
	for k, v in pairs(live) do
		if not seen[k] then table.insert(rows, { k, v }) end
	end
	table.sort(rows, function(a, b) return a[2] > b[2] end)
	for i = 1, 10 do
		local label = frame:FindFirstChild("Row" .. i)
		local r = rows[i]
		if label then
			label.Text = r and string.format("%d.  %s  -  %d min", i, nameOf(r[1]), r[2]) or ""
		end
	end
end

-- The board itself is in the place file (ReplicatedStorage.Maps.Beach.MinutesBoard, on the deck behind the chess tables, put there
-- by tools/places/place-instances.mjs), so every copy of the Beach map has exactly one. This only writes on it.
local function dressBoard(part)
	local ok, err = pcall(function()
		part.Anchored = true
		part.CanCollide = false
		local gui = Instance.new("SurfaceGui")
		gui.Face = Enum.NormalId.Front
		gui.CanvasSize = Vector2.new(480, 720)
		gui.LightInfluence = 0 -- (lit, the white text is near black at night under the pavilion roof)
		local title = Instance.new("TextLabel")
		title.Size = UDim2.new(1, 0, 0, 80)
		title.BackgroundTransparency = 1
		title.Text = "MINUTES LEADERBOARD"
		title.TextColor3 = Color3.fromRGB(255, 120, 190)
		title.Font = Enum.Font.GothamBold
		title.TextSize = 38
		title.Parent = gui
		for i = 1, 10 do
			local row = Instance.new("TextLabel")
			row.Name = "Row" .. i
			row.Position = UDim2.new(0, 20, 0, 80 + (i - 1) * 62)
			row.Size = UDim2.new(1, -40, 0, 58)
			row.BackgroundTransparency = 1
			row.TextXAlignment = Enum.TextXAlignment.Left
			row.TextColor3 = Color3.new(1, 1, 1)
			row.Font = Enum.Font.Gotham
			row.TextSize = 28
			row.TextTruncate = Enum.TextTruncate.AtEnd
			row.Text = ""
			row.Parent = gui
		end
		gui.Parent = part
		table.insert(boards, gui)
		task.defer(render, gui)
	end)
	if not ok then warn("[minutes] board: " .. tostring(err)) end
end

local done = setmetatable({}, { __mode = "k" })
local function consider(d)
	if d.Name == "MinutesBoard" and d:IsA("BasePart") and not done[d] then
		done[d] = true
		dressBoard(d)
	end
end
for _, d in ipairs(Workspace:GetDescendants()) do consider(d) end
Workspace.DescendantAdded:Connect(consider)

task.spawn(function()
	while true do
		for i = #boards, 1, -1 do
			local gui = boards[i]
			if gui.Parent then render(gui) else table.remove(boards, i) end
		end
		task.wait(30)
	end
end)
print("[minutes] saved minutes + the MinutesBoard leaderboards")
