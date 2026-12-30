-- Test only: after joining, resets the character a few times and prints, before and after each, where the character is
-- (position, anchored, floor) and whether the game's bottom-right buttons (PlayerGui.Settings: Teleport, Collide, ...) are there.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[respawn]", ...) end
local function shown(d)
	while d and d ~= gui do
		if d:IsA("GuiObject") and not d.Visible then return false end
		if d:IsA("ScreenGui") and not d.Enabled then return false end
		d = d.Parent
	end
	return true
end
local function report(label)
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	local hum = c and c:FindFirstChildOfClass("Humanoid")
	local s = gui:FindFirstChild("Settings")
	local names = {}
	if s then
		for _, n in ipairs({ "Teleport", "Collide", "TextButton" }) do
			local b = s:FindFirstChild(n)
			table.insert(names, n .. "=" .. (b and (shown(b) and "shown" or "hidden") or "missing"))
		end
	end
	local ray = root and workspace:Raycast(root.Position, Vector3.new(0, -60, 0))
	local kids = {}
	for _, g in ipairs(gui:GetChildren()) do table.insert(kids, g.Name) end
	table.sort(kids)
	say(label, "| PlayerGui:", #kids, "guis")
	local sg = game:GetService("StarterGui")
	local sk = {}
	for _, g in ipairs(sg:GetChildren()) do table.insert(sk, g.Name) end
	say(label, "| StarterGui:", #sk, "children", table.concat(sk, ","):sub(1, 200), "| Settings in it:", sg:FindFirstChild("Settings") and "yes" or "NO")
	say(label, "| char", c and c.Name or "none", "| pos", root and tostring(root.Position) or "-", "| anchored", root and tostring(root.Anchored) or "-",
		"| health", hum and hum.Health or "-", "| state", hum and tostring(hum:GetState()) or "-", "| floor below", ray and ray.Instance:GetFullName():sub(1, 40) or "NONE",
		"| Settings gui", s and "yes" or "NO", table.concat(names, " "), "| Rooms", gui:FindFirstChild("ReggieRooms") and "yes" or "no")
end
local t0 = os.clock()
local function tag(name) return false end
task.spawn(function()
	local last = -1
	while true do
		local n = #gui:GetChildren()
		if n ~= last then say(("t=%.2f"):format(os.clock() - t0), "PlayerGui count", n, "Settings", gui:FindFirstChild("Settings") and "yes" or "no") last = n end
		task.wait(0.05)
	end
end)
gui.ChildAdded:Connect(function(c) if tag(c.Name) then say(("t=%.2f"):format(os.clock() - t0), "added", c.Name) end end)
gui.ChildRemoved:Connect(function(c) if tag(c.Name) then say(("t=%.2f"):format(os.clock() - t0), "removed", c.Name) end end)
me.CharacterAdded:Connect(function(c) say(("t=%.2f"):format(os.clock() - t0), "CharacterAdded", c.Name) end)
me.CharacterRemoving:Connect(function(c) say(("t=%.2f"):format(os.clock() - t0), "CharacterRemoving", c.Name) end)
repeat task.wait(1) until me.Character and me.Character:FindFirstChild("HumanoidRootPart")
task.wait(15)
local tries = 0
while tries < 40 do
	local found
	for _, d in ipairs(gui:GetDescendants()) do
		if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then found = d break end
	end
	if not found then break end
	print("[uitest] click play 648 676")
	tries += 1
	task.wait(4)
end
task.wait(12)
for i = 1, 4 do
	report("before reset " .. i)
	local hum = me.Character and me.Character:FindFirstChildOfClass("Humanoid")
	if hum then hum.Health = 0 end
	task.wait(14)
	report("after reset " .. i)
end
say("done")
