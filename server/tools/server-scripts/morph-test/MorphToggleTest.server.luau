-- Test only (tools/server-scripts/morph-persist, "Morphs: ON / OFF"): picks a butt (Green), balls (Blue) and a glow (Red) through the menu,
-- then waits until the player has switched the morphs OFF (tools/client-scripts/morph-toggle-probe does), resets the character
-- (they must stay off) and prints what is on it ("[toggletest]"). morph-persist is added after this by server-pool.
local Players = game:GetService("Players")
local say = function(...) print("[toggletest]", ...) end
local BODY_TYPE = "kan body test" -- (nil: the first other than None)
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
local function pieces()
	local names = {}
	for _, ch in ipairs(A.Character and A.Character:GetChildren() or {}) do if ch:IsA("Model") or ch:IsA("Folder") then table.insert(names, ch.Name) end end
	table.sort(names)
	return table.concat(names, ",")
end
local function report(label)
	say(label, "| pieces:", pieces())
	local c = A.Character
	local out = {}
	for _, n in ipairs({ "LowerL", "LowerR", "LowerStatic", "UpperL", "Rod", "Orbs", "HeadAcc" }) do table.insert(out, n .. "=" .. (c and c:FindFirstChild(n) and "yes" or "no")) end
	local hs = 0
	for _, h in ipairs(c and c:GetChildren() or {}) do if h:IsA("Highlight") and h.OutlineTransparency < 1 then hs += 1 end end
	say(label, "|", table.concat(out, " "), "| visible glow:", hs, "| Green:", slot("2Green").Value, "Blue:", slot("4Blue").Value, "Red:", slot("7Red").Value, "| off:", tostring(A:GetAttribute("ReggieMorphsOff")))
end
task.wait(30) -- the game's handler and morph persist's first dressing
do
	local m6 = game:GetService("ServerStorage"):FindFirstChild("Morphs") and game:GetService("ServerStorage").Morphs:FindFirstChild("6")
	local names = {}
	for _, c in ipairs(m6 and m6:GetChildren() or {}) do table.insert(names, c.Name) end
	say("body types (Morphs.6):", table.concat(names, " | "))
	local s6 = slot("6Yellow")
	say("slot 6 value at start:", s6 and s6.Value or "missing")
	local pick = BODY_TYPE
	if not pick then for _, n in ipairs(names) do if n ~= "None" and n ~= (s6 and s6.Value) then pick = n break end end end
	local tpl = m6 and m6:FindFirstChild(pick or "")
	local own = {}
	for _, c in ipairs(tpl and tpl:GetChildren() or {}) do table.insert(own, c.Name) end
	say("body type", pick, "has pieces:", table.concat(own, ","))
	if s6 and pick then s6.Value = pick task.wait(3) say("picked body type", pick) end
end
slot("2Green").Value = "PhysButt UV (Smaller"
task.wait(3)
slot("4Blue").Value = "PhysBalls (Bigger)"
task.wait(3)
slot("7Red").Value = "Pink Glow"
task.wait(3)
report("picked (all on)")
repeat task.wait(0.5) until A:GetAttribute("ReggieMorphsOff") == true
task.wait(8)
report("switched OFF (butt and balls gone, glow stays)")
A:LoadCharacter()
task.wait(15)
report("after a reset while OFF (still off)")
repeat task.wait(0.5) until A:GetAttribute("ReggieMorphsOff") == false
task.wait(10)
report("switched ON again")
say("done")
