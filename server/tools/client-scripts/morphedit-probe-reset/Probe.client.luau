-- Test only: when the slot 4Blue goes from PhysBalls back to None (the game's own Reset Morph did that), asks the server for the
-- Reset Morph clean-up, as the Reset Morph button's click does.
local RS = game:GetService("ReplicatedStorage")
local me = game:GetService("Players").LocalPlayer
local slot = me:WaitForChild("PlayerGui"):WaitForChild("Menu", 120):WaitForChild("MorphComplex"):WaitForChild("4Blue"):WaitForChild("Value")
local seen = false
while true do
	if slot.Value == "PhysBalls" then seen = true end
	if seen and slot.Value == "None" then break end
	task.wait(0.2)
end
print("[resetprobe] slot back to None: asking")
RS:WaitForChild("ReggieMorphEdit", 30):FireServer("resetmorph")
