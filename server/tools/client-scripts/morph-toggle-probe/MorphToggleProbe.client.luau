-- Test only (Morphs: ON / OFF, tools/server-scripts/morph-test/MorphToggleTest): the button under the Morph tab says ON, switching OFF and ON again
-- goes through the same remote its click sends. Lines start with "[toggletest]".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local say = function(...) print("[toggletest]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
if me.Name ~= "local" then task.wait(120) return end
task.wait(25)
local menu = me:WaitForChild("PlayerGui"):WaitForChild("Menu", 60)
local button = menu and menu:WaitForChild("Morph", 30):WaitForChild("MorphsToggle", 30)
say("button:", button and button.Text or "missing", "| beside Edit pieces:", tostring(menu.Morph:FindFirstChild("EditPieces") ~= nil))
task.wait(22) -- the server picks morphs at about 30 s + 9 s
local remote = RS:WaitForChild("ReggieMorphVisible", 30)
remote:FireServer(false)
task.wait(6)
say("button after OFF:", button and button.Text or "missing")
task.wait(26) -- the server resets the character
remote:FireServer(true)
task.wait(8)
say("button after ON:", button and button.Text or "missing")
say("done")
