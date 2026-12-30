-- Test only (tools/server-scripts/anim-groups-test/GroupsPlayTest): the first player plays animations through the game's own remote, 24 s apart:
-- a set for two (rocat9m), a set for three (Spitroast F), then with the Threesome setting 2 male + 1 female an animation for two.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
if me.Name ~= "local" then return end
local say = function(...) print("[groupstest]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
repeat task.wait(1) until #Players:GetPlayers() >= 3
task.wait(45)
local api = RS:WaitForChild("LocalScriptAPI")
local function play(name)
	say("play", name)
	local ok, err = pcall(function() return api.PlayAnimation:InvokeServer(name, me.Character) end)
	if not ok then say("error", tostring(err)) end
end
play("rocat9m")
task.wait(24)
play("Spitroast F")
task.wait(24)
RS:WaitForChild("ReggieThreesome"):FireServer("mmf")
task.wait(1)
play("BedSideDoggy2 ")
task.wait(24)
RS:WaitForChild("ReggieThreesome"):FireServer("mff")
task.wait(1)
play("BedSideDoggy2 ")
task.wait(24)
say("done")
