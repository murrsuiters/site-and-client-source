-- Test only: OHIO's loading conditions on this client every 20 s (ReplicatedFirst items, the server's GameLoaded,
-- the player's data, the _G the framework sets), PlayerGui and the character.
local RF = game:GetService("ReplicatedFirst")
local RS = game:GetService("ReplicatedStorage")
local player = game:GetService("Players").LocalPlayer
local started = os.clock()
for _, c in ipairs(RF:GetChildren()) do print(string.format("[ohioprobe] RF.%s (%s): %d descendants", c.Name, c.ClassName, #c:GetDescendants())) end
-- Where the Intro's Play button is on the screen, once it shows (a test driver clicks it: "[ohioprobe] play at x y").
task.spawn(function()
	while true do
		task.wait(2)
		local inset = game:GetService("GuiService"):GetGuiInset()
		local intro = player.PlayerGui:FindFirstChild("Intro")
		local button = intro and intro:FindFirstChild("Frame") and intro.Frame:FindFirstChild("ButtonsFrame")
		button = button and button:FindFirstChild("PlayFrame") and button.PlayFrame:FindFirstChild("TextButton")
		if button and button.Visible and button.AbsoluteSize.X > 0 and intro.Enabled and _G.ClientLoaded == true then
			local p = button.AbsolutePosition + button.AbsoluteSize / 2 + (intro.IgnoreGuiInset and Vector2.zero or inset)
			print(string.format("[ohioprobe] play at %d %d (inset %d, ignore %s)", p.X, p.Y, inset.Y, tostring(intro.IgnoreGuiInset)))
		end
		if not intro then print("[ohioprobe] intro gone"); return end
	end
end)
-- Every change of the character's WalkSpeed / JumpPower / HipHeight (OHIO's anti-cheat compares them with its own values).
local function watch(char)
	local hum = char:WaitForChild("Humanoid", 30)
	if not hum then return end
	for _, k in ipairs({ "WalkSpeed", "JumpPower", "HipHeight" }) do
		hum:GetPropertyChangedSignal(k):Connect(function()
			print(string.format("[ohiows] t=%.2f %s=%s (char in %s)", os.clock() - started, k, tostring(hum[k]), char.Parent and char.Parent.Name or "nil"))
		end)
	end
	char.AncestryChanged:Connect(function() print(string.format("[ohiows] t=%.2f char parent -> %s", os.clock() - started, char.Parent and char.Parent:GetFullName() or "nil")) end)
end
if player.Character then task.spawn(watch, player.Character) end
player.CharacterAdded:Connect(function(c) print(string.format("[ohiows] t=%.2f CharacterAdded (in %s)", os.clock() - started, c.Parent and c.Parent:GetFullName() or "nil")); watch(c) end)
-- Death and respawn (C.3): 40 s after the first spawn in the city, the character dies (its Health set to 0 here, as a fall
-- or a hit does on the client); the probe then reports the next CharacterAdded.
task.spawn(function()
	while true do
		task.wait(1)
		local char = player.Character
		local root = char and char:FindFirstChild("HumanoidRootPart")
		if root and root.Position.X < -1000 then
			task.wait(10)
			if _G.ReggieTour then return end -- (a recording runs tools/client-scripts/ohio-tour: no item or death test)
			-- Items (C.4): what the backpack holds, and equipping the first tool.
			local bp = player:FindFirstChildOfClass("Backpack")
			local names = {}
			for _, t in ipairs(bp and bp:GetChildren() or {}) do table.insert(names, t.Name .. ":" .. t.ClassName) end
			print("[ohioitems] backpack: " .. table.concat(names, ", "))
			local tool = bp and bp:FindFirstChildWhichIsA("Tool")
			local hum0 = char:FindFirstChildOfClass("Humanoid")
			if tool and hum0 then
				hum0:EquipTool(tool)
				task.wait(3)
				print(string.format("[ohioitems] equipped: %s (in character: %s)", tool.Name, tostring(tool.Parent == char)))
			end
			task.wait(27)
			local hum = char:FindFirstChildOfClass("Humanoid")
			print(string.format("[ohiodeath] t=%d killing (health %s)", os.clock() - started, hum and tostring(hum.Health) or "-"))
			if hum then hum.Health = 0 end
			return
		end
	end
end)
local reportedParts = false
-- After Play: memory by tag every second (the heap ran from 800 MB to 2 GB in 8 s once the camera was on the new character).
task.spawn(function()
	local Stats = game:GetService("Stats")
	while true do
		task.wait(1)
		local char = player.Character
		local root = char and char:FindFirstChild("HumanoidRootPart")
		if root and root.Position.X < -1000 then
			local tags = {}
			for _, tag in ipairs(Enum.DeveloperMemoryTag:GetEnumItems()) do
				local ok, mb = pcall(Stats.GetMemoryUsageMbForTag, Stats, tag)
				if ok and mb and mb >= 5 then table.insert(tags, { tag.Name, mb }) end
			end
			table.sort(tags, function(a, b) return a[2] > b[2] end)
			local out = {}
			for i = 1, math.min(8, #tags) do out[i] = string.format("%s=%.0f", tags[i][1], tags[i][2]) end
			local hum = char:FindFirstChildOfClass("Humanoid")
			if not reportedParts then
				reportedParts = true
				local list = {}
				for _, p in ipairs(char:GetChildren()) do
					if p:IsA("BasePart") then table.insert(list, string.format("%s:%s:%s", p.Name, p.CollisionGroup, tostring(p.CanCollide))) end
				end
				print("[ohioparts] " .. table.concat(list, " "))
			end
			local params = RaycastParams.new()
			params.FilterDescendantsInstances = { char }
			params.FilterType = Enum.RaycastFilterType.Exclude
			local hit = workspace:Raycast(root.Position, Vector3.new(0, -60, 0), params)
			print(string.format("[ohioground] %s", hit and string.format("%s (%s) group=%s collide=%s y=%.1f", hit.Instance:GetFullName():sub(-60), hit.Instance.ClassName, hit.Instance.CollisionGroup, tostring(hit.Instance.CanCollide), hit.Position.Y) or "nothing below"))
			if hum then
				print(string.format("[ohiomove] ws=%s jp=%s anch=%s ps=%s state=%s move=%s sit=%s owner? pos=%s clock=%s",
					tostring(hum.WalkSpeed), tostring(hum.JumpPower), tostring(root.Anchored), tostring(hum.PlatformStand),
					hum:GetState().Name, tostring(hum.MoveDirection), tostring(hum.Sit), tostring(root.Position), tostring(game.Lighting.ClockTime)))
			end
			print(string.format("[ohiomem] total=%.0f ws=%d char=%d | %s", Stats:GetTotalMemoryUsageMb(), #workspace:GetDescendants(), #char:GetDescendants(), table.concat(out, " ")))
		end
	end
end)
while os.clock() - started < 600 do
	task.wait(20)
	local guis = {}
	for _, g in ipairs(player:WaitForChild("PlayerGui"):GetChildren()) do
		table.insert(guis, g.Name .. (g:IsA("ScreenGui") and (g.Enabled and "+" or "-") or ""))
	end
	local char = player.Character
	local root = char and char:FindFirstChild("HumanoidRootPart")
	print(string.format("[ohioprobe] t=%d GameLoaded=%s LD1=%s DataLoaded=%s ClientLoaded=%s GSettings=%s GetCharAffects=%s | gui: %s | char: %s %s | cam %s %s",
		os.clock() - started, tostring(RS:FindFirstChild("GameLoaded") ~= nil), tostring(player:GetAttribute("LD1")),
		tostring(player:FindFirstChild("DataLoaded") ~= nil), tostring(_G.ClientLoaded), tostring(_G.GSettings ~= nil),
		typeof(_G.GetCharAffects), table.concat(guis, ","), char and char.Name or "none", root and tostring(root.Position) or "",
		workspace.CurrentCamera.CameraType.Name, tostring(workspace.CurrentCamera.CFrame.Position)))
	local ok, groups = pcall(function() return game:GetService("PhysicsService"):GetRegisteredCollisionGroups() end)
	local names = {}
	if ok then for _, g in ipairs(groups) do table.insert(names, g.name) end end
	print(string.format("[ohioprobe] collision groups (%s): %s", tostring(ok), ok and table.concat(names, ",") or tostring(groups)))
	local subject = workspace.CurrentCamera.CameraSubject
	local pd2 = RS:FindFirstChild("PlayerbaseData2") and RS.PlayerbaseData2:FindFirstChild(player.Name)
	print(string.format("[ohioprobe] subject=%s (in %s, is char: %s) charParent=%s pd2.Loaded=%s IsAlive=%s",
		subject and subject:GetFullName() or "nil", subject and subject.Parent and subject.Parent:GetFullName() or "-",
		tostring(subject ~= nil and char ~= nil and subject:IsDescendantOf(char)), char and char.Parent and char.Parent:GetFullName() or "-",
		tostring(pd2 and pd2:FindFirstChild("Loaded") and pd2.Loaded.Value), tostring(_G.IsAlive)))
end
