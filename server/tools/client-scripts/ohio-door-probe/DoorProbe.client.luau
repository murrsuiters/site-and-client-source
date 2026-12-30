-- Test only (with tools/server-scripts/ohio-door-test): once the server has put the player at a door, faces it, asks the
-- recorder to press E, logs what the door leaf does on this client, then equips the fists and asks for punches.
-- Steps for the recorder: "[tour] press E", "[tour] key <k>", "[tour] punch".
local RunService = game:GetService("RunService")
local Players = game:GetService("Players")
local player = Players.LocalPlayer
local function say(text) print("[tour] " .. text) end
local function log(fmt, ...) print("[doorprobe] " .. string.format(fmt, ...)) end

local PPS = game:GetService("ProximityPromptService")
PPS.PromptShown:Connect(function(p) log("prompt shown %s key=%s hold=%s", p:GetFullName(), tostring(p.KeyboardKeyCode), tostring(p.HoldDuration)) end)
PPS.PromptHidden:Connect(function(p) log("prompt hidden %s", p.Name) end)
PPS.PromptTriggered:Connect(function(p) log("prompt TRIGGERED %s", p:GetFullName()) end)
PPS.PromptButtonHoldBegan:Connect(function(p) log("prompt hold began %s", p.Name) end)
game:GetService("UserInputService").InputBegan:Connect(function(i, busy) if i.UserInputType == Enum.UserInputType.Keyboard then log("key %s (game processed %s)", tostring(i.KeyCode), tostring(busy)) end end)
task.spawn(function()
	local t0 = os.clock()
	while not player:GetAttribute("ReggieTourSpot") and os.clock() - t0 < 300 do task.wait(0.5) end
	local spot, knob = player:GetAttribute("ReggieTourSpot"), player:GetAttribute("ReggieDoorKnob")
	if not spot then log("no spot"); return end
	local char = player.Character
	local root = char.HumanoidRootPart
	for _ = 1, 2 do
		root.CFrame = CFrame.lookAt(spot, Vector3.new(knob.X, spot.Y, knob.Z))
		task.wait(1)
	end
	-- OHIO's once-a-session setup boxes (APPLY) would take the E press: click APPLY on each first.
	local GuiService = game:GetService("GuiService")
	local function visible(g)
		local x = g
		while x and x:IsA("GuiObject") do if not x.Visible then return false end x = x.Parent end
		return g.AbsoluteSize.X > 2
	end
	local function applyButton()
		for _, d in ipairs(player.PlayerGui:GetDescendants()) do
			if d:IsA("TextButton") and string.upper(d.Text) == "APPLY" and visible(d) then return d end
			if d:IsA("TextLabel") and string.upper(d.Text) == "APPLY" and d.Parent and d.Parent:IsA("GuiButton") and visible(d.Parent) then return d.Parent end
		end
	end
	-- (clicking APPLY by screen position missed in a test; the boxes are hidden here instead, the way APPLY closes them)
	local waited = os.clock()
	while not applyButton() and os.clock() - waited < 20 do task.wait(1) end
	-- every visible APPLY (the AGE box and the GENDER box), lowest on screen first, until none is left
	for _ = 1, 6 do
		local list = {}
		for _, d in ipairs(player.PlayerGui:GetDescendants()) do
			local b = (d:IsA("TextButton") and string.upper(d.Text) == "APPLY" and d) or (d:IsA("TextLabel") and string.upper(d.Text) == "APPLY" and d.Parent and d.Parent:IsA("GuiButton") and d.Parent) or nil
			if b and visible(b) then table.insert(list, b) end
		end
		if #list == 0 then break end
		table.sort(list, function(a, b) return a.AbsolutePosition.Y > b.AbsolutePosition.Y end)
		for _, b in ipairs(list) do
			local p = b.AbsolutePosition + b.AbsoluteSize / 2 + GuiService:GetGuiInset()
			log("APPLY at %d,%d in %s", math.floor(p.X), math.floor(p.Y), b:GetFullName())
			say(string.format("click %d %d APPLY", math.floor(p.X), math.floor(p.Y)))
			task.wait(4)
		end
	end
	for _ = 1, 2 do
		root.CFrame = CFrame.lookAt(spot, Vector3.new(knob.X, spot.Y, knob.Z))
		task.wait(1)
	end
	local door
	for _, d in ipairs(workspace.Map.Doors:GetChildren()) do
		if d.Name == player:GetAttribute("ReggieDoorName") then door = d end
	end
	local leaf = door and door.Constraints.MainHinge.Attachment1 and door.Constraints.MainHinge.Attachment1.Parent
	log("door %s leaf %s anchored=%s", tostring(door), tostring(leaf), tostring(leaf and leaf.Anchored))
	-- what the door leaf does here
	task.spawn(function()
		local last = ""
		for i = 1, 120 do
			if leaf then
				local h = door.Constraints.MainHinge
				local line = string.format("open=%s target=%s rot=%.0f,%.0f,%.0f pos=%.1f,%.1f,%.1f", tostring(door.Values.Open.Value), tostring(h.TargetAngle),
					leaf.Orientation.X, leaf.Orientation.Y, leaf.Orientation.Z, leaf.Position.X, leaf.Position.Y, leaf.Position.Z)
				if line ~= last then log("t=%.1f %s", i * 0.25, line); last = line end
			end
			task.wait(0.25)
		end
	end)
	log("distance to knob %.1f", (root.Position - knob).Magnitude)
	-- why the game's InteractClient would hide the door prompt
	local function why()
		local ok1, flinch = pcall(function() return _G.CheckIfFlinching(char, true) end)
		local ok2, anti = pcall(function() return _G.GVF().Currents:FindFirstChild("AntiDoor") ~= nil end)
		local ok3, doc = pcall(function() return _G.DoorOpenCheck and _G.DoorOpenCheck() end)
		local tool = char:FindFirstChildOfClass("Tool")
		local kp = door and door.Knob1:FindFirstChildOfClass("ProximityPrompt")
		log("flinching=%s/%s antiDoor=%s/%s doorOpenCheck=%s/%s tool=%s prompt=%s enabled=%s busy=%s,%s,%s broken=%s dist=%.1f",
			tostring(ok1), tostring(flinch), tostring(ok2), tostring(anti), tostring(ok3), tostring(doc), tostring(tool and tool.Name),
			tostring(kp ~= nil), tostring(kp and kp.Enabled), tostring(door.Values.Busy.Value), tostring(door.Values.Busy2.Value), tostring(door.Values.Busy3.Value),
			tostring(door.Values.Broken.Value), (root.Position - knob).Magnitude)
		if _G.MeleeDebug then log("melee: %s", _G.MeleeDebug()) end
	end
	why()
	local parts = {}
	for _, c in ipairs(char:GetChildren()) do if c:IsA("BasePart") then table.insert(parts, c.Name) end end
	log("character parts: %s rig=%s", table.concat(parts, ","), tostring(char:FindFirstChildOfClass("Humanoid").RigType))
	-- press E while the door's prompt is up, until the door opens (up to 6 tries)
	for try = 1, 6 do
		for _ = 1, 40 do
			local kp = door.Knob1:FindFirstChildOfClass("ProximityPrompt") or door.Knob2:FindFirstChildOfClass("ProximityPrompt")
			if kp and kp.Enabled then break end
			root.CFrame = CFrame.lookAt(spot, Vector3.new(knob.X, spot.Y, knob.Z))
			task.wait(0.5)
		end
		why()
		if try == 1 then say("press E") else log("firing the door's Toggle directly"); door.Events.Toggle:FireServer("Open", door.Knob1) end
		-- the leaf on this client every frame for 3 s
		local t0, last = os.clock(), ""
		while os.clock() - t0 < 3 do
			local line = string.format("open=%s anchored=%s rot=%.0f receiveAge=%.2f", tostring(door.Values.Open.Value), tostring(leaf.Anchored), leaf.Orientation.Y, leaf.ReceiveAge)
			if line ~= last then log("try %d t=%.2f %s", try, os.clock() - t0, line); last = line end
			RunService.Heartbeat:Wait()
		end
		if door.Values.Open.Value then log("door opened on try %d", try) break end
	end
	task.wait(3)
	-- fists: the hotbar's first slot
	say("key 1")
	task.wait(3)
	local tool = char:FindFirstChildOfClass("Tool")
	log("in hand: %s", tostring(tool and tool.Name))
	if tool then
		tool.Activated:Connect(function() log("tool Activated") end)
	end
	say("punch")
	task.wait(10)
	tool = char:FindFirstChildOfClass("Tool")
	log("in hand after punching: %s", tostring(tool and tool.Name))
	say("done")
end)
