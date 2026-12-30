-- Rooms (GOATED(ECH)): the client half of tools/server-scripts/rooms. A "Rooms" button above Themes opens a panel built
-- from the game's own Teleports panel: make a room from a map (not the Beach) as public or private, see the public rooms
-- and join one, and in your own room invite players, change it between public and private, or leave. An invite arrives as
-- a notification like the sync one (the game's own SyncNotif, with ACCEPT / DENY).
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local folder = RS:WaitForChild("ReggieRooms", 240)
if not folder then return end
local action, stateEvent, inviteEvent = folder:WaitForChild("Action"), folder:WaitForChild("State"), folder:WaitForChild("Invite")
local arriveEvent = folder:WaitForChild("Arrive")
local settings = gui:WaitForChild("Settings", 240)
local teleportButton = settings and settings:WaitForChild("Teleport", 60)
local teleportPanel = settings and settings:WaitForChild("Frame", 60)
if not teleportButton or not teleportPanel then return end

local GREEN, RED, GREY = Color3.fromRGB(100, 200, 100), Color3.fromRGB(200, 100, 100), Color3.fromRGB(150, 150, 150)

local function stripScripts(root)
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("LuaSourceContainer") then d:Destroy() end
	end
end

local screen = Instance.new("ScreenGui")
screen.Name = "RoomsUI"
screen.ResetOnSpawn = false
screen.IgnoreGuiInset = true
screen.Parent = gui

-- The Rooms button: the Teleports button's look, one place above Themes.
local open = teleportButton:Clone()
stripScripts(open)
open.Name = "RoomsButton"
open.Text = "Rooms"
open.Position = UDim2.new(teleportButton.Position.X.Scale, teleportButton.Position.X.Offset, 0.8032, 0)
open.Parent = screen

-- The panel: the Teleports panel's look, emptied.
local panel = teleportPanel:Clone()
stripScripts(panel)
panel.Name = "RoomsPanel"
local list = panel:WaitForChild("List")
local title = panel:FindFirstChildOfClass("TextLabel")
local rowModel
for _, c in ipairs(list:GetChildren()) do
	if c:IsA("TextButton") then rowModel = rowModel or c:Clone() end
end
for _, c in ipairs(list:GetChildren()) do
	if c:IsA("GuiObject") then c:Destroy() end
end
if rowModel then
	for _, c in ipairs(rowModel:GetChildren()) do
		if not c:IsA("UICorner") then c:Destroy() end
	end
end
if title then title.Text = "ROOMS" end
panel.AnchorPoint = Vector2.new(0.5, 1) -- sits on top of the button column (the Tags button is above Rooms), below the player list
panel.Position = UDim2.new(0.885, 0, 0.795 - 34 / 720, 0)
panel.Size = UDim2.new(0.22, 0, 0.5, 0)
panel.Visible = false
panel.Parent = screen

-- What the server said last, and what the player has picked.
local mine = { id = 0, owner = false, map = "", public = false, name = "", max = 12, password = "" }
local publicRooms = {}
local note = nil
local maps = { "ComfyRoom", "CyberRoom", "Bar (Club)", "Cafe", "Sauna", "GangHouse", "Room", "Pmc's suite", "Apartment #1", "Apartment #2" }
local pick = 1
local makePublic = true
local inviting = false
local kicking = false
local changePick = nil -- the map the owner is looking at for "move the room"
local dropOpen = nil -- "create" or "change" while that map list is open (a dropdown of every map)
local asking = nil -- a room with a password the player is about to join
local text = { name = "", password = "", ask = "" } -- what has been typed in the boxes
local boxes = {} -- the text boxes: they are kept between builds of the list
local MAX_OPTIONS = { 2, 3, 4, 6, 8, 12 }

local function parse(reply)
	publicRooms = {}
	for line in string.gmatch(reply, "[^\n]+") do
		local f = string.split(line, "\t")
		if f[1] == "maps" then
			local names = {}
			for k = 2, #f do table.insert(names, f[k]) end
			if #names > 0 then
				maps = names
				pick = math.min(pick, #maps)
			end
		elseif f[1] == "mine" then
			local before = mine.id
			mine = { id = tonumber(f[2]) or 0, owner = f[3] == "1", map = f[4] or "", public = f[5] == "1", name = f[6] or "", max = tonumber(f[7]) or 12, password = f[8] or "" }
			if mine.id ~= before then kicking, inviting, changePick = false, false, nil end
		elseif f[1] == "room" then
			table.insert(publicRooms, { id = tonumber(f[2]), owner = f[3], map = f[4], public = f[5] == "1", count = tonumber(f[6]) or 0, name = f[7] or "", max = tonumber(f[8]) or 12, locked = f[9] == "1" })
		elseif f[1] == "note" then
			note = f[2]
		end
	end
end

local render
local function addRow(index, label, color, onClick)
	if not rowModel then return end
	local row = rowModel:Clone()
	row.Name = string.format("%02d", index)
	row.Text = label
	row.Visible = true
	row.TextColor3 = color or Color3.new(1, 1, 1)
	if onClick then
		row.MouseButton1Click:Connect(onClick)
	else
		row.Active = false
		row.AutoButtonColor = false
	end
	row.Parent = list
end

-- A text box that looks like a row, kept between builds of the list (what was typed stays). key: "name", "password" or "ask".
local function addBox(index, key, placeholder, limit)
	if not rowModel then return end
	local box = boxes[key]
	if not box then
		box = Instance.new("TextBox")
		box.BackgroundColor3 = rowModel.BackgroundColor3
		box.BackgroundTransparency = rowModel.BackgroundTransparency
		box.Size = rowModel.Size
		box.Font = rowModel.Font
		box.TextSize = rowModel.TextSize
		box.TextScaled = true -- like the rows: the text fills the box
		box.TextColor3 = Color3.new(1, 1, 1)
		box.PlaceholderText = placeholder
		box.PlaceholderColor3 = GREY
		box.ClearTextOnFocus = false
		box.TextXAlignment = Enum.TextXAlignment.Center
		box.Text = text[key]
		for _, c in ipairs(rowModel:GetChildren()) do
			if c:IsA("UICorner") or c:IsA("UIStroke") or c:IsA("UIPadding") then c:Clone().Parent = box end
		end
		box:GetPropertyChangedSignal("Text"):Connect(function()
			if #box.Text > limit then box.Text = box.Text:sub(1, limit) end
			text[key] = box.Text
		end)
		boxes[key] = box
	end
	box.Name = string.format("%02d", index)
	box.Parent = list
end
local function anyBoxFocused()
	for _, box in pairs(boxes) do if box:IsFocused() then return true end end
	return false
end

local function membersHere()
	local out = {}
	for _, p in ipairs(Players:GetPlayers()) do
		if p ~= me and p:GetAttribute("ReggieChatScope") == "room:" .. mine.id then table.insert(out, p) end
	end
	return out
end

-- A row that opens a list of every map; picking one closes it. `which` tells the two places that use it apart.
local function mapDropdown(nextIndex, which, current, onPick)
	local open = dropOpen == which
	addRow(nextIndex(), "Map: " .. current .. (open and "  v" or "  >"), nil, function()
		dropOpen = (not open) and which or nil
		render()
	end)
	if open then
		for _, name in ipairs(maps) do
			addRow(nextIndex(), (name == current and "• " or "    ") .. name, name == current and GREEN or GREY, function()
				onPick(name)
				dropOpen = nil
				render()
			end)
		end
	end
end

function render()
	for _, c in ipairs(list:GetChildren()) do
		local kept = false
		for _, box in pairs(boxes) do if c == box then kept = true end end
		if kept then
			c.Parent = nil -- kept, with what was typed
		elseif c:IsA("GuiObject") then
			c:Destroy()
		end
	end
	local i = 0
	local function nextIndex() i += 1 return i end
	if note then
		addRow(nextIndex(), note, GREY)
	end
	if mine.id == 0 and asking then
		-- a room with a password
		addRow(nextIndex(), "Password for " .. asking.name, GREY)
		addBox(nextIndex(), "ask", "Password", 16)
		addRow(nextIndex(), "Join", GREEN, function()
			note = nil
			action:FireServer("join", asking.id, text.ask)
			asking = nil
			text.ask = ""
			if boxes.ask then boxes.ask.Text = "" end
		end)
		addRow(nextIndex(), "Cancel", RED, function()
			asking = nil
			render()
		end)
	elseif mine.id == 0 then
		inviting = false
		mapDropdown(nextIndex, "create", maps[pick], function(name)
			pick = table.find(maps, name) or pick
		end)
		addRow(nextIndex(), makePublic and "Public (anyone can join)" or "Private (invite only)", makePublic and GREEN or RED, function()
			makePublic = not makePublic
			render()
		end)
		-- The room's name: a box like the rows (it shows up in the chat when someone joins).
		addBox(nextIndex(), "name", "Room name (optional)", 24)
		addRow(nextIndex(), "Create room", GREEN, function()
			note = nil
			action:FireServer("create", maps[pick], makePublic, text.name)
			text.name = ""
			if boxes.name then boxes.name.Text = "" end
		end)
		addRow(nextIndex(), #publicRooms > 0 and "Public rooms:" or "No public rooms yet", GREY)
		for _, room in ipairs(publicRooms) do
			addRow(nextIndex(), string.format("%s  -  %s (%d/%d)%s", room.name ~= "" and room.name or room.owner, room.map, room.count, room.max, room.locked and "  [password]" or ""), nil, function()
				note = nil
				if room.locked then
					asking = room
					render()
				else
					action:FireServer("join", room.id)
				end
			end)
		end
	else
		addRow(nextIndex(), mine.name ~= "" and ("Room: " .. mine.name) or "Room", nil)
		addRow(nextIndex(), string.format("%s - %s%s", mine.map, mine.public and "public" or "private", mine.password ~= "" and " - password" or ""), GREY)
		if mine.owner then
			addRow(nextIndex(), inviting and "Invite: pick a player" or "Invite a player", GREEN, function()
				inviting = not inviting
				kicking = false
				render()
			end)
			if inviting then
				for _, p in ipairs(Players:GetPlayers()) do
					if p ~= me then
						addRow(nextIndex(), "  " .. p.Name, nil, function()
							note = nil
							action:FireServer("invite", p.UserId)
							inviting = false
						end)
					end
				end
			end
			addRow(nextIndex(), kicking and "Kick: pick a player" or "Kick a player", RED, function()
				kicking = not kicking
				inviting = false
				render()
			end)
			if kicking then
				local others = membersHere()
				if #others == 0 then addRow(nextIndex(), "  (nobody else is here)", GREY) end
				for _, p in ipairs(others) do
					addRow(nextIndex(), "  " .. p.Name, nil, function()
						note = nil
						action:FireServer("kick", p.UserId)
						kicking = false
					end)
				end
			end
			addRow(nextIndex(), string.format("Most players: %d  >", mine.max), nil, function()
				local nextMax = MAX_OPTIONS[1]
				for _, n in ipairs(MAX_OPTIONS) do if n > mine.max then nextMax = n break end end
				note = nil
				action:FireServer("max", nextMax)
			end)
			addBox(nextIndex(), "password", "Password (empty: none)", 16)
			addRow(nextIndex(), "Save password", GREEN, function()
				note = nil
				action:FireServer("password", text.password)
			end)
			changePick = changePick or mine.map
			mapDropdown(nextIndex, "change", changePick, function(name)
				changePick = name
			end)
			if changePick ~= mine.map then
				addRow(nextIndex(), "Move the room to " .. changePick, GREEN, function()
					note = nil
					action:FireServer("map", changePick)
				end)
			end
			addRow(nextIndex(), mine.public and "Make it private" or "Make it public", mine.public and RED or GREEN, function()
				action:FireServer("visibility", not mine.public)
			end)
		end
		addRow(nextIndex(), "Leave room", RED, function()
			note = nil
			action:FireServer("leave")
		end)
	end
end

stateEvent.OnClientEvent:Connect(function(reply)
	note = nil
	parse(reply)
	if anyBoxFocused() then return end -- (the list is built again on the next change)
	render()
end)

open.MouseButton1Click:Connect(function()
	panel.Visible = not panel.Visible
	if panel.Visible then
		action:FireServer("list")
		render()
	end
end)
-- The game's Teleports panel slides in over the same part of the screen (its button's script moves it from X 1.2 to 0.891):
-- while it is out this panel stands to the left of it, so both can be used.
local function placePanel()
	-- (it follows the Teleports panel's slide, so it moves aside and back smoothly)
	local out = math.clamp((1.2 - teleportPanel.Position.X.Scale) / (1.2 - 0.891), 0, 1)
	panel.Position = UDim2.new(0.885 + (0.64 - 0.885) * out, 0, 0.795 - 34 / 720, 0)
end
teleportPanel:GetPropertyChangedSignal("Position"):Connect(placePanel)
placePanel()

-- Invites: the game's own sync notification, worded for a room.
-- The server holds this player in place after sending them somewhere; tell it once the floor there has loaded.
arriveEvent.OnClientEvent:Connect(function(position)
	task.spawn(function()
		local params = RaycastParams.new()
		params.FilterType = Enum.RaycastFilterType.Exclude
		params.FilterDescendantsInstances = { me.Character }
		local waited = 0
		while waited < 9 do
			local hit = workspace:Raycast(position + Vector3.new(0, 4, 0), Vector3.new(0, -40, 0), params)
			if hit and hit.Instance.CanCollide then break end
			task.wait(0.1)
			waited += 0.1
		end
		action:FireServer("ready")
	end)
end)

inviteEvent.OnClientEvent:Connect(function(id, ownerName, mapName, public, roomLabel, ownerId)
	-- (chat-safety: no invites from a player this one blocked)
	local blockedIds = me:GetAttribute("ReggieBlockedIds")
	if type(blockedIds) == "string" and ownerId and ("," .. blockedIds .. ","):find("," .. tostring(ownerId) .. ",", 1, true) then return end
	local syncUI = gui:FindFirstChild("SyncRequestUI")
	local handler = syncUI and syncUI:FindFirstChild("SyncRequestHandler")
	local template = handler and handler:FindFirstChild("SyncNotif")
	local stack = syncUI and syncUI:FindFirstChild("Frame")
	if not template or not stack then return end
	local n = template:Clone()
	stripScripts(n)
	n.Name = "RoomInvite" .. tostring(id)
	local who = n:FindFirstChild("PlayerName")
	if who then who.Value = tostring(ownerName) end
	local label = n:FindFirstChild("TextLabel")
	if label then label.Text = tostring(ownerName) .. " invites you: " .. tostring(roomLabel ~= nil and roomLabel ~= "" and roomLabel or mapName) end
	n.Visible = true
	n.Parent = stack
	local yes, no = n:FindFirstChild("Yes"), n:FindFirstChild("No")
	if yes then
		yes.MouseButton1Click:Connect(function()
			action:FireServer("accept", id)
			n:Destroy()
		end)
	end
	if no then
		no.MouseButton1Click:Connect(function()
			action:FireServer("deny", id)
			n:Destroy()
		end)
	end
	task.delay(120, function()
		if n.Parent then n:Destroy() end
	end)
end)

action:FireServer("list")
