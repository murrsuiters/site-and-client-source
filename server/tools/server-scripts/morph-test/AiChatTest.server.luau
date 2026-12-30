-- Test only (tools/client-scripts/rooms-chat, the AI bot's lines): "local" is put in a room's chat, "Player2" stays public. After a while the
-- server sends everyone what the game's AIBotChatController sends for local's bot: a reply and the "no API key" error. The room's chat
-- shows both for local only.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
while #Players:GetPlayers() < 2 do task.wait(1) end
local A = Players:FindFirstChild("local")
local chatEvent = RS:WaitForChild("ChatEvent", 60)
task.wait(75)
A:SetAttribute("ReggieChatRoom", "Test Room")
A:SetAttribute("ReggieChatScope", "room:test")
task.wait(8)
for _, p in ipairs(Players:GetPlayers()) do
	chatEvent:FireClient(p, "localBot", A.DisplayName .. "'s Bot", "hello from the bot", "All", Color3.fromRGB(180, 180, 255), "AI", Color3.fromRGB(255, 100, 255))
	chatEvent:FireClient(p, "localBot", A.DisplayName .. "'s Bot", "Error: Please enter your API Key in the settings menu.", "All", Color3.fromRGB(180, 180, 255), "AI", Color3.fromRGB(255, 100, 255))
end
