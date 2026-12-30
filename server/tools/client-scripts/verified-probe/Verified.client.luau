-- Prints what the client knows about the verified mark of each player
-- (admin panel, 5.13): CHARACTER_SCRIPTS=verified-probe.
local Players = game:GetService("Players")
task.wait(4)
for _, player in ipairs(Players:GetPlayers()) do
	print("[verified] " .. player.Name .. " HasVerifiedBadge " .. tostring(player.HasVerifiedBadge))
end
print("[verified] done")
-- The mark itself is the private-use character U+E000 next to the name, drawn
-- from Roblox's emoji font: show it in a label to see whether that font draws.
local gui = Instance.new("ScreenGui")
gui.Name = "VerifiedProbe"
gui.ResetOnSpawn = false
local label = Instance.new("TextLabel")
label.Size = UDim2.fromOffset(420, 60)
label.Position = UDim2.fromOffset(20, 120)
label.TextSize = 32
label.BackgroundColor3 = Color3.fromRGB(30, 30, 30)
label.TextColor3 = Color3.new(1, 1, 1)
label.Text = "mark [" .. utf8.char(0xE000) .. "] premium [" .. utf8.char(0xE001) .. "] robux [" .. utf8.char(0xE002) .. "]"
label.Parent = gui
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")
