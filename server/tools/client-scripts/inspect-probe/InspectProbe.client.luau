-- Test only: opens Roblox's Examine Avatar (Inspect and Buy) on the local player.
local Players = game:GetService("Players")
local GuiService = game:GetService("GuiService")
task.wait(8)
local ok, err = pcall(function() GuiService:InspectPlayerFromUserId(Players.LocalPlayer.UserId) end)
print("[inspect] opened", ok, err)
