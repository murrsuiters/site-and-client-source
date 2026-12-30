-- Chat for the Rooms (tools/server-scripts/rooms): GOATED(ECH)'s own chat (CustomChat, StarterGui.ChatGui) sends every
-- message to every player, so each client decides what to show. A player is either in the public chat (the Beach and the
-- other public maps the Teleports menu goes to) or in a room's chat; the server keeps that on each Player as the attribute
-- ReggieChatScope ("public" or "room:<id>"; nothing = public) and the room's name as ReggieChatRoom.
--   - Going into a room clears the chat and says  System: You have joined "<room name>"!  Going back to a public map
--     (Teleports menu, Leave room, respawning) clears it and says  System: In public chat.
--   - A message in the "All" tab is only shown if its sender is in the same chat as this player. The sender is found by
--     the name on the message: their display name, or the name they chose with /n (attribute ReggieChatName).
--     The join/leave notices (no name) are public chat only. Whispers, team chat and System lines are not touched.
--   - A player's AI bot ("<display name>'s Bot", the "AI" tag; the game's AIBotChatController sends its replies to everybody) is
--     shown in its owner's chat only, so a bot talking in a room is not read in the public chat. The bot's setup errors (no API key,
--     no connection) are only shown to the owner.
-- Done on the client because the chat's server script is part of the place: this changes the chat's ChannelManager
-- module (shared by the chat window's own script) in this client only.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local RED = Color3.fromRGB(255, 50, 50)
local patched = setmetatable({}, { __mode = "k" }) -- ChannelManager table -> the function it had
local current -- the ChannelManager in use

local function scopeOf(player)
	local scope = player:GetAttribute("ReggieChatScope")
	return type(scope) == "string" and scope ~= "" and scope or "public"
end

-- Everyone whose chat lines carry this name (usually one player).
local function sendersOf(name)
	local found = {}
	for _, p in ipairs(Players:GetPlayers()) do
		local custom = p:GetAttribute("ReggieChatName")
		local shown = type(custom) == "string" and custom ~= "" and custom or p.DisplayName
		if shown == name then table.insert(found, p) end
	end
	return found
end

-- The players an AI bot's name belongs to: "<display name>'s Bot" with the "AI" tag.
local function botOwners(displayName, tagText)
	if tagText ~= "AI" then return nil end
	local owner = displayName:match("^(.*)'s Bot$")
	if not owner then return nil end
	local found = {}
	for _, p in ipairs(Players:GetPlayers()) do
		if p.DisplayName == owner then table.insert(found, p) end
	end
	return found
end

local function wanted(channel, displayName, tagText, message)
	if channel ~= "All" then return true end
	local mine = scopeOf(me)
	local owners = botOwners(displayName, tagText)
	if owners then
		local text = tostring(message or "")
		local setup = text:find("^Error: Please enter your API Key") or text:find("^%[Error%]")
		for _, p in ipairs(owners) do
			if p == me then return true end -- its owner always sees it
		end
		if setup then return false end -- (not the owner's business)
		if #owners == 0 then return true end -- the owner is not here (any more): leave it be
		for _, p in ipairs(owners) do
			if scopeOf(p) == mine then return true end
		end
		return false
	end
	if displayName == "" then
		-- the join / leave notices and the welcome line: public chat only
		return mine == "public"
	end
	if displayName == "System" then return true end
	local senders = sendersOf(displayName)
	if #senders == 0 then return true end -- not someone we know: leave it be
	for _, p in ipairs(senders) do
		if scopeOf(p) == mine then return true end
	end
	return false
end

local function patch(manager)
	if patched[manager] then return end
	local original = manager.AddMessageToChannel
	patched[manager] = original
	manager.AddMessageToChannel = function(self, channel, displayName, message, color, tagText, tagColor)
		if not wanted(channel, displayName, tagText, message) then return end
		return original(self, channel, displayName, message, color, tagText, tagColor)
	end
end

-- A System line of our own (like the server's "Type /help" one), after clearing the "All" tab.
local function announce(text)
	local manager = current
	local original = manager and patched[manager]
	if not original then return end
	manager:SwitchChannel("All")
	manager:ClearCurrentChannelMessages()
	original(manager, "All", "", text, RED, "System", RED)
end

local function hook(chatGui)
	local module = chatGui:WaitForChild("ChannelManager", 30)
	if not module then return end
	local ok, manager = pcall(require, module)
	if not ok or type(manager) ~= "table" then return end
	patch(manager)
	current = manager
end

task.spawn(function()
	local chatGui = gui:WaitForChild("ChatGui", 180)
	if chatGui then hook(chatGui) end
end)
-- (if the chat window is built again, e.g. when the character respawns, patch the new one)
gui.ChildAdded:Connect(function(child)
	if child.Name == "ChatGui" then task.spawn(hook, child) end
end)

local last = scopeOf(me)
me:GetAttributeChangedSignal("ReggieChatScope"):Connect(function()
	local scope = scopeOf(me)
	if scope == last then return end
	last = scope
	if scope == "public" then
		announce("In public chat.")
	else
		-- (the room's name is set just before the scope; give it a moment if it hasn't arrived)
		local name = me:GetAttribute("ReggieChatRoom")
		local waited = 0
		while (type(name) ~= "string" or name == "") and waited < 1 do
			task.wait(0.1)
			waited += 0.1
			name = me:GetAttribute("ReggieChatRoom")
		end
		announce('You have joined "' .. tostring(name) .. '"!')
	end
end)
