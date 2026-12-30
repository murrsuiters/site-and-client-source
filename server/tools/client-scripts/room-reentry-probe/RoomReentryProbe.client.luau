-- Test only (phone emulation): a room left and joined again comes back whole on a phone's connection (native/replication
-- live.rs: a left room is parked in the session's holder, not destroyed). Creates a public Cafe room, leaves it (home to
-- the beach), joins it again; prints the engine's part count (Stats.PrimitivesCount: parts in Workspace) at each step.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local Stats = game:GetService("Stats")
local me = Players.LocalPlayer
local rooms = RS:WaitForChild("ReggieRooms", 120)
local action = rooms:WaitForChild("Action")

local function say(label)
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	local p = root and root.Position
	print(string.format("[reentry] %s parts=%d at=%s", label, Stats.PrimitivesCount, p and string.format("%.0f,%.0f,%.0f", p.X, p.Y, p.Z) or "-"))
end

local function watch(label, seconds)
	for i = 1, seconds / 2 do
		task.wait(2)
		say(string.format("%s +%ds", label, i * 2))
	end
end

task.wait(45)
action:FireServer("ready")
say("start")
action:FireServer("create", "Cafe", true, "Probe")
watch("in1", 14)
action:FireServer("leave")
watch("out", 10)
action:FireServer("join", 1)
watch("in2", 14)
