-- Test only (tools/server-scripts/morph-persist): just joins and prints, a few times, which slots hold what and whether the pieces of
-- the morph in slot 2 (Bottom) and 4 (Happy key) are on the character ("[joinreport]"): what a rejoin puts back.
local Players = game:GetService("Players")
local SS = game:GetService("ServerStorage")
local say = function(...) print("[joinreport]", ...) end
while #Players:GetPlayers() < 1 do task.wait(1) end
local A = Players:GetPlayers()[1]
repeat task.wait(1) until A.Character and A.Character:FindFirstChild("HumanoidRootPart")
local t0 = os.clock()
local function watch(char)
	local function describe(c)
		local kinds = {}
		for _, d in ipairs(c:GetDescendants()) do if d:IsA("BasePart") or d:IsA("LuaSourceContainer") then table.insert(kinds, d.ClassName .. ":" .. d.Name) end end
		return table.concat(kinds, ",")
	end
	char.ChildAdded:Connect(function(c)
		if c.Name == "LowerL" then say(string.format("%.2f", os.clock() - t0), "ADDED LowerL (", describe(c), ")") task.defer(function() say(string.format("%.2f", os.clock() - t0), "   a moment later LowerL (", describe(c), ")") end) end
	end)
	char.ChildRemoved:Connect(function(c) if c.Name == "LowerL" then say(string.format("%.2f", os.clock() - t0), "REMOVED LowerL") end end)
end
watch(A.Character)
A.CharacterAdded:Connect(function(c) say(string.format("%.2f", os.clock() - t0), "NEW CHARACTER") watch(c) end)
local menu = A:WaitForChild("PlayerGui"):WaitForChild("Menu", 90)
local FOLDER = { ["1Pink"] = "1", ["2Green"] = "2", ["3Purple"] = "3", ["4Blue"] = "4", ["5Orange"] = "5", ["6Yellow"] = "6", ["7Red"] = "7", ["8Cyan"] = "8", ["Customize 1"] = "9", ["Customize 2"] = "10" }
local function report(label)
	local out = {}
	for _, d in ipairs(menu:GetDescendants()) do
		if d:IsA("StringValue") and d.Name == "Value" and FOLDER[d.Parent.Name] and d.Parent.Parent.Name == "MorphComplex" and d.Value ~= "" and d.Value ~= "None" then
			local template = SS.Morphs[FOLDER[d.Parent.Name]]:FindFirstChild(d.Value)
			local pieces = {}
			for _, c in ipairs(template and template:GetChildren() or {}) do
				if not c:IsA("LuaSourceContainer") and not c:IsA("ValueBase") then
					local piece = A.Character:FindFirstChild(c.Name)
					local visible = 0
					for _, p in ipairs(piece and piece:GetDescendants() or {}) do if p:IsA("BasePart") and p.Transparency < 1 then visible += 1 end end
					table.insert(pieces, c.Name .. (piece and ("(" .. visible .. ")") or "(MISSING)"))
				end
			end
			table.insert(out, d.Parent.Name .. "=" .. d.Value .. " [" .. table.concat(pieces, ",") .. "]")
		end
	end
	say(label, "|", table.concat(out, " ; "))
end
local function templateReport(label)
	local t = SS.Morphs["2"]:FindFirstChild("PhysButt UV (Smaller")
	local kinds = {}
	for _, d in ipairs(t and t.LowerL:GetDescendants() or {}) do table.insert(kinds, d.ClassName .. ":" .. d.Name) end
	say(label, "template LowerL ->", table.concat(kinds, ", "))
end
templateReport("at start")
local function dump(name)
	local piece = A.Character:FindFirstChild(name)
	for _, p in ipairs(piece and piece:GetDescendants() or {}) do
		if p:IsA("BasePart") then say("  ", name, p.Name, p.ClassName, "transparency", p.Transparency, "size", tostring(p.Size)) end
	end
end
for i = 1, 3 do
	task.wait(10)
	report(string.format("t+%d", i * 10))
end
for _, c in ipairs(A.Character:GetChildren()) do
	if c.Name == "LowerL" or c.Name == "LowerR" then
		local kinds = {}
		for _, d in ipairs(c:GetDescendants()) do table.insert(kinds, d.ClassName .. ":" .. d.Name) end
		say("  child", c.ClassName, c.Name, "->", table.concat(kinds, ", "))
	end
end
-- Pick the butt again by hand, as a player does.
local frame
for _, d in ipairs(menu:GetDescendants()) do if d:IsA("StringValue") and d.Name == "Value" and d.Parent.Name == "2Green" then frame = d end end
local name = frame.Value
frame.Value = "" task.wait(0.05)
frame.Value = name
task.wait(4)
report("after picking the butt again by hand")
for _, c in ipairs(A.Character:GetChildren()) do
	if c.Name == "LowerL" or c.Name == "LowerR" then
		local kinds = {}
		for _, d in ipairs(c:GetDescendants()) do table.insert(kinds, d.ClassName .. ":" .. d.Name) end
		say("  child", c.ClassName, c.Name, "->", table.concat(kinds, ", "))
	end
end
say("done")
