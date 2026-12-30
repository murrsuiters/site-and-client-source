-- GOATED(ECH): the AI bot features are taken out of the game.
--
-- The place has an AI chat for the animation bots: ServerScriptService.AIBotChatController answered players' chat as their bot with
-- replies from an outside AI service (openrouter.ai, with an API key the player typed in), set up from the "Ai settings" button in
-- Settings (StarterGui.Settings.SETTINGS.ScrollingFrame["Ai settings"]) and its window StarterGui.CustomAISettingsGui, through
-- ReplicatedStorage.AISettingsEvent. All of it is removed when the server starts (a destroyed script stops in this engine), before anyone
-- joins, so no player gets the button or the window. The bots themselves (the animation partners) stay.
local ServerScriptService = game:GetService("ServerScriptService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local StarterGui = game:GetService("StarterGui")
local Players = game:GetService("Players")

local removed = {}
local function remove(instance: Instance?)
	if instance and instance.Parent then
		table.insert(removed, instance:GetFullName())
		instance:Destroy()
	end
end

remove(ServerScriptService:FindFirstChild("AIBotChatController"))
remove(StarterGui:FindFirstChild("CustomAISettingsGui"))
local function settingsButton(root: Instance?): Instance?
	local settings = root and root:FindFirstChild("Settings")
	local window = settings and settings:FindFirstChild("SETTINGS")
	local list = window and window:FindFirstChild("ScrollingFrame")
	return list and list:FindFirstChild("Ai settings")
end
remove(settingsButton(StarterGui))
remove(ReplicatedStorage:FindFirstChild("AISettingsEvent"))

-- (a player already in when this ran: their copies go too)
local function clean(player: Player)
	local gui = player:FindFirstChildOfClass("PlayerGui")
	if not gui then return end
	remove(gui:FindFirstChild("CustomAISettingsGui"))
	remove(settingsButton(gui))
end
for _, p in ipairs(Players:GetPlayers()) do clean(p) end
-- (the controller may have made the event again while it was starting)
task.delay(2, function() remove(ReplicatedStorage:FindFirstChild("AISettingsEvent")) end)

print("[no-ai-bots] removed: " .. (#removed > 0 and table.concat(removed, ", ") or "nothing (already gone)"))
