-- Test only (tools/server-scripts/morph-test/ScriptedKeysTest): shows the Q R C T buttons (as on a phone), then presses them through the
-- attribute the Morph tab listens to, one every 12 s, and prints the buttons' texts ("[keystest]").
local Players = game:GetService("Players")
local me = Players.LocalPlayer
me:SetAttribute("ReggieShowScriptedButtons", true)
local say = function(...) print("[keystest]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
if me.Name ~= "local" then return end
task.wait(60)
local menu = me:WaitForChild("PlayerGui"):WaitForChild("Menu")
local morph = menu:WaitForChild("Morph")
say("button under Morph:", morph:FindFirstChild("ScriptedKeysButton") and morph.ScriptedKeysButton.Text or "missing", "| panel:", tostring(menu:FindFirstChild("ReggieScriptedKeys") ~= nil))
for _, key in ipairs({ "Q", "R", "C", "T", "Q", "R" }) do
	task.wait(12)
	say("press", key)
	me:SetAttribute("ReggieScriptedPress", key)
	task.wait(0.2)
	me:SetAttribute("ReggieScriptedPress", nil)
end
say("done")
