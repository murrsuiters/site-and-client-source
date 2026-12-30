-- Test only (tools/server-scripts/bot-size, tools/client-scripts/bot-size-probe): gives the first player a bot (a copy of the game's bot template named
-- <name>Bot, with bot1enabled on) and prints its scale every 5 s ("[bottest]").
local Players = game:GetService("Players")
local say = function(...) print("[bottest]", ...) end
while #Players:GetPlayers() < 1 do task.wait(1) end
local p = Players:GetPlayers()[1]
repeat task.wait(1) until p.Character and p:FindFirstChild("PlayerGui")
task.wait(20)
local one = p:FindFirstChild("bot1enabled")
if not one then one = Instance.new("BoolValue") one.Name = "bot1enabled" one.Parent = p end
one.Value = true
local template = game:GetService("ServerStorage"):FindFirstChild("BOTTemplate")
local bot = template and template:Clone()
if not bot then say("no BOTTemplate") return end
bot.Name = p.Name .. "Bot"
bot.Parent = workspace
if bot:IsA("Model") and p.Character then bot:PivotTo(p.Character:GetPivot() * CFrame.new(3, 0, 0)) end
say("bot made", bot.Name, "scale", bot:GetScale())
for i = 1, 40 do
	task.wait(5)
	local b = workspace:FindFirstChild(p.Name .. "Bot")
	say(i * 5, "bot scale", b and string.format("%.2f", b:GetScale()) or "none", "player attr", tostring(p:GetAttribute("ReggieBotSize")), "CurrentScale", tostring(b and b:GetAttribute("CurrentScale")))
end
