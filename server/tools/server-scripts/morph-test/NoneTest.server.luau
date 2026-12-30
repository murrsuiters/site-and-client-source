-- Test only (tools/server-scripts/morph-persist, "None"): picks a butt (Green), a glow (Red), then sets Red to None and reports what is on the
-- character ("[nonetest]"): the butt should stay and the glow go; then Green to None, which takes the butt off.
local Players = game:GetService("Players")
local say = function(...) print("[nonetest]", ...) end
while #Players:GetPlayers() < 1 do task.wait(1) end
local A = Players:GetPlayers()[1]
repeat task.wait(1) until A.Character and A.Character:FindFirstChild("HumanoidRootPart")
local menu = A:WaitForChild("PlayerGui"):WaitForChild("Menu", 90)
local function slot(name)
	for _, root in ipairs({ "MorphComplex", "Accessories" }) do
		local f = menu:FindFirstChild(root)
		local h = f and f:FindFirstChild(name)
		if h and h:FindFirstChild("Value") then return h.Value end
	end
end
task.wait(30) -- the game's handler (6 s) and morph persist's first dressing
local function report(label)
	local c = A.Character
	local out = {}
	for _, n in ipairs({ "LowerL", "LowerR", "LowerStatic", "UpperL", "Rod", "Orbs", "HeadAcc" }) do table.insert(out, n .. "=" .. (c:FindFirstChild(n) and "yes" or "no")) end
	local hs = {}
	for _, h in ipairs(c:GetChildren()) do
		if h:IsA("Highlight") then table.insert(hs, string.format("%s(outline %.1f fill %.1f %s)", h.Name, h.OutlineTransparency, h.FillTransparency, tostring(h.FillColor))) end
	end
	say(label, "|", table.concat(out, " "), "| highlights:", table.concat(hs, ", ") ~= "" and table.concat(hs, ", ") or "none")
end
report("start")
slot("2Green").Value = "PhysButt UV (Smaller"
task.wait(3)
slot("4Blue").Value = "PhysBalls (Bigger)"
task.wait(3)
report("butt and balls picked")
slot("7Red").Value = "Pink Glow"
task.wait(3)
report("Pink Glow picked")
slot("7Red").Value = "None"
task.wait(3)
report("Red set to None (the glow should be gone, the butt stay)")
slot("4Blue").Value = "None"
task.wait(3)
report("Blue set to None (the balls should be gone)")
slot("2Green").Value = "None"
task.wait(3)
report("Green set to None (the butt should be gone)")
say("done")
