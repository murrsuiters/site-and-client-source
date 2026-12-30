-- Test only (tools/client-scripts/bot-size): opens the BOT Morph panel and asks the driver for a screenshot.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
task.wait(40)
print("[cliptest] config botsizeshot") -- (the driver presses the intro's Play)
task.wait(35)
local menu = me.PlayerGui:WaitForChild("Menu")
local panel = menu:WaitForChild("BOTMorph")
menu.Enabled = true
panel.Visible = true
print("[botshot] anchor", tostring(panel.AnchorPoint), "pos", tostring(panel.Position), "size", tostring(panel.Size))
panel.AnchorPoint = Vector2.new(1, 0.5)
panel.Position = UDim2.new(0.995, 0, 0.5, 0)
task.wait(3)
print("[cliptest] shot botsize-panel")
task.wait(2)
print("[cliptest] done")
