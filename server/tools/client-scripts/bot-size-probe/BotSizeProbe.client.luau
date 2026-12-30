-- Test only (tools/server-scripts/bot-size-test): sends bot sizes the way the box would: 1.3, then 9 (the limit is 1.5), then 0.1 (the limit is 0.8).
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local _ = me.Character or me.CharacterAdded:Wait()
if me.Name ~= "local" then return end
task.wait(60)
local panel = me.PlayerGui:WaitForChild("Menu"):WaitForChild("BOTMorph")
print("[bottest] size box:", panel:FindFirstChild("BotSize") and panel.BotSize.PlaceholderText or "missing")
for _, n in ipairs({ 1.3, 9, 0.1 }) do
	me:SetAttribute("ReggieBotSizeTest", n)
	print("[bottest] sent", n)
	task.wait(10)
end
