-- Test only (tools/client-scripts/threesome): opens the Animations panel and asks the driver for screenshots, before and after pressing the
-- 3some button twice (the button's click handler is run through its signal's own connection by the attribute change the server would make).
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
task.wait(40)
print("[cliptest] config threesomeshot") -- (the driver presses the intro's Play)
task.wait(35)
local menu = me.PlayerGui:WaitForChild("Menu")
local anim = menu:WaitForChild("Animation")
menu.Enabled = true
anim.Position = UDim2.new(0.74, 0, 0.2, 0)
anim.Visible = true
task.wait(3)
local b = anim:FindFirstChild("ThreesomeButton")
print("[cliptest] shot three-1-off")
print("[threeshot] button", b and b.Text or "missing", b and tostring(b.AbsoluteSize) or "")
RS:WaitForChild("ReggieThreesome"):FireServer("mmf")
task.wait(2)
print("[threeshot] after mmf:", b and b.Text, me:GetAttribute("ReggieThreesome"))
print("[cliptest] shot three-2-mmf")
RS:WaitForChild("ReggieThreesome"):FireServer("mff")
task.wait(2)
print("[threeshot] after mff:", b and b.Text, me:GetAttribute("ReggieThreesome"))
print("[cliptest] shot three-3-mff")
task.wait(2)
print("[cliptest] done")
