-- Mute, block and report for GOATED(ECH)'s own chat (StarterGui.ChatGui), as chat commands:
--   /mute Name      hide what a player says in the public chat        /unmute Name
--   /block Name     mute, and hide their whispers and room invites    /unblock Name
--   /report Name why   send a report about a player (kept by the game server)
--   /muted          who is muted and blocked
-- Name is the player's display name or user name (the start of it is enough when only one player fits). The lists are kept
-- for the player between visits (the game server saves them with tools/server-scripts/rooms, ReggieRooms.Prefs) and
-- others see nothing of it. The chat window's ChannelManager module (shared with its own script) is changed in this client
-- only: its AddMessageToChannel drops what a muted or blocked player says, and Commands.tryRun answers these commands.
-- RoomsUI reads the attribute ReggieBlockedIds on the local Player (a comma list of user ids) to ignore their invites.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local RED, PINK = Color3.fromRGB(255, 50, 50), Color3.fromRGB(255, 200, 200)
local muted, blocked = {}, {} -- user id -> true
local prefs -- the Prefs remote (when the rooms script is running)
local manager, commands, original

local function sendList(key, set)
	local list = {}
	for id in pairs(set) do table.insert(list, id) end
	table.sort(list)
	if prefs then prefs:FireServer("save", key, list) end
	if key == "blocked" then me:SetAttribute("ReggieBlockedIds", table.concat(list, ",")) end
end

-- A System line in the chat (like the server's own), in the tab being read.
local function say(text, color)
	if not manager or not original then return end
	local tab = manager:GetActiveChannel() or "All"
	original(manager, tab, "", text, color or PINK, "System", color or PINK)
end

local function shownName(p)
	return p.DisplayName ~= "" and p.DisplayName or p.Name
end

-- Players whose chat lines carry this name (their display name, or the /n name kept in ReggieChatName).
local function sendersOf(name)
	local found = {}
	for _, p in ipairs(Players:GetPlayers()) do
		local custom = p:GetAttribute("ReggieChatName")
		local shown = type(custom) == "string" and custom ~= "" and custom or p.DisplayName
		if shown == name then table.insert(found, p) end
	end
	return found
end

-- The player a command means: exact display or user name first, then the start of one; nil and a reason when none or several.
local function findPlayer(query)
	query = (query or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
	if query == "" then return nil, "Say which player." end
	local exact, partial = {}, {}
	for _, p in ipairs(Players:GetPlayers()) do
		if p ~= me then
			local n, d = p.Name:lower(), (p.DisplayName:gsub("\u{E000}", "")):gsub("%s+$", ""):lower() -- (a verified name ends with a check mark)
			if n == query or d == query then table.insert(exact, p)
			elseif n:sub(1, #query) == query or d:sub(1, #query) == query then table.insert(partial, p) end
		end
	end
	local list = #exact > 0 and exact or partial
	if #list == 0 then return nil, "No player here called '" .. query .. "'." end
	if #list > 1 then return nil, "More than one player fits '" .. query .. "': be more exact." end
	return list[1]
end

local function nameOfId(id)
	local p = Players:GetPlayerByUserId(id)
	return p and shownName(p) or ("user " .. id)
end

local function listNames(set)
	local names = {}
	for id in pairs(set) do table.insert(names, nameOfId(id)) end
	table.sort(names)
	return #names > 0 and table.concat(names, ", ") or "nobody"
end

local HELP = {
	"/mute Name, /unmute Name: hide a player's public chat",
	"/block Name, /unblock Name: also hide their whispers and room invites",
	"/report Name why: tell the game's owners about a player",
	"/muted: who you have muted and blocked",
}

local handlers = {}
function handlers.mute(arg)
	local p, why = findPlayer(arg)
	if not p then return say(why, RED) end
	muted[p.UserId] = true
	sendList("muted", muted)
	say("Muted " .. shownName(p) .. ". /unmute " .. shownName(p) .. " to hear them again.")
end
function handlers.unmute(arg)
	local p, why = findPlayer(arg)
	if not p then return say(why, RED) end
	muted[p.UserId] = nil
	sendList("muted", muted)
	say("Unmuted " .. shownName(p) .. (blocked[p.UserId] and " (they are still blocked)." or "."))
end
function handlers.block(arg)
	local p, why = findPlayer(arg)
	if not p then return say(why, RED) end
	blocked[p.UserId] = true
	sendList("blocked", blocked)
	say("Blocked " .. shownName(p) .. ": you won't see their chat, whispers or room invites. /unblock " .. shownName(p) .. " to undo.")
end
function handlers.unblock(arg)
	local p, why = findPlayer(arg)
	if not p then return say(why, RED) end
	blocked[p.UserId] = nil
	sendList("blocked", blocked)
	say("Unblocked " .. shownName(p) .. ".")
end
function handlers.report(arg)
	local name, reason = (arg or ""):match("^%s*(%S+)%s*(.-)%s*$")
	local p, why = findPlayer(name)
	if not p then return say(why, RED) end
	if not prefs then return say("Reporting isn't available here.", RED) end
	prefs:FireServer("report", p.UserId, reason)
end
function handlers.muted()
	say("Muted: " .. listNames(muted) .. ". Blocked: " .. listNames(blocked) .. ".")
end

-- Does a message from this name, in this tab, get shown?
local function wanted(channel, displayName)
	if channel == "System" or displayName == "System" then return true end
	if channel == "All" or channel == "Team" then
		if displayName == "" then return true end
		for _, p in ipairs(sendersOf(displayName)) do
			if muted[p.UserId] or blocked[p.UserId] then return false end
		end
		return true
	end
	-- a whisper tab is named after the other player
	for _, p in ipairs(sendersOf(channel)) do
		if blocked[p.UserId] then return false end
	end
	return true
end

local function hook(chatGui)
	local m = chatGui:WaitForChild("ChannelManager", 30)
	local c = chatGui:WaitForChild("Commands", 30)
	if not m or not c then return end
	local okM, mod = pcall(require, m)
	local okC, cmd = pcall(require, c)
	if not okM or not okC or type(mod) ~= "table" or type(cmd) ~= "table" then return end
	if mod.__reggieSafety then manager, commands = mod, cmd return end
	mod.__reggieSafety = true
	manager, commands = mod, cmd
	local add = mod.AddMessageToChannel
	original = add
	mod.AddMessageToChannel = function(self, channel, displayName, message, color, tagText, tagColor)
		if not wanted(channel, displayName) then return end
		return add(self, channel, displayName, message, color, tagText, tagColor)
	end
	-- a whisper tab is not even made for a blocked player
	local create = mod.CreateChannel
	mod.CreateChannel = function(self, name)
		if name ~= "All" and name ~= "System" and name ~= "Team" then
			for _, p in ipairs(sendersOf(name)) do
				if blocked[p.UserId] then return end
			end
		end
		return create(self, name)
	end
	local tryRun = cmd.tryRun
	cmd.tryRun = function(inputText, context)
		local word, rest = inputText:match("^/(%a+)%s*(.*)$")
		if word and handlers[word:lower()] then
			handlers[word:lower()](rest)
			return true
		end
		return tryRun(inputText, context)
	end
	-- /help lists them too
	local help = cmd.registry and cmd.registry.help
	if help and help.handler then
		local old = help.handler
		help.handler = function(args, ctx)
			old(args, ctx)
			for _, line in ipairs(HELP) do ctx.addMessage("System", line, RED, ctx.channelManager:GetActiveChannel()) end
		end
	end
end

task.spawn(function()
	local g = gui:WaitForChild("ChatGui", 180)
	if g then hook(g) end
end)
gui.ChildAdded:Connect(function(child)
	if child.Name == "ChatGui" then task.spawn(hook, child) end
end)

-- What this player kept from earlier visits, and what the server says about a report.
task.spawn(function()
	local folder = RS:WaitForChild("ReggieRooms", 240)
	prefs = folder and folder:WaitForChild("Prefs", 60)
	if not prefs then return end
	prefs.OnClientEvent:Connect(function(op, a)
		if op == "load" and type(a) == "table" then
			muted, blocked = {}, {}
			for _, id in ipairs(a.muted or {}) do muted[id] = true end
			for _, id in ipairs(a.blocked or {}) do blocked[id] = true end
			me:SetAttribute("ReggieBlockedIds", table.concat(a.blocked or {}, ","))
			me:SetAttribute("ReggieSafetyLoaded", true)
		elseif op == "note" and type(a) == "string" then
			say(a)
		end
	end)
	prefs:FireServer("hello")
end)
