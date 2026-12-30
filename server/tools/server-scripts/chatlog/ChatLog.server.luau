-- Every chat message, for the admin panel's chat monitor (website/src/chatlog.js). The chat server (ServerScriptService.ChatService)
-- gets each message as ChatEvent:FireServer({ Text, Type = "All" | "Team" | "Private", To }); this listens next to it and prints one line
-- per message, "[chatlog] {json}", which the host's server pool turns into a call to the public site (gameserver/server-pool.mjs).
-- Public chat, a room's chat (the sender's ReggieChatScope says which room, tools/server-scripts/rooms) and whispers all pass here.
-- The JSON escapes every newline, so a message can't make a line of its own.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local HttpService = game:GetService("HttpService")

local chat = ReplicatedStorage:WaitForChild("ChatEvent", 120)
if not chat then
	warn("[chatlog] the chat server has no ChatEvent: nothing is logged")
	return
end

local function clip(value, n)
	return string.sub(tostring(value or ""), 1, n)
end

chat.OnServerEvent:Connect(function(player, data)
	if typeof(data) ~= "table" or typeof(data.Text) ~= "string" or data.Text == "" then return end
	local kind = string.lower(clip(data.Type, 10))
	if kind ~= "all" and kind ~= "team" and kind ~= "private" then return end
	local entry = {
		at = os.time() * 1000,
		uid = player.UserId,
		name = clip(player.Name, 40),
		dn = clip(player.DisplayName, 60),
		kind = kind,
		scope = clip(player:GetAttribute("ReggieChatScope") or "public", 40),
		room = clip(player:GetAttribute("ReggieChatRoom") or "", 60),
		text = clip(data.Text, 500),
	}
	if kind == "private" then
		-- The recipient as the chat server finds them (a Player's name); their display name is easier to read.
		local target = Players:FindFirstChild(tostring(data.To))
		entry.to = clip(target and target.DisplayName ~= "" and (target.DisplayName .. " (" .. target.Name .. ")") or data.To, 60)
	end
	local ok, line = pcall(HttpService.JSONEncode, HttpService, entry)
	if ok then print("[chatlog] " .. line) end
end)
