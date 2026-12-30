-- Test only (tools/client-scripts/morph-edit, the Q R C T buttons for scripted morphs; tools/client-scripts/scripted-keys-probe presses them):
-- puts Knot 3 on the first player through the menu and prints the rod's parts' transparency every 4 s ("[keystest]"): Raised / Lowered
-- and Wet / Dry change them.
local Players = game:GetService("Players")
local say = function(...) print("[keystest]", ...) end
while #Players:GetPlayers() < 1 do task.wait(1) end
local A = Players:GetPlayers()[1]
repeat task.wait(1) until A.Character and A.Character:FindFirstChild("HumanoidRootPart")
local menu = A:WaitForChild("PlayerGui"):WaitForChild("Menu", 90)
task.wait(30)
local slot = menu.MorphComplex["4Blue"].Value
slot.Value = "Knot 3"
task.wait(6)
local function summary()
	local rod = A.Character and A.Character:FindFirstChild("Rod")
	if not rod then return "no rod" end
	local out = {}
	for _, c in ipairs(rod:GetChildren()) do
		if c:IsA("BasePart") then table.insert(out, string.format("%s=%.1f", c.Name, c.Transparency)) end
	end
	table.sort(out)
	local weld = A.Character.Torso:FindFirstChild("M6DRod")
	local rx, ry, rz = 0, 0, 0
	if weld then rx, ry, rz = weld.C0:ToEulerAnglesXYZ() end
	local busy = rod:FindFirstChild("ServerScript") and rod.ServerScript:FindFirstChild("Raising")
	return string.format("angles %.0f %.0f %.0f raising %s | ", math.deg(rx), math.deg(ry), math.deg(rz), tostring(busy and busy.Value)) .. table.concat(out, " ")
end
for i = 1, 40 do
	say(string.format("t+%ds", i * 4), summary())
	task.wait(4)
end
say("done")
