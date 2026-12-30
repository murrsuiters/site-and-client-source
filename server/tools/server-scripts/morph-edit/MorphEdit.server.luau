-- GOATED(ECH): players can resize and move the pieces of the morph they wear (the rod, the orbs, the chest and butt pieces...).
--
-- The game's MorphHandler puts a morph on a character as a few Models (Rod, Orbs, UpperL, UpperR, LowerL, LowerR, the static pieces...), each
-- one welded to the Torso (or a limb) by a joint (a Motor6D "M6D<name>" or a Weld in the Torso) whose C0 says where it sits. This script
-- keeps an edit per piece, { s = size factor, x, y, z = move in studs }, and applies it to the character:
--   size: every part of the piece is scaled about the piece's own middle (the parts' sizes and the welds between them), so a rod grows
--         from where it is attached;
--   move: the joint to the body gets the offset in its C0.
-- The panel is tools/client-scripts/morph-edit (a window you can drag and resize). Edits are kept per account (DataStore "ReggieMorphEdits")
-- and put back whenever the piece appears again (a morph picked, a reset, a rejoin), so they follow the piece, not one morph.
-- A piece can also throb (pulse in size, strength t = up to 30% bigger, speed r = beats a second): the server only says it, as the model
-- attributes ReggieSize / ReggieThrobAmount / ReggieThrobSpeed, and every client animates it (tools/client-scripts/morph-throb), so
-- nothing is sent a frame.
-- Remote ReplicatedStorage.ReggieMorphEdit: client -> server "hello" | "set", piece, size, x, y, z, throb strength, throb speed | "reset", piece | "resetall";
-- server -> client "state", { piece = { s, x, y, z, t, r } }.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local DataStoreService = game:GetService("DataStoreService")

local PIECES = {}
for _, name in ipairs({ "Rod", "Orbs", "UpperL", "UpperR", "LowerL", "LowerR", "UpperStatic", "UpperStaticA", "UpperStaticB", "LowerStatic", "LowerStaticA", "LowerStaticB", "RearStatic", "TorsoAcc", "Cage", "HeadAcc", "ArmL", "ArmR", "LegL", "LegR" }) do PIECES[name] = true end
local THROB_MAX, SPEED_MIN, SPEED_MAX = 0.3, 0.3, 3
local MAX_STUDS = 20 -- no piece may be bigger than this many studs (its longest side), times how big the player is (Model:ScaleTo)
local SIZE_MIN, SIZE_MAX, MOVE_MAX = 0.5, 2, 1 -- (a set range, like the accessory editor: half to double size, one stud each way; tools/client-scripts/morph-edit has the same numbers)

local remote = ReplicatedStorage:FindFirstChild("ReggieMorphEdit")
if not remote then
	remote = Instance.new("RemoteEvent")
	remote.Name = "ReggieMorphEdit"
	remote.Parent = ReplicatedStorage
end
local okStore, store = pcall(function() return DataStoreService:GetDataStore("ReggieMorphEdits") end)

local edits = {} -- player -> piece -> { s, x, y, z }
local dirty = {}

local function clean(s, x, y, z, t, r)
	s, x, y, z = tonumber(s), tonumber(x), tonumber(y), tonumber(z)
	t, r = tonumber(t) or 0, tonumber(r) or 1
	if not (s and x and y and z) or s ~= s or x ~= x or y ~= y or z ~= z or t ~= t or r ~= r then return nil end
	return { s = math.clamp(s, SIZE_MIN, SIZE_MAX), x = math.clamp(x, -MOVE_MAX, MOVE_MAX), y = math.clamp(y, -MOVE_MAX, MOVE_MAX), z = math.clamp(z, -MOVE_MAX, MOVE_MAX), t = math.clamp(t, 0, THROB_MAX), r = math.clamp(r, SPEED_MIN, SPEED_MAX) }
end
local function pack(e) return { e.s, e.x, e.y, e.z, e.t or 0, e.r or 1 } end

-- The joint that holds a piece to the body: the Motor6D "M6D<piece>" in the Torso, or a Weld/Motor6D whose Part1 is the piece's middle.
local function jointOf(character, model)
	local middle = model:FindFirstChild("M6D" .. model.Name) or model:FindFirstChild("Middle")
	if not middle then return nil, nil end
	for _, parent in ipairs({ character:FindFirstChild("Torso"), character:FindFirstChild("Head"), character:FindFirstChild("Left Arm"), character:FindFirstChild("Right Arm"), character:FindFirstChild("Left Leg"), character:FindFirstChild("Right Leg") }) do
		if parent then
			for _, j in ipairs(parent:GetChildren()) do
				if (j:IsA("Motor6D") or j:IsA("Weld")) and j.Part1 == middle then return j, middle end
			end
		end
	end
	return nil, middle
end

-- The values a part had before any edit are kept ON the part (attributes ReggieBase<Field>), written the first time it is edited: an edit
-- is always worked out from them, so going back to size 1 and no move puts the piece back exactly. (They were kept in a table keyed by
-- the instance, which does not find the same instance again here: every edit counted from the already edited value and the rod grew
-- and drifted with each slider move.)
local function record(instance, fields)
	local saved = {}
	for _, f in ipairs(fields) do
		local name = "ReggieBase" .. f
		local value = instance:GetAttribute(name)
		if value == nil then
			value = instance[f]
			instance:SetAttribute(name, value)
		end
		saved[f] = value
	end
	return saved
end

-- The biggest size factor a piece may have: its longest side at 1x (what it measures now, divided by the factor it has now) times the factor
-- must stay within MAX_STUDS * the player's scale. A piece that is bigger than that at 1x can't grow at all. (tools/client-scripts/morph-edit
-- works out the same number for the slider.)
local function sizeCap(character, model)
	local ok, extent = pcall(function() return model:GetExtentsSize() end)
	if not ok or typeof(extent) ~= "Vector3" then return SIZE_MAX end
	local scale = 1
	local okScale, value = pcall(function() return character:GetScale() end)
	if okScale and type(value) == "number" and value > 0 then scale = value end
	local current = model:GetAttribute("ReggieSize") or 1
	local base = math.max(extent.X, extent.Y, extent.Z) / current
	if base <= 0 then return SIZE_MAX end
	return math.clamp(MAX_STUDS * scale / base, 1, SIZE_MAX)
end

local function apply(character, piece, edit)
	local model = character and character:FindFirstChild(piece)
	if not (model and model:IsA("Model")) then return end
	local s, offset = edit and edit.s or 1, edit and Vector3.new(edit.x, edit.y, edit.z) or Vector3.zero
	if s > 1 then s = math.min(s, sizeCap(character, model)) end
	local joint, middle = jointOf(character, model)
	if joint then
		local b = record(joint, { "C0" })
		joint.C0 = b.C0 * CFrame.new(offset)
	end
	for _, d in ipairs(model:GetDescendants()) do
		if d:IsA("BasePart") then
			local b = record(d, { "Size" })
			d.Size = b.Size * s
		elseif (d:IsA("Weld") or d:IsA("Motor6D")) and d.Parent and d.Parent:IsDescendantOf(model) then
			local b = record(d, { "C0", "C1" })
			d.C0 = CFrame.new(b.C0.Position * s) * b.C0.Rotation
			d.C1 = CFrame.new(b.C1.Position * s) * b.C1.Rotation
		end
	end
	-- (client scripts that measured the piece, body-clip, look again: only when the size or place changed, not the throb)
	local key = string.format("%.3f %.3f %.3f %.3f", s, offset.X, offset.Y, offset.Z)
	if model:GetAttribute("ReggieEditKey") ~= key then
		model:SetAttribute("ReggieEditKey", key)
		model:SetAttribute("ReggieEditVersion", (model:GetAttribute("ReggieEditVersion") or 0) + 1)
	end
	model:SetAttribute("ReggieSize", s)
	model:SetAttribute("ReggieThrobAmount", edit and edit.t or 0)
	model:SetAttribute("ReggieThrobSpeed", edit and edit.r or 1)
end

local function applyAll(player)
	local mine = edits[player]
	if not mine then return end
	for piece, edit in pairs(mine) do apply(player.Character, piece, edit) end
end

local function save(player)
	if not okStore or not dirty[player] then return end
	dirty[player] = nil
	local data = {}
	for piece, e in pairs(edits[player] or {}) do data[piece] = pack(e) end
	local ok, err = pcall(function() store:SetAsync("u" .. tostring(player.UserId), data) end)
	if ok then print("[morph-edit] saved " .. player.Name) else warn("[morph-edit] could not save " .. player.Name .. ": " .. tostring(err)) end
end

local function stateOf(player)
	local out = {}
	for piece, e in pairs(edits[player] or {}) do out[piece] = pack(e) end
	return out
end

local function watch(player, character)
	-- A piece appears when a morph is picked (or put back after a reset): the saved edit goes on it a moment later.
	character.ChildAdded:Connect(function(child)
		if child:IsA("Model") and PIECES[child.Name] and edits[player] and edits[player][child.Name] then
			task.delay(0.4, function()
				if child.Parent and edits[player] and edits[player][child.Name] then apply(character, child.Name, edits[player][child.Name]) end
			end)
		end
	end)
end

-- ---- the Menu's "Reset Morph" button, finished ------------------------------------------------------------------------
-- The game's own button sets the eight colour slots (1Pink .. 8Cyan) to "None", and a slot set to "None" only puts that category's
-- "None" morph on: empty stand-ins for the pieces THAT morph holds. What it left on a character: everything in the two Customize
-- slots (it never touches them, and Customize 2 has no "None" at all), and any piece a morph has that its category's "None" doesn't
-- (a Teddy Butt's RearStatic, a Jake's Tail's fabric, BIG FEMBOY's pieces, a bodysuit's body parts ...). The button's click makes the
-- client ask for this (tools/client-scripts/morph-edit); it waits for the game to finish its own reset, then takes the rest off.
local BASE_PARTS = { Head = true, Torso = true, HumanoidRootPart = true, Humanoid = true, ["Left Arm"] = true, ["Right Arm"] = true, ["Left Leg"] = true, ["Right Leg"] = true, Animate = true, Health = true }
local pieceNames
local function morphPieceNames()
	if pieceNames then return pieceNames end
	pieceNames = {}
	local folder = game:GetService("ServerStorage"):FindFirstChild("Morphs")
	if folder then
		for _, category in ipairs(folder:GetChildren()) do
			for _, morph in ipairs(category:GetChildren()) do
				for _, c in ipairs(morph:GetChildren()) do
					if (c:IsA("Model") or c:IsA("Folder") or c:IsA("Highlight")) and not BASE_PARTS[c.Name] then pieceNames[c.Name] = true end
				end
			end
		end
	end
	return pieceNames
end

local SLOTS = { "1Pink", "2Green", "3Purple", "4Blue", "5Orange", "6Yellow", "7Red", "8Cyan", "Customize 1", "Customize 2" }
-- A slot's StringValue: the eight colours are in Menu.MorphComplex, the two Customize slots in Menu.Accessories.
local function slotValue(menu, slot)
	for _, root in ipairs({ "MorphComplex", "Accessories" }) do
		local folder = menu and menu:FindFirstChild(root)
		local holder = folder and folder:FindFirstChild(slot)
		local value = holder and holder:FindFirstChild("Value")
		if value and value:IsA("StringValue") then return value end
	end
	return nil
end

local function clearMorph(player, onlyIfIdle)
	local character = player.Character
	local menu = player:FindFirstChild("PlayerGui") and player.PlayerGui:FindFirstChild("Menu")
	if onlyIfIdle then
		-- (the second pass: not if a morph has been picked since the reset)
		for _, slot in ipairs(SLOTS) do
			local value = slotValue(menu, slot)
			if value and value.Value ~= "None" and value.Value ~= "" then return end
		end
	end
	for _, slot in ipairs(SLOTS) do
		local value = slotValue(menu, slot)
		if value and value.Value ~= "None" then value.Value = "None" end -- (Morph persist keeps this too)
	end
	if not (character and character.Parent) then return end
	local names = morphPieceNames()
	local gone = {}
	for _, child in ipairs(character:GetChildren()) do
		if names[child.Name] and (child:IsA("Model") or child:IsA("Folder") or child:IsA("Highlight")) then table.insert(gone, child) end
	end
	-- the joints that held them (and any left from pieces already replaced)
	for _, partName in ipairs({ "Torso", "Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg" }) do
		local part = character:FindFirstChild(partName)
		if part then
			for _, j in ipairs(part:GetChildren()) do
				if j:IsA("Motor6D") or j:IsA("Weld") then
					local held = j.Part1
					if held == nil or not held:IsDescendantOf(character) then
						-- (a joint to a piece that was replaced or taken off before: nothing is left at its end)
						if j:IsA("Weld") or j.Name:sub(1, 3) == "M6D" then j:Destroy() end
					else
						for _, piece in ipairs(gone) do if held:IsDescendantOf(piece) then j:Destroy() break end end
					end
				end
			end
		end
	end
	for _, piece in ipairs(gone) do piece:Destroy() end
	-- body parts a morph made invisible
	for name in pairs({ ["Torso"] = 1, ["Left Arm"] = 1, ["Right Arm"] = 1, ["Left Leg"] = 1, ["Right Leg"] = 1 }) do
		local part = character:FindFirstChild(name)
		if part and part:IsA("BasePart") and part.Transparency > 0 then part.Transparency = 0 end
	end
	print(string.format("[morph-edit] reset morph for %s: %d pieces taken off", player.Name, #gone))
end

local last = setmetatable({}, { __mode = "k" })
local resetAt = setmetatable({}, { __mode = "k" })
remote.OnServerEvent:Connect(function(player, op, piece, s, x, y, z, t, r)
	if op == "resetmorph" then
		local now = os.clock()
		if resetAt[player] and now - resetAt[player] < 2 then return end
		resetAt[player] = now
		task.delay(1.2, function() if player.Parent then clearMorph(player) end end)
		task.delay(3.5, function() if player.Parent then clearMorph(player, true) end end) -- (once more: the game's own reset is slow on a big morph)
		return
	end
	edits[player] = edits[player] or {}
	if op == "hello" then
		remote:FireClient(player, "state", stateOf(player))
	elseif op == "set" and type(piece) == "string" and PIECES[piece] then
		local now = os.clock()
		if last[player] and now - last[player] < 0.05 then return end
		last[player] = now
		local edit = clean(s, x, y, z, t, r)
		if not edit then return end
		edits[player][piece] = edit
		apply(player.Character, piece, edit)
		dirty[player] = true
		task.delay(3, function() if dirty[player] then save(player) end end)
	elseif op == "reset" and type(piece) == "string" and PIECES[piece] then
		edits[player][piece] = nil
		apply(player.Character, piece, nil)
		dirty[player] = true
		remote:FireClient(player, "state", stateOf(player))
		task.delay(3, function() if dirty[player] then save(player) end end)
	elseif op == "resetall" then
		for name in pairs(edits[player]) do apply(player.Character, name, nil) end
		edits[player] = {}
		dirty[player] = true
		remote:FireClient(player, "state", stateOf(player))
		task.delay(3, function() if dirty[player] then save(player) end end)
	end
end)

local function setup(player)
	edits[player] = edits[player] or {}
	if okStore then
		local ok, data = pcall(function() return store:GetAsync("u" .. tostring(player.UserId)) end)
		if ok and type(data) == "table" then
			for piece, v in pairs(data) do
				if PIECES[piece] and type(v) == "table" then
					local edit = clean(v[1], v[2], v[3], v[4], v[5], v[6])
					if edit then edits[player][piece] = edit end
				end
			end
		end
	end
	if player.Character then watch(player, player.Character) end
	player.CharacterAdded:Connect(function(character) watch(player, character) end)
	applyAll(player)
	print("[morph-edit] " .. player.Name .. ": " .. (function() local n = 0 for _ in pairs(edits[player]) do n += 1 end return n end)() .. " saved edits")
end

Players.PlayerAdded:Connect(function(player) task.spawn(setup, player) end)
for _, player in ipairs(Players:GetPlayers()) do task.spawn(setup, player) end
Players.PlayerRemoving:Connect(function(player)
	if dirty[player] then save(player) end
	edits[player] = nil
end)
game:BindToClose(function() for player in pairs(dirty) do save(player) end end)
print("[morph-edit] ready")
