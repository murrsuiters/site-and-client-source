-- Test only: prints whether body-clip and the Settings switches for it are present (they should not be since 2026-12-08).
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
task.wait(70)
local scripts = {}
for _, s in ipairs(me:WaitForChild("PlayerScripts"):GetChildren()) do table.insert(scripts, s.Name) end
local list = gui:FindFirstChild("Settings") and gui.Settings:FindFirstChild("SETTINGS") and gui.Settings.SETTINGS:FindFirstChild("ScrollingFrame")
local zz = {}
if list then for _, c in ipairs(list:GetChildren()) do if c.Name:sub(1, 2) == "zz" then table.insert(zz, c.Name) end end end
print("[bcoff] PlayerScripts:", table.concat(scripts, ","), "| zz buttons in Settings:", table.concat(zz, ",") == "" and "none" or table.concat(zz, ","), "| anchor button:", gui:FindFirstChild("Menu") and "menu ok" or "no menu")
