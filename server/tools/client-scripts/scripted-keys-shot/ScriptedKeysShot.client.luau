-- Test only (phone-sized screenshots of the Morph tab and the Scripted keys panel; tools/server-scripts/morph-test/ScriptedKeysTest puts Knot 3
-- on): asks the driver for screenshots once the rod is on.
local RS = game:GetService("ReplicatedStorage")
local me = game:GetService("Players").LocalPlayer
task.wait(40)
print("[cliptest] config keysshot") -- (the driver presses the intro's Play)
task.wait(45)
RS:SetAttribute("MorphEditTest", "open")
task.wait(5)
local function light()
	local h = me.Character and me.Character:FindFirstChild("ReggiePieceHighlight")
	return h and ("highlight on " .. tostring(h.Adornee and h.Adornee.Name)) or "no highlight"
end
print("[cliptest] shot keys-1-morph-panel")
print("[lighttest] edit panel open:", light())
task.wait(2)
RS:SetAttribute("MorphEditTest", "close")
task.wait(1)
RS:SetAttribute("MorphKeysTest", "open")
task.wait(5)
print("[cliptest] shot keys-2-keys-panel")
print("[lighttest] edit panel closed:", light())
task.wait(2)
print("[cliptest] done")
