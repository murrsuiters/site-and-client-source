-- The Cmdr window (tools/server-scripts/cmdr): only for @reggie. The server marks that account's Player with the attribute
-- CmdrAdmin; everyone else's copy of this script ends at once. F2 or ; opens the console. What a command may do is decided on
-- the server (a BeforeRun hook refuses everybody but @reggie), not here.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
for _ = 1, 40 do
	if me:GetAttribute("CmdrAdmin") then break end
	task.wait(0.5)
end
if not me:GetAttribute("CmdrAdmin") then return end
local ok, Cmdr = pcall(function() return require(ReplicatedStorage:WaitForChild("CmdrClient", 60)) end)
if not ok then
	warn("[cmdr] client: " .. tostring(Cmdr))
	return
end
Cmdr:SetActivationKeys({ Enum.KeyCode.F2, Enum.KeyCode.Semicolon })
print("[cmdr] console ready: F2 or ;")
