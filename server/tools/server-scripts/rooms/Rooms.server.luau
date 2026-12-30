-- Rooms for GOATED(ECH): a player makes a room from one of the maps (not the Beach), and it is a copy of that map set
-- apart high above the world, so a few people can be in it alone together while everyone stays in the same game server.
-- A room is public (anyone sees it in the Rooms list and can join) or private (only invited players can come in).
-- Invites show as a notification like the sync one. Rooms are the game's own maps cloned from ReplicatedStorage.Maps,
-- so ServerScriptService.MapManager (one shared "current map") never touches them.
--
-- Talks to the client script tools/client-scripts/rooms-ui through ReplicatedStorage.ReggieRooms:
--   Action  (client -> server)  "create", map, public, name | "join", id, password | "leave" | "invite", userId | "accept", id
--                               | "deny", id | "visibility", public | "list"
--                               and the owner's: "kick", userId | "max", number | "password", text | "map", map
--   State   (server -> client)  one string, lines separated by "\n", fields by "\t":
--                               "maps\t<map>\t<map>..."  (what a room can be made from)
--                               "mine\t<id or 0>\t<owner 1/0>\t<map>\t<public 1/0>\t<room name>\t<most players>\t<password: the owner only>"  (the player's own room)
--                               "room\t<id>\t<owner name>\t<map>\t<public 1/0>\t<members>\t<room name>\t<most players>\t<has a password 1/0>"  (every public room, and the player's own)
--                               "note\t<text>"  (a one-line answer to what the player just asked)
--   Invite  (server -> client)  id, owner name, map, public, room name, owner user id
--
-- Prefs (client <-> server, ReggieRooms.Prefs): what a player keeps between visits, saved in the game's DataStore
--   "ReggiePlayerPrefs" under their user id: the players they muted and blocked in chat (user ids), their favorite and
--   recently used animations (names), their favorite morphs ("<folder>|<name>", tools/client-scripts/morph-favorites). Client -> server: "hello" (answered with "load", doc), "save", key, list,
--   "report", user id, reason. Server -> client: "load", doc | "note", text. Reports go to the DataStore "ReggieReports"
--   (the last 500) and the server log, as "[report] ...".
--
-- Chat: GOATED's own chat (CustomChat) sends everything to everyone, so who a player talks to is decided on each client
-- (tools/client-scripts/rooms-chat) from two attributes this script keeps on every Player: ReggieChatScope ("public", or
-- "room:<id>") and ReggieChatRoom (the room's name). Players in a room only hear that room; everyone on a public map (the
-- Beach and the others the Teleports menu goes to) hears the public chat. ReggieChatName mirrors the name a player
-- chose with /n, which is the name their chat messages carry.
--   Arrive  (server -> client)  where the player was just put; the client answers Action "ready" once the floor under it has
--                               streamed in (until then the player is held in place, so a room that is still arriving is not fallen through)
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local Workspace = game:GetService("Workspace")

-- The map templates are in ServerStorage (moved out of ReplicatedStorage so players' browsers do not hold 46,000 instances they never use);
-- a place that still has them in ReplicatedStorage works too.
local Maps = game:GetService("ServerStorage"):FindFirstChild("Maps") or RS:WaitForChild("Maps", 60)
local TeleportPoints = Workspace:WaitForChild("TeleportPoints", 60)
if not Maps or not TeleportPoints then return end
local TeleportEvent = RS:FindFirstChild("TeleportEvent") -- "FadeOut" / "FadeIn" for the black screen

-- ---- the maps taken from Storm Goat (11, tools/places/storm-maps-add.json) -----------------------------------------------------------
-- They sit in the Maps templates under their own names. Each is moved (once, here, before anyone can ask for it) to a free place of its
-- own, far from the game's other maps and from each other, so two of them loaded together never overlap; its teleport point is made
-- (a part named like the map in Workspace.TeleportPoints, which both MapManager and the rooms below look for). Rooms, the Teleports
-- panel (tools/client-scripts/extra-teleports reads the attribute) and the map dropdown of the room creator use them like the rest.
-- { name, how far the template is moved, where the player arrives (after the move) }
do
	local EXTRA = {
		{ "Basement", Vector3.new(15960, 0, 15334), Vector3.new(14981, 3, 14993) },
		{ "Mansion", Vector3.new(18887, 0, 15323), Vector3.new(18001, 134, 15005) },
		{ "Poolrooms", Vector3.new(19580, 0, 15589), Vector3.new(21245, 261, 15291) },
		{ "Lobby", Vector3.new(24093, 0, 14968), Vector3.new(23990, 63, 15012) },
		{ "Warhead", Vector3.new(25767, 0, 13552), Vector3.new(27027, 316, 14999) },
		{ "Casino", Vector3.new(29749, 0, 15208), Vector3.new(30022, 47, 15002) },
		{ "Beach Resort", Vector3.new(33980, 0, 14704), Vector3.new(33019, -124, 15008) },
		{ "Storm Club", Vector3.new(35775, 0, 14883), Vector3.new(35985, 62, 15019) },
		{ "Night Club", Vector3.new(38690, 0, 14580), Vector3.new(39009, 30, 14991) },
		{ "Night City", Vector3.new(41903, 0, 14037), Vector3.new(42025, -77, 14995) },
		{ "Jp Avenue", Vector3.new(44619, 0, 14045), Vector3.new(45007, -79, 15008) },
	}
	local added = {}
	for _, entry in ipairs(EXTRA) do
		local template = Maps:FindFirstChild(entry[1])
		if template and not TeleportPoints:FindFirstChild(entry[1]) then
			local ok, err = pcall(function() template:PivotTo(template:GetPivot() + entry[2]) end)
			if not ok then warn("[maps] could not move " .. entry[1] .. ": " .. tostring(err)) end
			local point = Instance.new("Part")
			point.Name = entry[1]
			point.Anchored, point.CanCollide, point.CanQuery, point.CanTouch = true, false, false, false
			point.Transparency = 1
			point.Size = Vector3.new(1, 1, 1)
			point.CFrame = CFrame.new(entry[3])
			point.Parent = TeleportPoints
			table.insert(added, entry[1])
		end
	end
	RS:SetAttribute("ReggieExtraMaps", table.concat(added, "|"))
	print("[maps] " .. #added .. " maps from Storm Goat ready")
end

local MAX_ROOMS = 6
local MAX_MEMBERS = 12 -- the most a room can be set to hold (the owner can pick less)
-- Room n's spawn is at ROOMS_FROM + n * SLOT_HEIGHT, whatever height its map has: above every public map (the highest, CyberRoom, is at 5923)
-- and always SLOT_HEIGHT from the other rooms. (Until 2026-12-24 it was n * 2000 above its map's own place: room 1 of the Sauna was then 871
-- studs from the Beach, and everybody there counted as in it and got its chat.)
local ROOMS_FROM, SLOT_HEIGHT = 10000, 2000
local function roomOffset(mapName, slot)
	return Vector3.new(0, ROOMS_FROM + SLOT_HEIGHT * slot - TeleportPoints[mapName].Position.Y, 0)
end
local INVITE_SECONDS = 120
local EMPTY_SECONDS = 20 -- an empty room is taken down after this long
local FAR = 1000 -- studs from its spawn a member may go before they count as having left the room (the Beach reaches 670; rooms are 2000 apart)
local ASK_GAP = 0.4 -- seconds between two things one player may ask
local HOME = "Beach"
local DEBUG = false -- true: print what happens to each player sent somewhere
local function log(...) if DEBUG then print("[rooms]", ...) end end

local folder = RS:FindFirstChild("ReggieRooms") or Instance.new("Folder")
folder.Name = "ReggieRooms"
local function remote(name)
	local r = folder:FindFirstChild(name) or Instance.new("RemoteEvent")
	r.Name = name
	r.Parent = folder
	return r
end
local action, state, inviteEvent, arriveEvent, prefsEvent = remote("Action"), remote("State"), remote("Invite"), remote("Arrive"), remote("Prefs")
folder.Parent = RS
local roomMaps = Workspace:FindFirstChild("RoomMaps") or Instance.new("Folder")
roomMaps.Name = "RoomMaps"
roomMaps.Parent = Workspace

local rooms = {} -- id -> room
local roomOf = setmetatable({}, { __mode = "k" }) -- player -> room
local invites = {} -- user id -> { [room id] = time it runs out }
local slotUsed = {}
local lastAsk = setmetatable({}, { __mode = "k" })
local nextId = 1
local ready = setmetatable({}, { __mode = "k" }) -- player -> true once their client has the floor
local trip = setmetatable({}, { __mode = "k" }) -- player -> number of the trip they are on
local moving = setmetatable({}, { __mode = "k" }) -- player -> the time up to which they are being sent somewhere (not "gone" until then)
local READY_SECONDS = 10 -- the most a player is held while their client loads the place they were sent to

-- The maps a room can be made from: every one with a teleport point but the Beach.
local function mapAllowed(name)
	return type(name) == "string" and name ~= HOME and Maps:FindFirstChild(name) ~= nil and TeleportPoints:FindFirstChild(name) ~= nil
end
local function mapNames()
	local names = {}
	for _, m in ipairs(Maps:GetChildren()) do
		if mapAllowed(m.Name) then table.insert(names, m.Name) end
	end
	table.sort(names)
	return names
end

local function members(room)
	local n = 0
	for _ in pairs(room.members) do n += 1 end
	return n
end

-- A room's name as it goes into chat lines (rich text, with a few markdown marks): letters, digits, spaces and a few
-- marks, at most 24 characters. Empty gives "<owner>'s room".
local NAME_MAX = 24
local function cleanName(raw, owner)
	local name = type(raw) == "string" and raw or ""
	name = name:gsub("[^%w _%-%.,!%?'%(%)#@:%+]", ""):gsub("%s+", " ")
	name = name:match("^%s*(.-)%s*$") or ""
	if #name > NAME_MAX then name = name:sub(1, NAME_MAX):match("^(.-)%s*$") end
	if name == "" then name = owner.Name .. "'s room" end
	return name
end

-- ---- telling the clients ---------------------------------------------------------------------------------------

local function describe(player, note)
	local lines = {}
	local mine = roomOf[player]
	table.insert(lines, "maps\t" .. table.concat(mapNames(), "\t"))
	table.insert(lines, mine and string.format("mine\t%d\t%d\t%s\t%d\t%s\t%d\t%s", mine.id, mine.owner == player and 1 or 0, mine.map, mine.public and 1 or 0, mine.name, mine.max, mine.owner == player and (mine.password or "") or "") or "mine\t0\t0\t\t0\t\t0\t")
	local ids = {}
	for id in pairs(rooms) do table.insert(ids, id) end
	table.sort(ids)
	for _, id in ipairs(ids) do
		local room = rooms[id]
		if room.public or room == mine then
			table.insert(lines, string.format("room\t%d\t%s\t%s\t%d\t%d\t%s\t%d\t%d", room.id, room.owner.Name, room.map, room.public and 1 or 0, members(room), room.name, room.max, room.password and 1 or 0))
		end
	end
	if note then table.insert(lines, "note\t" .. note) end
	return table.concat(lines, "\n")
end
local function push(player, note)
	if player and player.Parent then state:FireClient(player, describe(player, note)) end
end
local function pushAll()
	for _, p in ipairs(Players:GetPlayers()) do push(p) end
end

-- ---- moving players ---------------------------------------------------------------------------------------------

-- Puts the player at cf behind the black fade. A room's geometry streams in while they are held in place, so with
-- waitForFloor they are let go once their client says there is a floor under them. A later trip of the same player
-- takes over from an earlier one that is still going.
local function sendTo(player, cf, waitForFloor)
	local char = player.Character
	local root = char and char:FindFirstChild("HumanoidRootPart")
	local humanoid = char and char:FindFirstChildOfClass("Humanoid")
	if not root then return false end
	local mine = (trip[player] or 0) + 1
	trip[player] = mine
	moving[player] = os.clock() + 0.6 + READY_SECONDS + 2
	if TeleportEvent then TeleportEvent:FireClient(player, "FadeOut") end
	task.wait(0.6)
	if not root.Parent or trip[player] ~= mine then return false end
	if humanoid then humanoid.Sit = false end
	root.Anchored = true
	root.AssemblyLinearVelocity = Vector3.zero
	root.AssemblyAngularVelocity = Vector3.zero
	root.CFrame = cf
	local held = 0
	if waitForFloor then
		ready[player] = nil
		log(player.Name, "put at", cf.Position)
		arriveEvent:FireClient(player, cf.Position)
		while not ready[player] and held < READY_SECONDS and root.Parent and trip[player] == mine do
			task.wait(0.1)
			held += 0.1
		end
		log(player.Name, "released after", held, "s, ready:", ready[player] == true)
	end
	if trip[player] ~= mine then return false end
	task.wait(0.2)
	if trip[player] ~= mine then return false end
	root.Anchored = false
	moving[player] = os.clock() + 2 -- a moment for the player's own position to catch up
	if TeleportEvent then TeleportEvent:FireClient(player, "FadeIn") end
	return true
end

local function goHome(player)
	local home = TeleportPoints:FindFirstChild(HOME)
	if home and player.Parent then sendTo(player, home.CFrame, false) end
end

-- ---- rooms ---------------------------------------------------------------------------------------------------------

local function takeDown(room)
	log("room", room.id, "taken down")
	rooms[room.id] = nil
	slotUsed[room.slot] = nil
	if room.model then room.model:Destroy() end
	for _, perUser in pairs(invites) do perUser[room.id] = nil end
end

-- Who is in a room, on its map: a StringValue "ReggieMembers" = ",<user id>,...," (native/replication world.rs room_allows). A
-- phone's connection only gets the room maps its player is in; a map without the list goes to no phone. `later` (seconds): when
-- someone leaves, their phone keeps the map until they have been moved out.
local function tagMembers(room, later)
	local function write()
		local model = room.model
		if not (model and model.Parent) then return end
		local ids = {}
		for p in pairs(room.members) do table.insert(ids, tostring(p.UserId)) end
		local text = "," .. table.concat(ids, ",") .. ","
		local tag = model:FindFirstChild("ReggieMembers")
		if not tag then
			tag = Instance.new("StringValue")
			tag.Name = "ReggieMembers"
			tag.Value = text
			tag.Parent = model
		elseif tag.Value ~= text then
			tag.Value = text
		end
	end
	if later then task.delay(later, write) else write() end
end

-- Removes the player from their room (does not move them). The room goes when it is empty for long enough.
-- ServerStorage.ReggieRoomLeft (BindableEvent): fired with the player who left a room, for tools/server-scripts/morph-persist (morphs off on room exit).
local roomLeft = game:GetService("ServerStorage"):FindFirstChild("ReggieRoomLeft") or Instance.new("BindableEvent")
roomLeft.Name = "ReggieRoomLeft"
roomLeft.Parent = game:GetService("ServerStorage")

local function leave(player, silent)
	local room = roomOf[player]
	if not room then return end
	roomOf[player] = nil
	if not silent and player.Parent then roomLeft:Fire(player) end
	room.members[player] = nil
	tagMembers(room, 2)
	if members(room) == 0 then
		room.emptySince = os.clock()
	elseif room.owner == player then
		for p in pairs(room.members) do room.owner = p break end -- the next one in becomes its owner
	end
end

-- Who this player's chat reaches and hears (see the top): set from where they are, after every change of room.
local function syncScope(player)
	if not player.Parent then return end
	local room = roomOf[player]
	player:SetAttribute("ReggieChatRoom", room and room.name or "") -- (first: the client reads it when the scope changes)
	player:SetAttribute("ReggieChatScope", room and ("room:" .. room.id) or "public")
end

local function enter(player, room)
	leave(player)
	room.members[player] = true
	room.emptySince = nil
	roomOf[player] = room
	tagMembers(room)
	syncScope(player)
	if invites[player.UserId] then invites[player.UserId][room.id] = nil end
	task.spawn(function()
		sendTo(player, room.spawn, true)
		push(player)
	end)
	pushAll()
end

local function create(player, mapName, public, name)
	if not mapAllowed(mapName) then return "That map can't be a room." end
	local count = 0
	for _ in pairs(rooms) do count += 1 end
	if count >= MAX_ROOMS then return "All " .. MAX_ROOMS .. " rooms are taken, try again in a bit." end
	local slot = 1
	while slotUsed[slot] do slot += 1 end
	slotUsed[slot] = true
	local template = Maps[mapName]
	local offset = roomOffset(mapName, slot)
	local clone = template:Clone()
	local id = nextId
	nextId += 1
	clone.Name = "Room" .. id .. "_" .. mapName
	clone:PivotTo(clone:GetPivot() + offset)
	clone.Parent = roomMaps
	local room = { id = id, owner = player, map = mapName, name = cleanName(name, player), public = public == true, members = {}, slot = slot, model = clone, spawn = TeleportPoints[mapName].CFrame + offset, max = MAX_MEMBERS, password = nil, banned = {}, guests = setmetatable({}, { __mode = "k" }) }
	rooms[id] = room
	enter(player, room)
	return nil
end

local function invited(player, room)
	local mine = invites[player.UserId]
	return mine ~= nil and mine[room.id] ~= nil and mine[room.id] > os.clock()
end

-- viaInvite: the player is answering an invite (it is what lets them past a password); password: what they typed.
local function join(player, id, password, viaInvite)
	local room = rooms[id]
	if not room then return "That room is gone." end
	if roomOf[player] == room then return nil end
	local asked = invited(player, room)
	if room.banned[player.UserId] and not asked then return "You were kicked from that room." end
	if not (room.public or room.owner == player or asked) then return "That room is private: ask its owner to invite you." end
	if room.password and room.owner ~= player and not asked and password ~= room.password then
		return password == nil and "That room has a password." or "Wrong password."
	end
	if members(room) >= room.max then return "That room is full." end
	room.banned[player.UserId] = nil
	enter(player, room)
	return nil
end

-- ---- what the owner can do ----------------------------------------------------------------------------------------

local function ownedBy(player)
	local room = roomOf[player]
	if room and room.owner == player then return room end
	return nil
end

local function kick(owner, userId)
	local room = ownedBy(owner)
	if not room then return "Only the room's owner can do that." end
	local target = Players:GetPlayerByUserId(userId)
	if not target or target == owner or roomOf[target] ~= room then return "That player isn't in your room." end
	room.banned[userId] = true
	if invites[userId] then invites[userId][room.id] = nil end
	leave(target)
	syncScope(target)
	task.spawn(function()
		goHome(target)
		push(target, 'You were kicked from "' .. room.name .. '".')
	end)
	pushAll()
	return "Kicked " .. target.Name .. "."
end

local function setMax(owner, n)
	local room = ownedBy(owner)
	if not room then return "Only the room's owner can do that." end
	n = math.floor(tonumber(n) or 0)
	if n < 2 or n > MAX_MEMBERS then return "A room holds 2 to " .. MAX_MEMBERS .. " players." end
	if n < members(room) then return "There are " .. members(room) .. " players in the room already." end
	room.max = n
	pushAll()
	return "Up to " .. n .. " players."
end

local PASSWORD_MAX = 16
local function setPassword(owner, text)
	local room = ownedBy(owner)
	if not room then return "Only the room's owner can do that." end
	local word = type(text) == "string" and text:gsub("[^%w_%-%.!@#]", ""):sub(1, PASSWORD_MAX) or ""
	room.password = word ~= "" and word or nil
	pushAll()
	return room.password and "Password set." or "Password removed."
end

-- A room becomes another map: the new one is built where the room is, everybody in it is moved, then the old one goes.
local function changeMap(owner, mapName)
	local room = ownedBy(owner)
	if not room then return "Only the room's owner can do that." end
	if not mapAllowed(mapName) then return "That map can't be a room." end
	if mapName == room.map then return "The room is already " .. mapName .. "." end
	local old = room.model
	local offset = roomOffset(mapName, room.slot)
	local clone = Maps[mapName]:Clone()
	clone.Name = "Room" .. room.id .. "_" .. mapName
	clone:PivotTo(clone:GetPivot() + offset)
	clone.Parent = roomMaps
	room.map, room.model, room.spawn = mapName, clone, TeleportPoints[mapName].CFrame + offset
	tagMembers(room)
	local going = 0
	for p in pairs(room.members) do
		going += 1
		task.spawn(function()
			sendTo(p, room.spawn, true)
			going -= 1
		end)
	end
	task.spawn(function()
		local waited = 0
		while going > 0 and waited < 20 do task.wait(0.5) waited += 0.5 end
		if old then old:Destroy() end
	end)
	pushAll()
	return "The room is now " .. mapName .. "."
end

local function inviteTo(owner, userId)
	local room = roomOf[owner]
	if not room or room.owner ~= owner then return "Only the room's owner can invite." end
	local target = Players:GetPlayerByUserId(userId)
	if not target or target == owner then return "That player isn't here." end
	if roomOf[target] == room then return target.Name .. " is already in your room." end
	invites[userId] = invites[userId] or {}
	invites[userId][room.id] = os.clock() + INVITE_SECONDS
	room.banned[userId] = nil -- (inviting someone who was kicked lets them back)
	inviteEvent:FireClient(target, room.id, owner.Name, room.map, room.public, room.name, owner.UserId)
	return "Invited " .. target.Name .. "."
end

action.OnServerEvent:Connect(function(player, op, a, b, c)
	if type(op) ~= "string" then return end
	if op == "ready" then
		ready[player] = true
		return
	end
	local now = os.clock()
	if lastAsk[player] and now - lastAsk[player] < ASK_GAP then return end
	lastAsk[player] = now
	local note
	if op == "create" then
		note = create(player, a, b == true, c)
	elseif op == "join" and type(a) == "number" then
		note = join(player, a, type(b) == "string" and b or nil)
	elseif op == "accept" and type(a) == "number" then
		note = join(player, a, nil, true)
	elseif op == "kick" and type(a) == "number" then
		note = kick(player, a)
	elseif op == "max" then
		note = setMax(player, a)
	elseif op == "password" then
		note = setPassword(player, a)
	elseif op == "map" then
		note = changeMap(player, a)
	elseif op == "deny" and type(a) == "number" then
		if invites[player.UserId] then invites[player.UserId][a] = nil end
	elseif op == "leave" then
		if roomOf[player] then
			leave(player)
			syncScope(player)
			task.spawn(function()
				goHome(player)
				push(player)
			end)
			pushAll()
		end
	elseif op == "invite" and type(a) == "number" then
		note = inviteTo(player, a)
	elseif op == "visibility" then
		local room = roomOf[player]
		if room and room.owner == player then
			room.public = (a == true)
			pushAll()
		else
			note = "Only the room's owner can change that."
		end
	elseif op == "list" then
		-- nothing to change: the answer below is the list
	else
		return
	end
	push(player, note)
end)

Players.PlayerRemoving:Connect(function(player)
	leave(player, true)
	invites[player.UserId] = nil
	pushAll()
end)
local function watch(player)
	-- A new character (the player died or reset) is put back on the Beach by the map manager: they have left the room.
	player.CharacterAdded:Connect(function()
		if roomOf[player] then
			log(player.Name, "has a new character: out of the room")
			task.defer(function()
				leave(player)
				syncScope(player)
				pushAll()
			end)
		end
	end)
	push(player)
end
for _, p in ipairs(Players:GetPlayers()) do watch(p) end
Players.PlayerAdded:Connect(watch)

-- The name a player picked with /n is what their chat lines carry; keep it where every client can read it.
task.spawn(function()
	local nameEvent = RS:WaitForChild("NameChangeEvent", 120)
	if not nameEvent then return end
	nameEvent.OnServerEvent:Connect(function(player, newName)
		if type(newName) == "string" then player:SetAttribute("ReggieChatName", newName) end
	end)
end)

-- ---- what players keep (mutes, blocks, favorite animations) and reports --------------------------------------------------

local DataStoreService = game:GetService("DataStoreService")
local okStore, prefsStore = pcall(function() return DataStoreService:GetDataStore("ReggiePlayerPrefs") end)
local okReports, reportStore = pcall(function() return DataStoreService:GetDataStore("ReggieReports") end)
local PREF_KEYS = { muted = "number", blocked = "number", favorites = "string", recent = "string", morphs = "string", settings = "string" } -- settings: "key=value" lines (tools/client-scripts/settings-store; the Collide button is kept here too)
local PREF_MAX = 300 -- items per list
local docs = {} -- user id -> the player's saved document { muted = {...}, ... }
local dirty = {} -- user id -> true while a change hasn't been saved
local lastReport = setmetatable({}, { __mode = "k" })
local reportsSent = setmetatable({}, { __mode = "k" })

local function cleanList(list, kind)
	local out, seen = {}, {}
	if type(list) ~= "table" then return out end
	for _, v in ipairs(list) do
		if #out >= PREF_MAX then break end
		if kind == "number" and type(v) == "number" and v == math.floor(v) and v > 0 and not seen[v] then
			seen[v] = true
			table.insert(out, v)
		elseif kind == "string" and type(v) == "string" and #v > 0 and #v <= 80 and not seen[v] then
			seen[v] = true
			table.insert(out, v)
		end
	end
	return out
end

local function savePrefs(userId)
	if not okStore or not dirty[userId] or not docs[userId] then return end
	dirty[userId] = nil
	local ok, err = pcall(function() prefsStore:SetAsync(tostring(userId), docs[userId]) end)
	if not ok then log("could not save", userId, err) end
end

local function settingOf(doc, key)
	for _, line in ipairs(doc.settings or {}) do
		local k, v = tostring(line):match("^([^=]+)=(.*)$")
		if k == key then return v end
	end
end
local function setSettingOf(doc, key, value)
	local out, done = {}, false
	for _, line in ipairs(doc.settings or {}) do
		local k = tostring(line):match("^([^=]+)=")
		if k == key then
			table.insert(out, key .. "=" .. tostring(value))
			done = true
		else
			table.insert(out, line)
		end
	end
	if not done then table.insert(out, key .. "=" .. tostring(value)) end
	doc.settings = out
end

local function loadPrefs(player)
	local doc
	if okStore then
		local ok, got = pcall(function() return prefsStore:GetAsync(tostring(player.UserId)) end)
		if ok and type(got) == "table" then doc = got end
	end
	doc = doc or {}
	for key, kind in pairs(PREF_KEYS) do doc[key] = cleanList(doc[key], kind) end
	docs[player.UserId] = doc
	-- Collide: off stays off between visits (the button flips the attribute below).
	if settingOf(doc, "collide_off") == "true" then player:SetAttribute("ReggieNoCollide", true) end
	return doc
end

-- (every player's document is read when they arrive: a saved Collide: Off must not wait for some client script to say hello)
Players.PlayerAdded:Connect(function(player) task.spawn(function() if not docs[player.UserId] then loadPrefs(player) end end) end)
for _, player in ipairs(Players:GetPlayers()) do task.spawn(function() if not docs[player.UserId] then loadPrefs(player) end end) end

prefsEvent.OnServerEvent:Connect(function(player, op, a, b)
	if op == "hello" then
		local doc = docs[player.UserId] or loadPrefs(player)
		prefsEvent:FireClient(player, "load", doc)
	elseif op == "save" and type(a) == "string" and PREF_KEYS[a] then
		local doc = docs[player.UserId] or loadPrefs(player)
		doc[a] = cleanList(b, PREF_KEYS[a])
		dirty[player.UserId] = true
	elseif op == "report" and type(a) == "number" then
		local now = os.clock()
		if lastReport[player] and now - lastReport[player] < 5 then
			prefsEvent:FireClient(player, "note", "Wait a few seconds between reports.")
			return
		end
		if (reportsSent[player] or 0) >= 20 then
			prefsEvent:FireClient(player, "note", "You have sent a lot of reports this visit: that is all for now.")
			return
		end
		local target = Players:GetPlayerByUserId(a)
		if not target or target == player then
			prefsEvent:FireClient(player, "note", "That player isn't here.")
			return
		end
		lastReport[player] = now
		reportsSent[player] = (reportsSent[player] or 0) + 1
		local reason = type(b) == "string" and b:gsub("[%c]", " "):sub(1, 140) or ""
		local entry = { at = os.time(), from = player.UserId, fromName = player.Name, about = target.UserId, aboutName = target.Name, reason = reason, room = roomOf[target] and roomOf[target].name or "" }
		print(string.format("[report] %s (%d) reported %s (%d): %s", player.Name, player.UserId, target.Name, target.UserId, reason))
		if okReports then
			task.spawn(function()
				pcall(function()
					reportStore:UpdateAsync("all", function(old)
						local list = type(old) == "table" and old or {}
						table.insert(list, entry)
						while #list > 500 do table.remove(list, 1) end
						return list
					end)
				end)
			end)
		end
		prefsEvent:FireClient(player, "note", "Report sent: " .. target.Name .. ".")
	end
end)

task.spawn(function() -- save what changed (a few seconds after it did)
	while true do
		task.wait(5)
		for userId in pairs(dirty) do savePrefs(userId) end
	end
end)
Players.PlayerRemoving:Connect(function(player)
	savePrefs(player.UserId)
	docs[player.UserId] = nil
end)

-- Housekeeping (every second): members who have gone elsewhere, empty rooms, old invites.
task.spawn(function()
	while true do
		task.wait(1)
		local changed = false
		for _, room in pairs(rooms) do
			for p in pairs(room.members) do
				local root = p.Character and p.Character:FindFirstChild("HumanoidRootPart")
				if not p.Parent then
					leave(p)
					changed = true
				elseif root and not root.Anchored and not (moving[p] and moving[p] > os.clock()) and (root.Position - room.spawn.Position).Magnitude > FAR then
					log(p.Name, "counted as gone:", (root.Position - room.spawn.Position).Magnitude, "studs from the room's spawn, at", root.Position)
					leave(p) -- teleported out some other way (the Teleports menu)
					syncScope(p)
					changed = true
				end
			end
			-- Someone who is in the room without having joined it (an animation's seat brings a synced player along from another map) is a
			-- member too: the room was taken down under them once the others had left, and a phone was never sent its map.
			for _, p in ipairs(Players:GetPlayers()) do
				if not roomOf[p] and not room.banned[p.UserId] and not (moving[p] and moving[p] > os.clock()) then
					local root = p.Character and p.Character:FindFirstChild("HumanoidRootPart")
					if root and (root.Position - room.spawn.Position).Magnitude < FAR then
						local since = room.guests[p]
						if not since then
							room.guests[p] = os.clock()
						elseif os.clock() - since > 2 then
							room.guests[p] = nil
							room.members[p] = true
							room.emptySince = nil
							roomOf[p] = room
							tagMembers(room)
							syncScope(p)
							changed = true
						end
					else
						room.guests[p] = nil
					end
				else
					room.guests[p] = nil
				end
			end
			if members(room) == 0 and next(room.guests) == nil and room.emptySince and os.clock() - room.emptySince > EMPTY_SECONDS then
				takeDown(room)
				changed = true
			end
		end
		for _, perUser in pairs(invites) do
			for id, runsOut in pairs(perUser) do
				if runsOut < os.clock() then perUser[id] = nil end
			end
		end
		if changed then pushAll() end
	end
end)

-- ---- the Collide button (StarterGui.Settings.Collide -> ReplicatedStorage.ToggleCollideRemote) ---------------------------
-- The game's own handler (ServerScriptService.CollisionHandler) flips CanCollide on six parts of the player's character, which
-- does nothing that lasts (the Humanoid puts Torso and Head back, HumanoidRootPart is never touched). Here the button turns the
-- player's collisions with other players off and on: the attribute ReggieNoCollide, which every player's client script
-- (tools/client-scripts/collide-toggle) applies to the characters it simulates against.
task.spawn(function()
	local remote = RS:WaitForChild("ToggleCollideRemote", 120)
	if not (remote and remote:IsA("RemoteEvent")) then return end
	local last = setmetatable({}, { __mode = "k" })
	remote.OnServerEvent:Connect(function(player)
		local now = os.clock()
		if last[player] and now - last[player] < 0.4 then return end -- a double tap counts once
		last[player] = now
		player:SetAttribute("ReggieNoCollide", not player:GetAttribute("ReggieNoCollide"))
		local doc = docs[player.UserId] or loadPrefs(player)
		setSettingOf(doc, "collide_off", player:GetAttribute("ReggieNoCollide") == true)
		dirty[player.UserId] = true
	end)
end)

-- ---- Free use (the sync requests of a player who has it on) ---------------------------------------------------------------
-- A player with the attribute ReggieFreeUse (the account's "Free use" setting on the site, set when they join and only for a
-- verified adult: this is GOATED(ECH), an 18+ game) accepts a sync request at once. The game's own handler (ServerHandler,
-- SyncEvents.SendRequest) asks the other player's client with a notification; here the same two tokens that its SyncPlayer
-- handler makes when a request is accepted (PlayerGui.Syncs, IsRequester) are made straight away, and the free-use player's
-- client (tools/client-scripts/free-use) is told with ReggieFreeUse.Notice so it hides the game's question and shows a
-- notification instead, "<name> is using you", with a KICK button (SyncEvents.RemoveSync, the game's own un-sync).
-- One at a time, with a line: while a free-use player is in a sync, another request is not taken at once but kept in order
-- (the asker is told "you are in line", #n); when the free-use player is free again (kicked, un-synced, the partner left or
-- died) the first of them whose request still stands is accepted, without asking again. A player the free-use player has
-- blocked or kicked recently is not put in line.
-- Not accepted at once: a player the free-use player has blocked (their ReggiePlayerPrefs list), and one they kicked in the
-- last KICK_SECONDS; those get the game's normal question, which the free-use player can answer or leave.
--   Notice  (server -> client)  "using", name | "ended", name | "declined", name (a request that was not taken: drop the game's question)
--                               | "busy", name, "them" or "you" (to the asker: that player, or the asker, is already in a sync)
--                               | "queued", name, place (to the asker: in line for that player, at that place) | "accepted", name (to the asker: it is their turn, the sync is made)
local freeFolder = RS:FindFirstChild("ReggieFreeUse") or Instance.new("Folder")
freeFolder.Name = "ReggieFreeUse"
local freeNotice = freeFolder:FindFirstChild("Notice") or Instance.new("RemoteEvent")
freeNotice.Name = "Notice"
freeNotice.Parent = freeFolder
-- Kick (client -> server, the KICK button): the other player; both players are told to stop their animation (Notice "stop").
local freeKick = freeFolder:FindFirstChild("Kick") or Instance.new("RemoteEvent")
freeKick.Name = "Kick"
freeKick.Parent = freeFolder
freeFolder.Parent = RS

task.spawn(function()
	local syncEvents = RS:WaitForChild("SyncEvents", 120)
	if not syncEvents then return end
	local sendRequest, removeSync = syncEvents:WaitForChild("SendRequest", 60), syncEvents:WaitForChild("RemoveSync", 60)
	if not (sendRequest and removeSync) then return end
	local KICK_SECONDS = 300
	-- (keyed by user id: an Instance is a short-lived proxy in this runtime, and a table that holds it weakly loses it)
	local used = {} -- free-use player's user id -> { requester's user id -> true }: the syncs made here and still on
	local kicked = {} -- free-use player's user id -> { requester's user id -> os.clock() when the kick wears off }
	local line = {} -- free-use player's user id -> { { id = requester's user id, at = os.clock() } ... } in the order they asked
	local LINE_MAX, LINE_SECONDS = 8, 600

	local function syncsOf(player)
		local playerGui = player:FindFirstChild("PlayerGui")
		return playerGui and playerGui:FindFirstChild("Syncs")
	end
	local function alive(player)
		local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
		return humanoid ~= nil and humanoid.Health > 0
	end
	local function blocked(owner, other)
		local doc = docs[owner.UserId] or loadPrefs(owner)
		for _, id in ipairs(doc.blocked or {}) do
			if id == other.UserId then return true end
		end
		return false
	end
	-- One side of a sync, as the game's SyncPlayer handler makes it (gone when that player dies).
	local function token(parent, name, owner, isRequester)
		local t = Instance.new("ObjectValue")
		t.Name = name
		t:SetAttribute("IsRequester", isRequester)
		t.Parent = parent
		local humanoid = owner.Character and owner.Character:FindFirstChildOfClass("Humanoid")
		if humanoid then humanoid.Died:Once(function() t:Destroy() end) end
	end

	-- The sync is made: the same two tokens the game's SyncPlayer handler makes when a request is accepted.
	local function accept(target, sender)
		local mine, theirs = syncsOf(target), syncsOf(sender)
		if not mine or not theirs then return false end
		token(mine, sender.Name, sender, true) -- the free-use player's list: the partner asked
		token(theirs, target.Name, target, false)
		used[target.UserId] = used[target.UserId] or {}
		used[target.UserId][sender.UserId] = true
		freeNotice:FireClient(target, "using", sender.Name)
		return true
	end
	local function refused(target, sender)
		local wearsOff = kicked[target.UserId] and kicked[target.UserId][sender.UserId]
		return (wearsOff ~= nil and wearsOff > os.clock()) or blocked(target, sender)
	end
	local function place(target, sender)
		for i, entry in ipairs(line[target.UserId] or {}) do
			if entry.id == sender.UserId then return i end
		end
	end

	sendRequest.OnServerEvent:Connect(function(sender, target)
		if typeof(target) ~= "Instance" or not target:IsA("Player") or target == sender then return end
		-- A request across the age gap (one under 18, more than 2 years apart: tools/server-scripts/age-gap) is never taken, free use
		-- or not; the asker is told. (The flag is made there; the game's own question is stopped by the place patch.)
		local ageA, ageB = sender:GetAttribute("ReggieAge"), target:GetAttribute("ReggieAge")
		if type(ageA) == "number" and type(ageB) == "number" and math.min(ageA, ageB) < 18 and math.abs(ageA - ageB) > 2 then
			freeNotice:FireClient(sender, "agegap", target.Name)
			return
		end
		if target:GetAttribute("ReggieFreeUse") ~= true then return end
		if not (alive(sender) and alive(target)) then return end
		local mine, theirs = syncsOf(target), syncsOf(sender)
		if not mine or not theirs then return end
		-- A free-use player who is with someone: the request goes into the line (the game's question for it is dropped on
		-- their screen, "declined"); a requester who is in a sync already is told so and not put in line.
		if #mine:GetChildren() > 0 or #theirs:GetChildren() > 0 then
			freeNotice:FireClient(target, "declined", sender.Name)
			if mine:FindFirstChild(sender.Name) then return end -- (already together: the click was just a repeat)
			if #theirs:GetChildren() > 0 then
				freeNotice:FireClient(sender, "busy", target.Name, "you")
				return
			end
			if refused(target, sender) then return end
			local waiting = line[target.UserId] or {}
			line[target.UserId] = waiting
			local at = place(target, sender)
			if not at then
				if #waiting >= LINE_MAX then
					freeNotice:FireClient(sender, "busy", target.Name, "them")
					return
				end
				table.insert(waiting, { id = sender.UserId, at = os.clock() })
				at = #waiting
			end
			freeNotice:FireClient(sender, "queued", target.Name, at)
			return
		end
		if refused(target, sender) then return end
		accept(target, sender)
	end)

	-- The line moves when the free-use player is free (not in a sync), whatever ended the last one: the first request in it that
	-- still stands is accepted.
	task.spawn(function()
		while true do
			task.wait(1)
			for targetId, waiting in pairs(line) do
				local target = Players:GetPlayerByUserId(targetId)
				if not target or #waiting == 0 then
					line[targetId] = nil
				else
					local mine = syncsOf(target)
					if mine and #mine:GetChildren() == 0 and alive(target) then
						while #waiting > 0 do
							local entry = table.remove(waiting, 1)
							local sender = Players:GetPlayerByUserId(entry.id)
							local theirs = sender and syncsOf(sender)
							if sender and theirs and os.clock() - entry.at < LINE_SECONDS and alive(sender) and #theirs:GetChildren() == 0
								and not refused(target, sender) and accept(target, sender) then
								freeNotice:FireClient(sender, "accepted", target.Name)
								break
							end
						end
					end
				end
			end
		end
	end)

	-- KICK: the animation stops for both (each client does it for its own character, as the game's Stop button does). Only for a sync
	-- this free-use player is in, with that player.
	freeKick.OnServerEvent:Connect(function(sender, target)
		if typeof(target) ~= "Instance" or not target:IsA("Player") or target == sender then return end
		if sender:GetAttribute("ReggieFreeUse") ~= true then return end
		local mine = syncsOf(sender)
		if not (mine and mine:FindFirstChild(target.Name)) then return end
		freeNotice:FireClient(sender, "stop")
		freeNotice:FireClient(target, "stop")
	end)

	removeSync.OnServerEvent:Connect(function(sender, target)
		if typeof(target) ~= "Instance" or not target:IsA("Player") then return end
		if used[sender.UserId] and used[sender.UserId][target.UserId] then
			-- The free-use player ended it (the KICK button, or Un-Sync in the game's menu): that player waits a while.
			used[sender.UserId][target.UserId] = nil
			kicked[sender.UserId] = kicked[sender.UserId] or {}
			kicked[sender.UserId][target.UserId] = os.clock() + KICK_SECONDS
			freeNotice:FireClient(sender, "ended", target.Name)
		elseif used[target.UserId] and used[target.UserId][sender.UserId] then
			used[target.UserId][sender.UserId] = nil
			freeNotice:FireClient(target, "ended", sender.Name)
		end
	end)
	Players.PlayerRemoving:Connect(function(player)
		used[player.UserId], kicked[player.UserId], line[player.UserId] = nil, nil, nil
		for _, list in pairs(used) do list[player.UserId] = nil end
		for _, waiting in pairs(line) do
			for i = #waiting, 1, -1 do
				if waiting[i].id == player.UserId then table.remove(waiting, i) end
			end
		end
	end)
end)

-- ---- Seat adjust (the dominant player's menu moves the seat both players sit on) --------------------------------------------
-- The game seats a sync (or a player and their bot) on one model, Workspace.SyncSeat_<requester> (BotSeat_<player>): the blue
-- seat for the one who asked (the dominant), the pink one for the other. Either of the two, sitting on it, may move it, and both
-- players, seated on it, go with it. The menu is tools/client-scripts/seat-adjust. A step is small, the whole move is kept
-- within MAX_FAR studs of where the seat started, and "reset" puts it back. When the animation is switched the game makes the
-- seats again where the dominant stands, so the new place is kept.
--   Adjust  (client -> server)  "move", Vector3 (a world direction, cut to MOVE_STEP) | "turn", degrees | "reset"
local seatFolder = RS:FindFirstChild("ReggieSeat") or Instance.new("Folder")
seatFolder.Name = "ReggieSeat"
local adjustEvent = seatFolder:FindFirstChild("Adjust") or Instance.new("RemoteEvent")
adjustEvent.Name = "Adjust"
adjustEvent.Parent = seatFolder
seatFolder.Parent = RS

do
	local MOVE_STEP, TURN_STEP = 2, 45 -- the most one request moves (studs) or turns (degrees)
	local MAX_FAR, MAX_HIGH = 20, 6 -- studs from where the seat started (along the ground, up or down)
	local GAP = 0.05 -- seconds between two requests of one player
	-- The seat's place is worked out from where it started, how far it was moved and how far it was turned, every time
	-- (never "from where it is now"): moving a model with PivotTo again and again, even to the place it is at, makes its
	-- parts drift apart in this runtime (the pink seat slid onto the blue one), so no error is ever carried over.
	-- (Kept by the seat's name and the player's user id: an Instance is a short-lived proxy here, and a table that holds it
	-- weakly loses it.)
	local states = {} -- seat model's name -> { home, offset, yaw, target, rel }
	local last = {} -- user id -> os.clock() of the player's last request
	Workspace.ChildRemoved:Connect(function(child) states[child.Name] = nil end)

	-- The sync / bot seat model the player sits on: the one who asked, or the one who was asked (the pink seat), either may move it.
	local function seatOf(player)
		local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
		local seat = humanoid and humanoid.SeatPart
		local model = seat and seat:FindFirstAncestorOfClass("Model")
		if model and model.Parent == Workspace and (model.Name:sub(1, 9) == "SyncSeat_" or model.Name:sub(1, 8) == "BotSeat_" or model.Name:sub(1, 11) == "AnchorSeat_") then return model end
	end
	-- Every part of the model with a key that stays the same (its path inside the model).
	local function partsOf(model)
		local out = {}
		for _, d in ipairs(model:GetDescendants()) do
			if d:IsA("BasePart") then
				local key, node = d.Name, d.Parent
				while node and node ~= model do
					key = node.Name .. "/" .. key
					node = node.Parent
				end
				table.insert(out, { key = key, part = d })
			end
		end
		return out
	end
	local function stateOf(model)
		local st = states[model.Name]
		if not st then
			local home = model:GetPivot()
			st = { home = home, offset = Vector3.new(0, 0, 0), yaw = 0, target = home, rel = {}, seats = {} }
			states[model.Name] = st
		end
		return st
	end
	-- The seat a part belongs to (the first part of its key, when that is a seat of the model: "blueseat", "pinkseat", "blueseat2" ...).
	local function groupOf(key)
		local first = key:match("^([^/]+)")
		return first and first:lower():match("seat%d*$") and first or nil
	end
	-- Every part goes to the seat's new pose, keeping its own place in the seat (a part the seat's script adds later, the
	-- hidden "extra" seats, gets its place in the pose the seat has when it is first seen). A seat moved on its own (st.seats[name]) is
	-- then moved and turned about its own place.
	local function apply(model, st)
		local target = CFrame.new(st.home.Position + st.offset) * CFrame.Angles(0, st.yaw, 0) * st.home.Rotation
		local items = partsOf(model)
		for _, item in ipairs(items) do
			if not st.rel[item.key] then st.rel[item.key] = st.target:ToObjectSpace(item.part.CFrame) end
		end
		for _, item in ipairs(items) do
			local cf = target * st.rel[item.key]
			local group = groupOf(item.key)
			local own = group and st.seats[group]
			if own and st.rel[group] then
				local pivot = (target * st.rel[group]).Position
				cf = CFrame.new(pivot + own.offset) * CFrame.Angles(0, own.yaw, 0) * CFrame.new(-pivot) * cf
			end
			item.part.CFrame = cf
		end
		st.target = target
	end

	local SEAT_FAR, SEAT_HIGH = 6, 3 -- studs one seat may go from its place in the pair
	adjustEvent.OnServerEvent:Connect(function(player, kind, amount, which)
		local now = os.clock()
		if last[player.UserId] and now - last[player.UserId] < GAP then return end
		last[player.UserId] = now
		local model = seatOf(player)
		local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
		-- Only from the seat: someone sitting on one of its two seats.
		if not model or not humanoid or not humanoid.SeatPart or not humanoid.SeatPart:IsDescendantOf(model) then return end
		local st = stateOf(model)
		-- which: nil (the whole pair) or the name of one seat of the model ("blueseat", "pinkseat"), moved on its own
		local own
		if type(which) == "string" and which ~= "" then
			local seatPart = model:FindFirstChild(which)
			if not (seatPart and groupOf(which)) then return end
			own = st.seats[which] or { offset = Vector3.new(0, 0, 0), yaw = 0 }
			st.seats[which] = own
		end
		if kind == "move" then
			if typeof(amount) ~= "Vector3" or amount.X ~= amount.X or amount.Y ~= amount.Y or amount.Z ~= amount.Z then return end
			if amount.Magnitude > MOVE_STEP then amount = amount.Unit * MOVE_STEP end
			if own then
				local off = own.offset + amount
				local flat = Vector3.new(off.X, 0, off.Z)
				if flat.Magnitude > SEAT_FAR then flat = flat.Unit * SEAT_FAR end
				own.offset = Vector3.new(flat.X, math.clamp(off.Y, -SEAT_HIGH, SEAT_HIGH), flat.Z)
			else
				local off = st.offset + amount
				local flat = Vector3.new(off.X, 0, off.Z)
				if flat.Magnitude > MAX_FAR then flat = flat.Unit * MAX_FAR end
				st.offset = Vector3.new(flat.X, math.clamp(off.Y, -MAX_HIGH, MAX_HIGH), flat.Z)
			end
		elseif kind == "turn" then
			if type(amount) ~= "number" or amount ~= amount then return end
			if own then own.yaw += math.rad(math.clamp(amount, -TURN_STEP, TURN_STEP)) else st.yaw += math.rad(math.clamp(amount, -TURN_STEP, TURN_STEP)) end
		elseif kind == "reset" then
			st.offset, st.yaw, st.seats = Vector3.new(0, 0, 0), 0, {}
		else
			return
		end
		apply(model, st)
	end)
end

-- ---- Anchor seat (the Anchor button in the Animations tab) ---------------------------------------------------------------------
-- Anchor ON puts a seat (one seat of the sync seats' template, Workspace.AnchorSeat_<name>) under the player where they stand and sits
-- them on it, so a solo animation stays in place; Move seats (above) moves and turns it like a sync seat. OFF, jumping off, a sync
-- seat, a new character or leaving takes it away. The Player attribute ReggieAnchored says whether the player has one (the button
-- shows it: tools/client-scripts/menu-extras).
--   Anchor  (client -> server)  true | false
local anchorEvent = seatFolder:FindFirstChild("Anchor") or Instance.new("RemoteEvent")
anchorEvent.Name = "Anchor"
anchorEvent.Parent = seatFolder
do
	local template = game:GetService("ServerStorage"):FindFirstChild("SeatTemplate")
	local ANCHOR_Y = -2 -- (where the sync seats go under the player, tools/server-scripts/anim-groups SEAT_Y_OFFSET)
	local lastAnchor = {}
	local function nameOf(player) return "AnchorSeat_" .. player.Name end
	local function remove(player)
		local model = Workspace:FindFirstChild(nameOf(player))
		if model then model:Destroy() end
		if player.Parent then player:SetAttribute("ReggieAnchored", false) end
	end
	local function build(player, root)
		local model
		if template then
			model = template:Clone()
			local pink = model:FindFirstChild("pinkseat")
			if pink then pink:Destroy() end
		else
			model = Instance.new("Model")
			local s = Instance.new("Seat")
			s.Name = "blueseat"
			s.Anchored = true
			s.Size = Vector3.new(2, 1, 1)
			s.Transparency = 1
			s.Parent = model
		end
		model.Name = nameOf(player)
		local seat = model:FindFirstChild("blueseat")
		if seat and seat:IsA("BasePart") then seat.Anchored = true seat.CanCollide = false end
		model.Parent = Workspace
		model:PivotTo(root.CFrame * CFrame.new(0, ANCHOR_Y, 0))
		return model, seat
	end
	anchorEvent.OnServerEvent:Connect(function(player, on)
		local now = os.clock()
		if lastAnchor[player.UserId] and now - lastAnchor[player.UserId] < 0.4 then return end
		lastAnchor[player.UserId] = now
		remove(player)
		if on ~= true then return end
		local char = player.Character
		local root = char and char:FindFirstChild("HumanoidRootPart")
		local hum = char and char:FindFirstChildOfClass("Humanoid")
		if not (root and hum and hum.Health > 0) or hum.SeatPart then return end -- (already in a seat: a sync)
		local model, seat = build(player, root)
		if not (seat and seat:IsA("Seat")) then model:Destroy() return end
		task.wait()
		if not (seat.Parent and hum.Parent) then return end
		pcall(function() seat:Sit(hum) end)
		player:SetAttribute("ReggieAnchored", true)
		-- Off it (jumped, a sync seat, died): the seat goes.
		seat:GetPropertyChangedSignal("Occupant"):Connect(function()
			if seat.Occupant == hum then return end
			task.delay(0.5, function()
				if model.Parent and seat.Occupant ~= hum then
					model:Destroy()
					if player.Parent then player:SetAttribute("ReggieAnchored", false) end
				end
			end)
		end)
	end)
	Players.PlayerRemoving:Connect(remove)
	local function hook(player)
		player.CharacterAdded:Connect(function() remove(player) end)
	end
	Players.PlayerAdded:Connect(hook)
	for _, p in ipairs(Players:GetPlayers()) do hook(p) end
end

-- ---- Moan sounds (a player's own moans: the game's, a cat's or a puppy's, or none) -----------------------------------------------------
-- The game plays a moan from the character that makes it: LocalAudioHandler picks one at random among the sounds named "Moan" in
-- the character's HumanoidRootPart.Moan (or, for a listener with UseLocalMoans, among LocalMoans). A player who chooses Cat or Puppy
-- in Settings (tools/client-scripts/menu-extras, "Moan sounds") gets those two folders filled with the pack's clips instead, so
-- everyone hears their character with that voice; "Default" puts the game's own sounds back. The clips are on the site as audio
-- assets (cat: Roblox library sounds, puppy: tools/audio/puppy-clips cut from one recording, ids 8100000000000001 and up). Each has
-- its own volume so every pack is about as loud as the game's moans.
--   Set  (client -> server)  "default" | "cat" | "puppy"
local moanFolder = RS:FindFirstChild("ReggieMoan") or Instance.new("Folder")
moanFolder.Name = "ReggieMoan"
local moanSet = moanFolder:FindFirstChild("Set") or Instance.new("RemoteEvent")
moanSet.Name = "Set"
moanSet.Parent = moanFolder
moanFolder.Parent = RS

do
	local PACKS = {
	cat = {
		{"125297439893447", 0.55}, {"109111265472474", 0.28}, {"83463416198306", 1.0}, {"126490792075332", 0.76},
	},
	puppy = {
		{"8100000000000001", 0.16}, {"8100000000000002", 0.16}, {"8100000000000003", 0.15}, {"8100000000000004", 0.16},
		{"8100000000000005", 0.16}, {"8100000000000007", 0.15}, {"8100000000000008", 0.15}, {"8100000000000010", 0.15},
		{"8100000000000011", 0.15}, {"8100000000000012", 0.15}, {"8100000000000013", 0.15}, {"8100000000000014", 0.16},
		{"8100000000000015", 0.15}, {"8100000000000016", 0.15}, {"8100000000000017", 0.16}, {"8100000000000018", 0.15},
		{"8100000000000019", 0.15}, {"8100000000000021", 0.15}, {"8100000000000023", 0.16}, {"8100000000000025", 0.15},
		{"8100000000000026", 0.16}, {"8100000000000027", 0.15}, {"8100000000000028", 0.15}, {"8100000000000029", 0.15},
		{"8100000000000030", 0.15}, {"8100000000000031", 0.16}, {"8100000000000034", 0.15}, {"8100000000000035", 0.15},
		{"8100000000000036", 0.15}, {"8100000000000037", 0.15}, {"8100000000000038", 0.15}, {"8100000000000041", 0.15},
		{"8100000000000042", 0.15}, {"8100000000000043", 0.15}, {"8100000000000044", 0.15}, {"8100000000000046", 0.15},
		{"8100000000000047", 0.15}, {"8100000000000048", 0.15}
	},
	}
	local choice = {} -- user id -> "default" | "cat" | "puppy" | "none"
	local lastSet = {}
	local starterRoot = game:GetService("StarterPlayer"):FindFirstChild("StarterCharacter")
	starterRoot = starterRoot and starterRoot:FindFirstChild("HumanoidRootPart")

	local function fill(root, folderName, pack, numbered)
		local folder = root:FindFirstChild(folderName)
		local template = starterRoot and starterRoot:FindFirstChild(folderName)
		if not folder or not template then return end
		for _, c in ipairs(folder:GetChildren()) do c:Destroy() end
		if pack == "default" then
			for _, c in ipairs(template:GetChildren()) do c:Clone().Parent = folder end
			return
		end
		if pack == "none" then return end -- No moans: empty folders, LocalAudioHandler finds nothing to play
		local base = template:GetChildren()[1]
		if not base then return end
		for i, clip in ipairs(PACKS[pack]) do
			local s = base:Clone()
			s.Name = numbered and ("Moan" .. i) or "Moan"
			s.SoundId = "rbxassetid://" .. clip[1]
			s.Volume = clip[2]
			s.Parent = folder
		end
	end

	local function apply(player)
		local pack = choice[player.UserId] or "default"
		local char = player.Character
		if not char then return end
		local root = char:WaitForChild("HumanoidRootPart", 10)
		if not root then return end
		-- (the folders arrive with the character; wait for them a moment)
		for _ = 1, 40 do
			if root:FindFirstChild("Moan") and root:FindFirstChild("LocalMoans") then break end
			task.wait(0.25)
		end
		if (choice[player.UserId] or "default") ~= pack then return end
		fill(root, "Moan", pack, false)
		fill(root, "LocalMoans", pack, true)
	end

	moanSet.OnServerEvent:Connect(function(player, pack)
		if pack ~= "default" and pack ~= "cat" and pack ~= "puppy" and pack ~= "none" then return end
		local now = os.clock()
		if lastSet[player.UserId] and now - lastSet[player.UserId] < 0.5 then return end
		lastSet[player.UserId] = now
		if (choice[player.UserId] or "default") == pack and player:GetAttribute("ReggieMoanApplied") == pack then return end
		choice[player.UserId] = pack
		task.spawn(apply, player)
		player:SetAttribute("ReggieMoanApplied", pack)
	end)
	local function watch(player)
		player.CharacterAdded:Connect(function()
			if (choice[player.UserId] or "default") ~= "default" then task.spawn(apply, player) end
		end)
	end
	Players.PlayerAdded:Connect(watch)
	for _, p in ipairs(Players:GetPlayers()) do watch(p) end
	Players.PlayerRemoving:Connect(function(p) choice[p.UserId] = nil lastSet[p.UserId] = nil end)
end
