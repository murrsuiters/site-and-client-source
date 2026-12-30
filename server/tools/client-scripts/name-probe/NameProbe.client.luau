-- Test only (4.7): the local player's names as the client sees them.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local character = me.Character or me.CharacterAdded:Wait()
local humanoid = character:WaitForChild("Humanoid", 10)
task.wait(2)
print(string.format("[names] name=%s display=%s humanoid=%s", me.Name, me.DisplayName, humanoid and humanoid.DisplayName or "?"))
