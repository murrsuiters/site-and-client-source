-- Test only (tools/client-scripts/ohio-door-probe): puts the player in front of a street-level door, then logs what the
-- door does on the server (its Open/Busy values, the main hinge's TargetAngle, where the door leaf is, who owns it) and every
-- remote the player fires while the probe presses E and punches.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local function log(fmt, ...) print("[doortest] " .. string.format(fmt, ...)) end

-- Every RemoteEvent the player fires, with its arguments (short).
local function short(v)
	if typeof(v) == "Instance" then return v:GetFullName() end
	if type(v) == "table" then return "{table}" end
	return tostring(v)
end
local hooked = {}
local function hook(r)
	if hooked[r] or not r:IsA("RemoteEvent") then return end
	hooked[r] = true
	r.OnServerEvent:Connect(function(player, ...)
		local parts = {}
		for i, a in ipairs({ ... }) do if i <= 4 then table.insert(parts, short(a)) end end
		local name = r:GetFullName()
		if not string.find(name, "Movement") and not string.find(name, "Replicate") then
			log("remote %s (%s)", name, table.concat(parts, ", "))
		end
	end)
end
task.spawn(function()
	task.wait(5)
	for _, d in ipairs(game:GetDescendants()) do pcall(hook, d) end
	game.DescendantAdded:Connect(function(d) pcall(hook, d) end)
end)

local function leafOf(door)
	-- the part the main hinge turns: Attachment1's parent
	local h = door.Constraints.MainHinge
	return h.Attachment1 and h.Attachment1.Parent, h
end

local function watch(door)
	local leaf, hinge = leafOf(door)
	local values = door.Values
	local last = ""
	for i = 1, 80 do
		local owner = "?"
		pcall(function() local o = leaf:GetNetworkOwner(); owner = o and o.Name or "server" end)
		local line = string.format("open=%s busy=%s locked=%s target=%s actuator=%s anchored=%s leaf=%s rot=%s owner=%s",
			tostring(values.Open.Value), tostring(values.Busy.Value), tostring(values.Locked.Value), tostring(hinge.TargetAngle),
			tostring(hinge.ActuatorType), tostring(leaf and leaf.Anchored), leaf and leaf.Name or "?",
			leaf and string.format("%.0f,%.0f,%.0f", leaf.Orientation.X, leaf.Orientation.Y, leaf.Orientation.Z) or "?", owner)
		if line ~= last then log("door t=%.1f %s", i * 0.25, line); last = line end
		task.wait(0.25)
	end
end

local function nearDoor(player)
	for _ = 1, 600 do
		local char = player.Character
		local root = char and char:FindFirstChild("HumanoidRootPart")
		local hum = char and char:FindFirstChildOfClass("Humanoid")
		if root and hum and char.Parent and char.Parent.Name == "Characters" and root.Position.X < -1000 then
			task.wait(4)
			local best, bestD
			for _, door in ipairs(workspace.Map.Doors:GetChildren()) do
				local k = door:FindFirstChild("Knob1")
				local v = door:FindFirstChild("Values")
				if k and v and door:FindFirstChild("Constraints") and not v.Locked.Value and string.find(door.Name, "DDoors") and not door:FindFirstChild("IsGarageDoor")
					and not door:FindFirstChild("IsElevator1") and math.abs(k.Position.Y - root.Position.Y) < 6 then
					local d = (k.Position - root.Position).Magnitude
					if not bestD or d < bestD then best, bestD = door, d end
				end
			end
			if not best then log("no unlocked door found"); return end
			local k = best.Knob1
			local base = best:FindFirstChild("DoorBase")
			local out = base and base.CFrame.LookVector or k.CFrame.LookVector
			local spot = k.Position + Vector3.new(out.X, 0, out.Z).Unit * 3
			spot = Vector3.new(spot.X, root.Position.Y, spot.Z)
			if _G.cTag then _G.cTag(hum, "CTP", 10) end
			player:SetAttribute("ReggieTourSpot", spot)
			player:SetAttribute("ReggieDoorKnob", k.Position)
			player:SetAttribute("ReggieDoorName", best.Name)
			root.CFrame = CFrame.lookAt(spot, Vector3.new(k.Position.X, spot.Y, k.Position.Z))
			log("player put 3 studs from %s (knob at %s, %.0f studs away before)", best:GetFullName(), tostring(k.Position), bestD)
			local cfg = best:FindFirstChild("Config") and require(best.Config)
			log("config: MaxDistance=%s DoorSpeed=%s TargetAngle=%s", tostring(cfg and cfg.MaxDistance), tostring(cfg and cfg.DoorSpeed), tostring(cfg and cfg.TargetAngle))
			watch(best)
			return
		end
		task.wait(0.5)
	end
end
Players.PlayerAdded:Connect(function(p) task.spawn(nearDoor, p) end)
for _, p in ipairs(Players:GetPlayers()) do task.spawn(nearDoor, p) end

-- The melee remote (MeleeServer's OnRemote): log each call's type, how long it took and what it returned (if the engine lets a
-- script read OnServerInvoke back).
task.spawn(function()
	task.wait(20)
	for _, d in ipairs(game:GetDescendants()) do
		if d:IsA("RemoteFunction") and d.Name == "XMHH.2" then
			local ok, orig = pcall(function() return d.OnServerInvoke end)
			log("melee remote %s: read back %s (%s)", d:GetFullName(), tostring(ok), typeof(orig))
			if ok and type(orig) == "function" then
				d.OnServerInvoke = function(player, a, b, tool, kind, ...)
					local t = os.clock()
					local results = table.pack(pcall(orig, player, a, b, tool, kind, ...))
					local outs = {}
					for i = 1, math.min(results.n, 4) do table.insert(outs, short(results[i])) end
					log("melee %s by %s with %s took %.2f s -> %s", tostring(kind), player.Name, short(tool), os.clock() - t, table.concat(outs, ", "))
					if not results[1] then return nil end
					return table.unpack(results, 2, results.n)
				end
			end
		end
	end
end)
