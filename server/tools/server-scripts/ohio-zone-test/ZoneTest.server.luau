-- Test only: every 2 s, for each player, whether the character has a ForceField, the zone OHIO's SafeZoneHandler put them in
-- (CombatArea, InSafeZone), and which CombatZones parts the root really is inside (a plain box test against each part).
-- Also: how many OHIO character handlers are live (PlantsStorage Character bucket), and once, 40 s into the game, it kills
-- the player so the count can be compared before and after a respawn (it should not grow).
local Players = game:GetService("Players")
local function log(fmt, ...) print("[zonetest] " .. string.format(fmt, ...)) end
task.spawn(function()
	local zones = workspace:WaitForChild("Filter"):WaitForChild("CombatZones")
	local list = {}
	for _, z in ipairs(zones:GetChildren()) do
		table.insert(list, string.format("%s(%s,%s)", z.Name, tostring(z:FindFirstChild("Settings") and z.Settings.NameValue.Value), tostring(z:FindFirstChild("Settings") and z.Settings.Mode.Value)))
	end
	log("%d zones: %s", #list, table.concat(list, " "))
	local ok, CharacterObj = pcall(function() return require(game:GetService("ReplicatedStorage"):WaitForChild("PlantsStorage"):WaitForChild("Objects"):WaitForChild("Character")) end)
	local inGameSince, killed = nil, false
	local probe = Instance.new("Part")
	probe.AncestryChanged:Connect(function(child, parent) log("probe AncestryChanged %s -> %s", child.Name, tostring(parent)) end)
	probe.Parent = workspace
	probe:Destroy()
	while true do
		task.wait(2)
		local stale = 0
		if ok and CharacterObj.bucket then
			for _, h in ipairs(CharacterObj.bucket) do if h.character == nil or not h.character:IsDescendantOf(game) then stale += 1 end end
			log("handlers %d (stale %d)", #CharacterObj.bucket, stale)
		end
		for _, p in ipairs(Players:GetPlayers()) do
			local char = p.Character
			local root = char and char:FindFirstChild("HumanoidRootPart")
			if root and root.Position.Magnitude > 100 then
				inGameSince = inGameSince or os.clock()
				if not killed and os.clock() - inGameSince > 40 then
					killed = true
					log("killing %s", p.Name)
					char.Humanoid.Health = 0
				end
			end
			if root then
				local ffs = {}
				for _, c in ipairs(char:GetChildren()) do if c:IsA("ForceField") then table.insert(ffs, c.Name) end end
				local inside = {}
				for _, z in ipairs(zones:GetChildren()) do
					if z:IsA("BasePart") then
						local lp = z.CFrame:PointToObjectSpace(root.Position)
						if math.abs(lp.X) <= z.Size.X / 2 and math.abs(lp.Y) <= z.Size.Y / 2 and math.abs(lp.Z) <= z.Size.Z / 2 then
							table.insert(inside, z.Settings.NameValue.Value)
						end
					end
				end
				local vf = _G.GVF and _G.GVF(p.Name)
				local area = vf and vf:FindFirstChild("CombatArea")
				log("%s at %.0f,%.0f,%.0f ff=[%s] area=%s safe=%s inside=[%s]", p.Name, root.Position.X, root.Position.Y, root.Position.Z,
					table.concat(ffs, ","), tostring(area and area.Value), tostring(area and area:FindFirstChild("InSafeZone") and area.InSafeZone.Value), table.concat(inside, ","))
			end
		end
	end
end)
