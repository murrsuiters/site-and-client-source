-- Test only: opens the Menu, its Morph tab and the Edit pieces panel (after the intro and the morph) and asks the driver for a screenshot.
local RS = game:GetService("ReplicatedStorage")
task.wait(40)
print("[cliptest] config editshot") -- (the driver presses the intro's Play)
task.wait(30)
RS:SetAttribute("MorphEditTest", "open")
task.wait(6)
print("[cliptest] shot edit-1-panel")
