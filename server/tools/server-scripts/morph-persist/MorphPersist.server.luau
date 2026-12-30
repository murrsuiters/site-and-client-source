-- GOATED(ECH): a player's morphs (and the colours they picked) stay when they reset and when they rejoin.
--
-- The game keeps what a player picked in PlayerGui.Menu: every morph slot is a StringValue (Menu.MorphComplex.<slot>.Value, slots 1Pink ..
-- 8Cyan and Customize 1/2; Menu.Accessories the same) and the colours are Menu.Color1 .. Color4. Its MorphHandler puts a morph on the
-- character only when such a value CHANGES, so a new character (a reset) got nothing, and the values themselves lived only as long as the
-- player's session. This script:
--   * saves those values per account (DataStore "ReggieMorphs", key "u<UserId>") a few seconds after any change and when the player leaves;
--   * on join, once the Menu and the game's handler are up, puts the saved values back (the handler then dresses the character);
--   * on every new character (reset, death, LoadCharacter), puts the current values on it again.
-- A slot (a category: all the penis morphs are one) holds ONE name, the last one picked, but the game puts a morph's pieces on without
-- taking off the pieces of another that it does not replace: Knot 3 (Rod, LowerStaticA) and then PhysBalls (Orbs) in the same slot leave
-- both on. So what is kept is not only each slot's current value but the ORDER of what was picked in it ("history"), and it is replayed
-- in that order (a later morph replaces a piece of the same name, as it did the first time). Picking "None" empties a slot's history.
-- "None" takes off what that slot put on (below), not the whole body: the game's own "None" morphs are templates of bare pieces
-- that replace the pieces of the same name, and Red's (the Glows) held the butt, the tail, the booba and the head accessory too,
-- so choosing None to lose a glow wiped the butt.
-- "Morphs: ON / OFF" (a button under the Morph tab, tools/client-scripts/morph-edit): OFF takes the body morphs (Booba, Bottom, Happy
-- Hole, Happy key, Orange and the Body Type: MorphComplex slots 1-6) off the character and keeps what was picked, ON puts them back in order. It is
-- kept between visits ("__hidden" in the saved document) and survives resets; picking a morph in one of those slots while it is OFF
-- puts that pick on and leaves the others off.
-- "Morphs off on rejoin / room exit" (a toggle in the Settings tab, tools/client-scripts/menu-extras; ON by default, kept in the saved document as
-- "__auto"): when ON, a player who joins is dressed with the morphs OFF (naked; their picks are kept and "Morphs: ON" puts them back), and a player
-- who leaves a room (tools/server-scripts/rooms fires ServerStorage.ReggieRoomLeft) gets them taken off too. OFF: the morphs come back on rejoin as
-- before (or stay off if the player switched them off themselves), and leaving a room changes nothing.
-- Morph presets (the Presets button in the Morph tab, tools/client-scripts/morph-presets): a player saves what they have on under a name and loads it
-- later (DataStore "ReggieMorphPresets", key "u<UserId>": name -> the same document as above, without the on/off flags). Loading takes off what is on
-- (each slot's own pieces), then puts the preset's picks, in their saved order and colours, on; the morphs are ON after it.
-- Anything the menu stores the same way is saved too, so more of the menu can be added to SAVED below.
-- The morph colours are PlayerGui.Color1 .. Color8 (StarterGui's Color3Values, which the Coloring menu and tools/server-scripts/morph-colors
-- set and the game's ColorChangeHandler paints with), not values in the Menu: kept per player here ("Color1" ... in the saved document), put
-- back whenever those values are made again (a spawn copies StarterGui's in) and when the player rejoins.
-- The size (the Morph panel's size box: the game's ServerHandler does Character:ScaleTo and sets the character's "CurrentScale", 0.8 to 1.2)
-- is kept too ("__size") and put back on every new character and on rejoin, after the morphs are on (ScaleTo scales what is on).
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")

-- The character template's own black outline (StarterPlayer.StarterCharacter.Highlight, and the bots' ServerStorage.BOTTemplate's):
-- invisible, so a player who picked no Glow has none. A Glow morph brings its own Highlight of that name, which takes this one's
-- place, so the Glows still show; the game's first-person script only switches Enabled, which leaves this one invisible either way.
for _, template in ipairs({ game:GetService("StarterPlayer"):FindFirstChild("StarterCharacter"), game:GetService("ServerStorage"):FindFirstChild("BOTTemplate") }) do
	local outline = template and template:FindFirstChild("Highlight")
	if outline and outline:IsA("Highlight") then outline.OutlineTransparency = 1 end
end

-- A DataStore, or (where there is none: Roblox Studio with an unpublished place or without API access) a table that keeps the data for as
-- long as this server runs, so the morphs, the ON / OFF switch and the presets still work there.
local function openStore(name: string): any
	local ok, real = pcall(function() return DataStoreService:GetDataStore(name) end)
	if ok and real then
		local works = pcall(function() return real:GetAsync("__probe") end)
		if works then return real end
	end
	warn("[morph-persist] no DataStore " .. name .. " here: kept only while this server runs")
	local data = {}
	return {
		GetAsync = function(_, key) return data[key] end,
		SetAsync = function(_, key, value) data[key] = value end,
		UpdateAsync = function(_, key, fn) data[key] = fn(data[key]) return data[key] end,
		RemoveAsync = function(_, key) local old = data[key] data[key] = nil return old end,
	}
end
local store = openStore("ReggieMorphs")
local ROOTS = { "MorphComplex", "Accessories" } -- the StringValues under these are the slots
local COLORS = { "Color1", "Color2", "Color3", "Color4" }
local SAVE_DELAY = 4 -- seconds after the last change
local HANDLER_READY = 8 -- seconds after the Menu appears: MorphHandler waits 6 before it listens

local function keyOf(player) return "u" .. tostring(player.UserId) end

-- The values worth saving: path (relative to the Menu) -> the value object.
local function tracked(menu)
	local out = {}
	for _, rootName in ipairs(ROOTS) do
		local root = menu:FindFirstChild(rootName)
		if root then
			for _, d in ipairs(root:GetDescendants()) do
				if d:IsA("StringValue") then out[d:GetFullName():sub(#menu:GetFullName() + 2)] = d end
			end
		end
	end
	for _, name in ipairs(COLORS) do
		local v = menu:FindFirstChild(name)
		if v and (v:IsA("Color3Value") or v:IsA("StringValue")) then out[name] = v end
	end
	return out
end

local function encode(value)
	if typeof(value) == "Color3" then return { r = value.R, g = value.G, b = value.B } end
	return value
end
local function decode(value)
	if type(value) == "table" and value.r then return Color3.new(value.r, value.g, value.b) end
	return value
end

local function hideable(path) return path:match("^MorphComplex%.[1-6]%a") ~= nil end

local function snapshot(menu, state)
	local data = {}
	for path, v in pairs(tracked(menu)) do data[path] = encode(v.Value) end
	for name, color in pairs(state and state.colors or {}) do data[name] = encode(color) end
	if state and type(state.size) == "number" and state.size ~= 1 then data.__size = state.size end
	local history = {}
	if state and state.auto == false then data.__auto = false end -- (ON is the default: not written)
	-- Morphs that are switched off are saved as they were (and first: they were put on first).
	if state and state.hidden then
		data.__hidden = true
		for path, kept in pairs(state.stash or {}) do
			data[path] = encode(kept.value)
			for _, line in ipairs(kept.history) do table.insert(history, line) end
		end
	end
	if state and state.history then for _, line in ipairs(state.history) do table.insert(history, line) end end
	if #history > 0 then data.__history = history end
	return data
end

local HISTORY_MAX = 40
local states = {} -- player -> { menu, dirty, applying, flushing, history = { "path\tname", ... } }

local function historyOf(state) state.history = state.history or {} return state.history end
local function copyOfList(list)
	local out = {}
	for i, x in ipairs(list) do out[i] = x end
	return out
end

-- The piece names a morph puts on (its template's children: each replaces the character's piece of that name), nil if unknown.
local SLOT_FOLDER = { ["1Pink"] = "1", ["2Green"] = "2", ["3Purple"] = "3", ["4Blue"] = "4", ["5Orange"] = "5", ["6Yellow"] = "6",
	["7Red"] = "7", ["8Cyan"] = "8", ["Customize 1"] = "9", ["Customize 2"] = "10" }
local morphs = game:GetService("ServerStorage"):FindFirstChild("Morphs")
local function piecesOf(path, name)
	local slot = path:match("([^%.]+)%.[^%.]+$") or path
	local folder = morphs and SLOT_FOLDER[slot] and morphs:FindFirstChild(SLOT_FOLDER[slot])
	local template = folder and folder:FindFirstChild(name)
	if not template then return nil end
	local out = {}
	for _, c in ipairs(template:GetChildren()) do out[#out + 1] = c.Name end
	return out
end

-- Only the entries that still show: one whose every piece a later entry replaces is dropped. Picking many morphs in a slot made every
-- reset and rejoin put them all on again in turn (up to 40 whole morphs cloned and thrown away, sent to every player: lag spikes).
local function prune(history)
	local covered, keep = {}, {}
	for i = #history, 1, -1 do
		local path, name = history[i]:match("^(.-)\t(.*)$")
		local pieces = path and piecesOf(path, name)
		local shows = pieces == nil or #pieces == 0
		if pieces then
			for _, piece in ipairs(pieces) do
				if not covered[piece] then shows = true end
				covered[piece] = true
			end
		end
		if shows then table.insert(keep, 1, history[i]) end
	end
	return keep
end

-- ---- "None" -------------------------------------------------------------------------------------------------------------------
-- The game's "None" of a category (ServerStorage.Morphs.<n>.None) is a morph like the others: bare pieces that REPLACE the pieces of
-- the same name on the character, whoever put them there. Red's (the Glows) has the butt's, the tail's, the booba's and the head
-- accessory's, so picking None to take a glow off took the butt off and left the glow. They are emptied here (the game's handler then
-- puts nothing on), and a slot set to None takes off exactly the pieces its own morphs put on, unless a morph picked later in another
-- slot has put the same piece on. Body Type's (6) is left alone: its None gives the body parts back; Customize 2 has none.
if morphs then
	for _, n in ipairs({ "1", "2", "3", "4", "5", "7", "8", "9" }) do
		local category = morphs:FindFirstChild(n)
		local none = category and category:FindFirstChild("None")
		if none then
			for _, c in ipairs(none:GetChildren()) do c:Destroy() end
		end
	end
end
local KEEP = { Head = true, Torso = true, HumanoidRootPart = true, Humanoid = true, ["Left Arm"] = true, ["Right Arm"] = true, ["Left Leg"] = true, ["Right Leg"] = true, Animate = true, Health = true }
local function slotOf(path) return path:match("([^%.]+)%.[^%.]+$") or path end
local function undoable(path)
	local folder = SLOT_FOLDER[slotOf(path)]
	return folder ~= nil and folder ~= "6" and folder ~= "10"
end
-- Takes the named pieces off a character (and the joints that held them); a Highlight (a glow) goes back to the template's invisible one.
local function takeOff(character, names, template)
	if not (character and character.Parent) then return end
	local doomed = {}
	for name in pairs(names) do
		local piece = not KEEP[name] and character:FindFirstChild(name)
		if piece and (piece:IsA("Model") or piece:IsA("Folder") or piece:IsA("Highlight")) then table.insert(doomed, piece) end
	end
	if #doomed == 0 then return end
	for _, partName in ipairs({ "Torso", "Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg" }) do
		local part = character:FindFirstChild(partName)
		if part then
			for _, j in ipairs(part:GetChildren()) do
				if (j:IsA("Motor6D") or j:IsA("Weld")) and j.Part1 then
					for _, piece in ipairs(doomed) do
						if j.Part1:IsDescendantOf(piece) then j:Destroy() break end
					end
				end
			end
		end
	end
	local glow = false
	for _, piece in ipairs(doomed) do
		if piece:IsA("Highlight") then glow = true end
		piece:Destroy()
	end
	if glow and template and not character:FindFirstChildOfClass("Highlight") then template:Clone().Parent = character end
end
local function plainHighlight(character)
	local start = game:GetService("StarterPlayer"):FindFirstChild("StarterCharacter")
	local bot = game:GetService("ServerStorage"):FindFirstChild("BOTTemplate")
	local holder = (character and character.Name:find("Bot$") and bot) or start
	local h = holder and holder:FindFirstChild("Highlight")
	return h and h:IsA("Highlight") and h or nil
end
-- A player's slot went to None: what its morphs put on comes off (the history says what and in which order).
local function undoSlot(player, state, path)
	if not undoable(path) then return {} end
	local history = state.history or {}
	local mine = {} -- piece name -> index of the last entry of this slot that has it
	for i, line in ipairs(history) do
		local p, n = line:match("^(.-)\t(.*)$")
		if p == path then
			for _, piece in ipairs(piecesOf(p, n) or {}) do mine[piece] = i end
		end
	end
	for i, line in ipairs(history) do
		local p, n = line:match("^(.-)\t(.*)$")
		if p and p ~= path then
			for _, piece in ipairs(piecesOf(p, n) or {}) do
				if mine[piece] and i > mine[piece] then mine[piece] = nil end
			end
		end
	end
	if next(mine) then takeOff(player.Character, mine, plainHighlight(player.Character)) end
	return mine
end
-- The same for a bot (the game's BOT slots): what this player picked for it, in a slot, since that slot was last None.
local botPicks = {} -- user id -> path -> { morph name, ... }
local function botCharacter(player)
	local one = player:FindFirstChild("bot1enabled")
	return (one and one.Value and workspace:FindFirstChild(player.Name .. "Bot")) or workspace:FindFirstChild(player.Name .. "Bot2")
end
local function botChanged(player, path, value)
	local picks = botPicks[player.UserId]
	if not picks then picks = {} botPicks[player.UserId] = picks end
	if value == "None" and undoable(path) then
		local names = {}
		for _, morph in ipairs(picks[path] or {}) do
			for _, piece in ipairs(piecesOf(path, morph) or {}) do names[piece] = true end
		end
		picks[path] = nil
		local bot = botCharacter(player)
		if next(names) and bot then takeOff(bot, names, plainHighlight(bot)) end
	elseif value ~= "" and value ~= "None" then
		picks[path] = picks[path] or {}
		if not table.find(picks[path], value) then table.insert(picks[path], value) end
	end
end

-- A slot changed: its morph goes to the end of the history (once), "None" or nothing empties the slot's entries.
local function noteChange(state, path, value)
	local history = historyOf(state)
	for i = #history, 1, -1 do
		local p, n = history[i]:match("^(.-)\t(.*)$")
		if p == path and (value == "" or value == "None" or n == value) then table.remove(history, i) end
	end
	if value ~= "" and value ~= "None" and not path:find("^Color") then
		table.insert(history, path .. "\t" .. value)
		state.history = prune(history)
		while #state.history > HISTORY_MAX do table.remove(state.history, 1) end
	end
end

local function flush(player)
	local state = states[player]
	if not state or not state.menu or not state.menu.Parent or state.flushing then return end
	state.dirty = false
	state.flushing = true
	local data = snapshot(state.menu, state)
	local ok, err = pcall(store.SetAsync, store, keyOf(player), data)
	state.flushing = false
	if ok then print(string.format("[morph-persist] saved %s", player.Name))
	else warn("[morph-persist] could not save " .. player.Name .. ": " .. tostring(err)) end
end

local function scheduleSave(player)
	local state = states[player]
	if not state or state.applying then return end
	state.dirty = true
	if state.timer then return end
	state.timer = true
	task.delay(SAVE_DELAY, function()
		state.timer = false
		if state.dirty then flush(player) end
	end)
end

-- Puts a character's morphs on again: each value is set to nothing and back, which is the change the game's handler reacts to. The
-- history says in which order; a slot without history (saved before it was kept) just has its current value put on.
local function dress(player, saved)
	local state = states[player]
	local menu = state and state.menu
	if not (menu and menu.Parent) then return end
	state.applying = true
	local all = tracked(menu)
	local paths = {}
	for path in pairs(all) do table.insert(paths, path) end
	table.sort(paths) -- 1Pink, 2Green ... in the order a player would pick them
	-- Colours first (a morph takes the colour when it is put on).
	for _, path in ipairs(paths) do
		if path:find("^Color") then
			local want = all[path].Value
			if saved and saved[path] ~= nil then want = decode(saved[path]) end
			if all[path].Value ~= want then all[path].Value = want end
		end
	end
	-- What to put on, in order: the history (from the saved document the first time, then the live one).
	local history = historyOf(state)
	if saved and type(saved.__history) == "table" and #history == 0 then
		for _, line in ipairs(saved.__history) do if type(line) == "string" then table.insert(history, line) end end
		state.history = prune(history) -- (a long one saved before pruning)
		history = state.history
	end
	-- Morphs that are switched off ("Morphs: OFF"): kept aside, not put on (and the menu shows None for them).
	local off = state.hidden == true
	if off and not state.stash then
		state.stash = {}
		state.fullHistory = copyOfList(history)
		for path, v in pairs(all) do
			if hideable(path) then
				local kept = { value = v.Value, history = {} }
				if saved and saved[path] ~= nil then kept.value = decode(saved[path]) end
				for _, line in ipairs(history) do
					if line:match("^(.-)\t") == path then table.insert(kept.history, line) end
				end
				state.stash[path] = kept
			end
		end
	end
	local function skip(path) return off and hideable(path) end
	local plan, covered = {}, {}
	for _, line in ipairs(history) do
		local path, name = line:match("^(.-)\t(.*)$")
		if path and all[path] and not skip(path) then
			table.insert(plan, { path, name })
			covered[path] = name
		end
	end
	-- Slots whose value is not (last) in the history: put first.
	local front = {}
	for _, path in ipairs(paths) do
		if not path:find("^Color") and not skip(path) then
			local want = all[path].Value
			if saved and saved[path] ~= nil then want = decode(saved[path]) end
			if want ~= "" and want ~= "None" and want ~= nil and covered[path] ~= want then table.insert(front, { path, want }) end
		end
	end
	for i = #front, 1, -1 do table.insert(plan, 1, front[i]) end
	-- A slot that was None when saved is put back as it was FIRST. "None" is a morph of its own in this game: it puts bare pieces
	-- (UpperL, LowerL, ...) on the character that replace the pieces of the same name, so after the other morphs it wiped them
	-- (Orange's None took the Bottom slot's butt off on every rejoin); first, the morphs put on after it replace its bare pieces.
	if saved then
		for _, path in ipairs(paths) do
			local want = saved[path]
			if not path:find("^Color") and not skip(path) and (want == "None" or want == "") and all[path].Value ~= want then
				all[path].Value = want
				task.wait(0.12)
			end
		end
	end
	for _, step in ipairs(plan) do
		local v = all[step[1]]
		if v.Value == step[2] then v.Value = "" end
		v.Value = step[2]
		task.wait(0.12)
	end
	if off then
		for path in pairs(state.stash) do
			local v = all[path]
			if v and v.Value ~= "None" then v.Value = "None" task.wait(0.12) end
		end
	end
	-- The live history is now what was put on (a morph the plan skipped is left out).
	state.history = {}
	for _, step in ipairs(plan) do noteChange(state, step[1], step[2]) end
	state.applying = false
end

-- ---- Morphs: ON / OFF ---------------------------------------------------------------------------------------------------------
local RS = game:GetService("ReplicatedStorage")
local visibleRemote = RS:FindFirstChild("ReggieMorphVisible") or Instance.new("RemoteEvent")
visibleRemote.Name = "ReggieMorphVisible" -- client -> server: true (put the morphs on) | false (take them off)
visibleRemote.Parent = RS

local function intersects(path, name, set)
	for _, piece in ipairs(piecesOf(path, name) or {}) do
		if set[piece] then return true end
	end
	return false
end
local function copyOf(list)
	local out = {}
	for i, x in ipairs(list) do out[i] = x end
	return out
end
local function put(state, v, path, name)
	if v.Value == name then v.Value = "" end
	v.Value = name
	task.wait(0.12)
	noteChange(state, path, name)
end

local function setVisible(player, visible)
	local state = states[player]
	local menu = state and state.menu
	if not (menu and menu.Parent) then return end
	if state.toggling then return end
	state.toggling = true
	local waited = 0
	while state.applying and waited < 60 do task.wait(0.25) waited += 1 end -- (the saved morphs are still being put on)
	state.applying = true
	local all = tracked(menu)
	local sorted = {}
	for path in pairs(all) do table.insert(sorted, path) end
	table.sort(sorted)
	if not visible and not state.hidden then
		state.hidden, state.stash = true, {}
		state.fullHistory = copyOf(historyOf(state)) -- (the order everything was picked in, for putting it back)
		local gone = {}
		for path, v in pairs(all) do
			if hideable(path) then
				local kept = { value = v.Value, history = {} }
				for _, line in ipairs(historyOf(state)) do
					if line:match("^(.-)\t") == path then table.insert(kept.history, line) end
				end
				state.stash[path] = kept
				for piece in pairs(undoSlot(player, state, path)) do gone[piece] = true end -- takes the pieces this slot's morphs put on off the character
				for i = #state.history, 1, -1 do
					if state.history[i]:match("^(.-)\t") == path then table.remove(state.history, i) end
				end
				if v.Value ~= "None" then v.Value = "None" task.wait(0.1) end
			end
		end
		-- What the body type (and any other slot that stays on) had under those pieces comes back: a body type can carry its own
		-- bottom, butt or chest (LowerL, LowerR, LowerStatic, UpperStatic ...), which the pieces taken off just removed.
		local steps, listed = {}, {}
		for _, line in ipairs(state.fullHistory) do
			local p, n = line:match("^(.-)\t(.*)$")
			if p and not hideable(p) and all[p] and intersects(p, n, gone) then
				table.insert(steps, { p, n })
				listed[p] = true
			end
		end
		for i = #sorted, 1, -1 do
			local path = sorted[i]
			local v = all[path]
			if not path:find("^Color") and not hideable(path) and not listed[path] and v.Value ~= "" and v.Value ~= "None" and intersects(path, v.Value, gone) then
				table.insert(steps, 1, { path, v.Value })
			end
		end
		for _, step in ipairs(steps) do put(state, all[step[1]], step[1], step[2]) end
	elseif visible and state.hidden then
		local stash = state.stash or {}
		local order = state.fullHistory
		state.hidden, state.stash, state.fullHistory = false, nil, nil
		local paths = {}
		for path in pairs(stash) do table.insert(paths, path) end
		table.sort(paths)
		-- The pieces the switched-off morphs put on.
		local back = {}
		for _, path in ipairs(paths) do
			local kept = stash[path]
			for _, line in ipairs(kept.history) do
				local p, name = line:match("^(.-)\t(.*)$")
				for _, piece in ipairs(piecesOf(p, name) or {}) do back[piece] = true end
			end
			if kept.value ~= "" and kept.value ~= "None" and kept.value ~= nil then
				for _, piece in ipairs(piecesOf(path, kept.value) or {}) do back[piece] = true end
			end
		end
		-- Their picks and the picks of the slots still on that share a piece with them, in the order they were first made in: whoever
		-- came last covers the others, as before (the first position is where a line stood in fullHistory, a newer one goes last).
		local position = {}
		for i, line in ipairs(order or {}) do position[line] = i end
		local entries = {}
		for _, path in ipairs(paths) do
			local v = all[path]
			if v and (v.Value == "None" or v.Value == "") then -- (a pick made meanwhile in this slot stays)
				local kept, any = stash[path], false
				for _, line in ipairs(kept.history) do
					local p, name = line:match("^(.-)\t(.*)$")
					if p == path then table.insert(entries, { path = path, name = name, at = position[line] or 0 }) any = true end
				end
				if not any and kept.value ~= "" and kept.value ~= "None" and kept.value ~= nil then
					table.insert(entries, { path = path, name = kept.value, at = 0 })
				end
			end
		end
		for _, line in ipairs(copyOf(historyOf(state))) do
			local p, name = line:match("^(.-)\t(.*)$")
			if p and not hideable(p) and all[p] and intersects(p, name, back) then
				table.insert(entries, { path = p, name = name, at = position[line] or 100000 })
			end
		end
		table.sort(entries, function(a, b) return a.at < b.at end)
		for _, e in ipairs(entries) do put(state, all[e.path], e.path, e.name) end
	end
	state.applying = false
	state.toggling = false
	player:SetAttribute("ReggieMorphsOff", state.hidden == true)
	state.dirty = true
	scheduleSave(player)
end

local lastToggle = {}
visibleRemote.OnServerEvent:Connect(function(player, visible)
	if type(visible) ~= "boolean" then return end
	local now = os.clock()
	if lastToggle[player] and now - lastToggle[player] < 0.8 then return end
	lastToggle[player] = now
	task.spawn(setVisible, player, visible)
end)

-- ---- Morph presets -----------------------------------------------------------------------------------------------------------
local presetStore = openStore("ReggieMorphPresets")
local presetRemote = RS:FindFirstChild("ReggieMorphPresets") or Instance.new("RemoteEvent")
presetRemote.Name = "ReggieMorphPresets" -- client -> server: "list" | "save", name | "load", name | "delete", name; server -> client: "list", { names } | "note", text
presetRemote.Parent = RS
local PRESET_MAX, PRESET_NAME_MAX = 30, 24
local presets = {} -- player -> { name -> document }
local lastPreset = {}

local function cleanName(text)
	if type(text) ~= "string" then return nil end
	text = text:gsub("[%c]", " "):gsub("%s+", " "):match("^%s*(.-)%s*$")
	if #text < 1 then return nil end
	return text:sub(1, PRESET_NAME_MAX)
end
local function presetNames(player)
	local names = {}
	for name in pairs(presets[player] or {}) do table.insert(names, name) end
	table.sort(names, function(a, b) return a:lower() < b:lower() end)
	return names
end
local function tell(player, op, value) presetRemote:FireClient(player, op, value) end
local function savePresets(player)
	local doc = presets[player]
	if not doc then return end
	local ok, err = pcall(presetStore.SetAsync, presetStore, keyOf(player), doc)
	if not ok then warn("[morph-persist] could not save presets of " .. player.Name .. ": " .. tostring(err)) end
end

local function loadPreset(player, name)
	local state = states[player]
	local preset = presets[player] and presets[player][name]
	if not (state and state.menu and state.menu.Parent and preset) then return end
	if state.toggling then return end
	state.toggling = true
	local waited = 0
	while state.applying and waited < 60 do task.wait(0.25) waited += 1 end
	state.applying = true
	-- What is on comes off: each slot's own pieces (the same as picking None in it).
	local all = tracked(state.menu)
	for path, v in pairs(all) do
		if not path:find("^Color") and v.Value ~= "None" and v.Value ~= "" then pcall(undoSlot, player, state, path) end
	end
	state.history, state.hidden, state.stash, state.fullHistory = {}, false, nil, nil
	state.applying = false
	dress(player, preset)
	state.toggling = false
	player:SetAttribute("ReggieMorphsOff", false)
	state.dirty = true
	scheduleSave(player)
	tell(player, "note", 'Loaded "' .. name .. '".')
end

presetRemote.OnServerEvent:Connect(function(player, op, name)
	if type(op) ~= "string" then return end
	local now = os.clock()
	if lastPreset[player] and now - lastPreset[player] < 0.6 and op ~= "list" then return end
	lastPreset[player] = now
	if op == "list" then
		tell(player, "list", presetNames(player))
		return
	end
	local state = states[player]
	if not (state and state.menu and presets[player]) then tell(player, "note", "Not ready yet, try again in a moment.") return end
	name = cleanName(name)
	if not name then tell(player, "note", "Type a name first.") return end
	if op == "save" then
		if not presets[player][name] and #presetNames(player) >= PRESET_MAX then tell(player, "note", "You can keep " .. PRESET_MAX .. " presets: delete one first.") return end
		local data = snapshot(state.menu, state)
		data.__hidden, data.__auto = nil, nil
		presets[player][name] = data
		tell(player, "list", presetNames(player))
		tell(player, "note", 'Saved "' .. name .. '".')
		task.spawn(savePresets, player)
	elseif op == "load" then
		if not presets[player][name] then tell(player, "note", "No preset called that.") return end
		task.spawn(loadPreset, player, name)
	elseif op == "delete" then
		if presets[player][name] then
			presets[player][name] = nil
			tell(player, "list", presetNames(player))
			tell(player, "note", 'Deleted "' .. name .. '".')
			task.spawn(savePresets, player)
		end
	end
end)

-- "Morphs off on rejoin / room exit": the toggle (client -> server: true | false), kept in the saved document.
local autoRemote = RS:FindFirstChild("ReggieMorphAuto") or Instance.new("RemoteEvent")
autoRemote.Name = "ReggieMorphAuto"
autoRemote.Parent = RS
autoRemote.OnServerEvent:Connect(function(player, on)
	local state = states[player]
	if type(on) ~= "boolean" or not state then return end
	state.auto = on
	player:SetAttribute("ReggieMorphAuto", on)
	state.dirty = true
	scheduleSave(player)
end)

-- A player left their room (tools/server-scripts/rooms): their morphs come off, if they asked for that.
task.spawn(function()
	local roomLeft = game:GetService("ServerStorage"):WaitForChild("ReggieRoomLeft", 120)
	if not roomLeft then return end
	roomLeft.Event:Connect(function(player)
		local state = states[player]
		if state and state.auto and state.menu and not state.hidden then task.spawn(setVisible, player, false) end
	end)
end)

-- ---- colours and size ------------------------------------------------------------------------------------------------------------
local COLOR_SLOTS = 8
local SIZE_MIN, SIZE_MAX = 0.8, 1.2 -- the game's own limits (ServerHandler's SizeRemote)

-- PlayerGui.Color<n>: the saved colour goes onto it, and what the player picks from then on is kept (and saved).
local function bindColor(player, state, v)
	if not (v:IsA("Color3Value") and v.Name:match("^Color%d$")) then return end
	local n = tonumber(v.Name:sub(6))
	if not n or n < 1 or n > COLOR_SLOTS then return end
	state.boundColors = state.boundColors or setmetatable({}, { __mode = "k" })
	if state.boundColors[v] then return end
	state.boundColors[v] = true
	local want = state.colors[v.Name]
	if want and v.Value ~= want then
		state.applyingColor = true
		v.Value = want
		state.applyingColor = false
	end
	v:GetPropertyChangedSignal("Value"):Connect(function()
		if state.applyingColor or v.Parent == nil then return end
		if state.colors[v.Name] == v.Value then return end
		state.colors[v.Name] = v.Value
		state.dirty = true
		scheduleSave(player)
	end)
end
local function bindColors(player, state)
	local gui = player:FindFirstChildOfClass("PlayerGui")
	if not gui then return end
	for _, v in ipairs(gui:GetChildren()) do bindColor(player, state, v) end
	if not state.colorWatch then
		state.colorWatch = gui.ChildAdded:Connect(function(v) task.defer(bindColor, player, state, v) end)
	end
end

-- The kept size onto a character (after its morphs are on), and the player's own changes to it kept from then on.
local function applySize(state, character)
	if not (character and character.Parent) then return end
	local size = state.size
	if type(size) == "number" and size ~= 1 and character:GetAttribute("CurrentScale") ~= size then
		state.applyingSize = true
		pcall(function() character:ScaleTo(size) end)
		character:SetAttribute("CurrentScale", size)
		state.applyingSize = false
	end
end
local function watchSize(player, state, character)
	character:GetAttributeChangedSignal("CurrentScale"):Connect(function()
		if state.applyingSize then return end
		local size = character:GetAttribute("CurrentScale")
		if type(size) ~= "number" or size ~= size then return end
		size = math.clamp(size, SIZE_MIN, SIZE_MAX)
		if state.size == size then return end
		state.size = size
		state.dirty = true
		scheduleSave(player)
	end)
end

local function setup(player)
	local state = { dirty = false, applying = false, auto = true, colors = {} }
	states[player] = state
	local saved
	local ok, result = pcall(store.GetAsync, store, keyOf(player))
	if ok then saved = result else warn("[morph-persist] could not read " .. player.Name .. ": " .. tostring(result)) end
	-- The saved colours and size, kept until the character and its values are there.
	if type(saved) == "table" then
		for n = 1, COLOR_SLOTS do
			local c = decode(saved["Color" .. n])
			if typeof(c) == "Color3" then state.colors["Color" .. n] = c end
		end
		if type(saved.__size) == "number" and saved.__size == saved.__size then state.size = math.clamp(saved.__size, SIZE_MIN, SIZE_MAX) end
	end
	local gui = player:WaitForChild("PlayerGui", 60)
	local menu = gui and gui:WaitForChild("Menu", 180)
	if not menu or not player.Parent then return end
	state.menu = menu
	bindColors(player, state)
	task.spawn(function()
		local ok, doc = pcall(presetStore.GetAsync, presetStore, keyOf(player))
		presets[player] = ok and type(doc) == "table" and doc or {}
		if player.Parent then tell(player, "list", presetNames(player)) end
	end)
	if type(saved) == "table" and saved.__auto == false then state.auto = false end
	player:SetAttribute("ReggieMorphAuto", state.auto)
	-- Joining: naked when the toggle is ON (the picks are kept, "Morphs: ON" puts them back); else as the player left them.
	if state.auto or (type(saved) == "table" and saved.__hidden == true) then state.hidden = true end
	player:SetAttribute("ReggieMorphsOff", state.hidden == true)
	-- The character first, then the game's handler a moment later.
	local character = player.Character or player.CharacterAdded:Wait()
	character:WaitForChild("Torso", 30)
	task.wait(HANDLER_READY)
	if not player.Parent then return end
	bindColors(player, state)
	dress(player, saved)
	print(string.format("[morph-persist] %s: %s", player.Name, saved and "saved morphs put back" or "nothing saved yet"))
	watchSize(player, state, character)
	task.delay(3, applySize, state, character)
	for path, v in pairs(tracked(menu)) do
		v:GetPropertyChangedSignal("Value"):Connect(function()
			if state.applying then return end
			if v.Value == "None" then undoSlot(player, state, path) end
			if state.hidden and state.stash and state.stash[path] and v.Value ~= "None" and v.Value ~= "" then state.stash[path] = nil end
			noteChange(state, path, v.Value)
			scheduleSave(player)
		end)
	end
	-- (a bot's slots: not saved, but a None takes off what that slot put on the bot)
	for _, rootName in ipairs({ "BOTMorphComplex", "BOTAccessories" }) do
		local root = menu:FindFirstChild(rootName)
		for _, d in ipairs(root and root:GetDescendants() or {}) do
			if d:IsA("StringValue") then
				local path = d:GetFullName():sub(#menu:GetFullName() + 2)
				d:GetPropertyChangedSignal("Value"):Connect(function() botChanged(player, path, d.Value) end)
			end
		end
	end
	-- A new character (a reset): the same morphs again.
	player.CharacterAdded:Connect(function(newCharacter)
		watchSize(player, state, newCharacter)
		newCharacter:WaitForChild("Torso", 30)
		task.wait(1.5)
		if not player.Parent then return end
		bindColors(player, state)
		dress(player, nil)
		task.delay(3, applySize, state, newCharacter)
	end)
end

Players.PlayerAdded:Connect(function(player) task.spawn(setup, player) end)
for _, player in ipairs(Players:GetPlayers()) do task.spawn(setup, player) end

Players.PlayerRemoving:Connect(function(player)
	botPicks[player.UserId] = nil
	lastToggle[player] = nil
	presets[player], lastPreset[player] = nil, nil
	local state = states[player]
	if state and state.colorWatch then state.colorWatch:Disconnect() end
	if state and state.menu and state.dirty then flush(player) end
	states[player] = nil
end)

game:BindToClose(function()
	for player, state in pairs(states) do
		if state.dirty then flush(player) end
	end
end)
print("[morph-persist] saving players' morphs")
