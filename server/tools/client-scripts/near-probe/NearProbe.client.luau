-- Test only (phone emulation): how many map parts this client holds as its character moves (native/replication live.rs
-- Near), and a teleport to the far end of GOATED's beach (onto Rock15) and back, with the near-ground hold.
local Players = game:GetService("Players")
local me = Players.LocalPlayer

-- Counted by the engine's Stats (a GetDescendants() list would keep the parts referenced from Lua, and a destroyed
-- part still referenced keeps its id on the client: the same id sent again is then not a new part).
local Stats = game:GetService("Stats")
local function count()
	local ok, n = pcall(function() return Stats.PrimitivesCount end)
	local ok2, i = pcall(function() return Stats.InstanceCount end)
	return (ok and n or -1), (ok2 and i or -1)
end

local function say(label)
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	local p = root and root.Position
	local parts, instances = count()
	print(string.format("[near] %s parts=%d instances=%d at=%s anchored=%s", label, parts, instances, p and string.format("%.0f,%.0f,%.0f", p.X, p.Y, p.Z) or "-", root and tostring(root.Anchored) or "-"))
end

local started = os.clock()
task.spawn(function()
	while true do
		task.wait(5)
		say(string.format("t+%d", math.floor(os.clock() - started)))
	end
end)

local function teleport(to, label, stay)
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	if not root then return end
	root.CFrame = CFrame.new(to)
	for i = 1, (stay or 8) * 2 do
		task.wait(0.5)
		say(string.format("%s +%.1fs", label, i * 0.5))
	end
end

-- Away and back quickly (2.5 s), then away long enough to be taken away (15 s) and back.
local FAR, HOME = Vector3.new(-714, 1750, 2250), Vector3.new(-727, 1665, 1626)
task.delay(60, function()
	teleport(FAR, "far1", 2.5)
	teleport(HOME, "back1", 8)
	teleport(FAR, "far2", 15)
	teleport(HOME, "back2", 8)
end)
