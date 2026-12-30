-- GOATED(ECH): what a player set in the Settings tab (and the Tags button, the theme...) is kept between visits.
-- This script is the store: shared.ReggieSettings.get(key, default) and .set(key, value), both for the game's own toggle scripts (the
-- server script tools/server-scripts/settings-persist adds these calls to them) and for ours. The values are kept by the game server in
-- the player's prefs document (ReggieRooms.Prefs, key "settings": "key=value" lines, DataStore "ReggiePlayerPrefs", tools/server-scripts/rooms).
-- get() waits (at most 6 s) for the saved values to arrive and gives the default if they don't; a value is saved 2 s after it is set.
local RS = game:GetService("ReplicatedStorage")

local values = {} -- key -> string
local loaded = false
local prefs
local saving = false

local function lines()
	local list = {}
	for key, value in pairs(values) do table.insert(list, key .. "=" .. value) end
	table.sort(list)
	return list
end

local function save()
	if saving then return end
	saving = true
	task.delay(2, function()
		-- (never before the saved values are in: the list sent replaces the saved one)
		local waited = 0
		while not loaded and waited < 200 do task.wait(0.1) waited += 1 end
		saving = false
		if prefs and loaded then prefs:FireServer("save", "settings", lines()) end
	end)
end

local Store = {}
function Store.get(key, default)
	local waited = 0
	while not loaded and waited < 120 do task.wait(0.05) waited += 1 end
	local v = values[key]
	if v == nil then return default end
	if type(default) == "boolean" then return v == "true" end
	if type(default) == "number" then return tonumber(v) or default end
	return v
end
function Store.set(key, value)
	values[key] = tostring(value)
	save()
end
shared.ReggieSettings = Store

task.spawn(function()
	local folder = RS:WaitForChild("ReggieRooms", 240)
	prefs = folder and folder:WaitForChild("Prefs", 60)
	if not prefs then loaded = true return end
	prefs.OnClientEvent:Connect(function(op, doc)
		if op ~= "load" or type(doc) ~= "table" or loaded then return end
		for _, line in ipairs(doc.settings or {}) do
			local key, value = tostring(line):match("^([^=]+)=(.*)$")
			if key and values[key] == nil then values[key] = value end -- (a value set before the answer came wins)
		end
		loaded = true
		print("[settings-store] " .. #lines() .. " saved settings loaded")
	end)
	prefs:FireServer("hello")
	task.delay(8, function() if not loaded then loaded = true print("[settings-store] no answer: defaults") end end)
end)
