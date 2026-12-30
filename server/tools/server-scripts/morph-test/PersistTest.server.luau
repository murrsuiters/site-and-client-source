-- Test only (tools/server-scripts/morph-persist): picks one morph through the menu's own path, then resets the character, which makes
-- the persistence script put the morph on again, and prints whether the morph's pieces are on the character each time
-- ("[persisttest]"). SERVER_TEST_SCRIPT=<this file>; morph-persist is added after it by server-pool. MORPH_CAT / MORPH_NAME below.
local Players = game:GetService("Players")
local SS = game:GetService("ServerStorage")
local CATEGORY, NAME, FRAME = "2", "PhysButt UV (Smaller", "2Green"
local say = function(...) print("[persisttest]", ...) end
while #Players:GetPlayers() < 1 do task.wait(1) end
local A = Players:GetPlayers()[1]
repeat task.wait(1) until A.Character and A.Character:FindFirstChild("HumanoidRootPart")
task.wait(30)
local menu = A:WaitForChild("PlayerGui"):WaitForChild("Menu", 90)
local function valueFor(frame)
	for _, d in ipairs(menu:GetDescendants()) do
		if d:IsA("StringValue") and d.Name == "Value" and d.Parent.Name == frame then return d end
	end
end
local template = SS.Morphs[CATEGORY]:FindFirstChild(NAME)
local expected = {}
for _, c in ipairs(template:GetChildren()) do
	if not c:IsA("LuaSourceContainer") and not c:IsA("ValueBase") then table.insert(expected, c.Name) end
end
local function report(label)
	local char = A.Character
	local parts = {}
	for _, n in ipairs(expected) do
		local piece = char and char:FindFirstChild(n)
		local count, seen = 0, 0
		if piece then
			for _, d in ipairs(piece:GetDescendants()) do
				if d:IsA("BasePart") then count += 1 if d.Transparency < 1 then seen += 1 end end
			end
		end
		table.insert(parts, string.format("%s %s (%d parts, %d visible)", n, piece and "on" or "MISSING", count, seen))
	end
	local v = valueFor(FRAME)
	say(label, "| slot value:", tostring(v and v.Value), "|", table.concat(parts, ", "))
end
say("morph", NAME, "pieces:", table.concat(expected, ","))
local v = valueFor(FRAME)
report("before picking")
v.Value = "" task.wait(0.05)
v.Value = NAME
task.wait(4)
report("picked through the menu")
for round = 1, 3 do
	A:LoadCharacter()
	task.wait(20)
	report("after reset " .. round)
end
say("done")
