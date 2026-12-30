-- Test only (with tools/server-scripts/ohio-crate-test, and crate logging patched into ToolSpawnHandler): walks up to the nearest crate (or scrap pile), asks the recorder to
-- hold E on its prompt, then fires the pickup remote directly, and logs whether the crate went away and what is in the
-- backpack. Steps for the recorder: "[tour] hold E <secs>", "[tour] click x y", "[tour] done".
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local player = Players.LocalPlayer
local function say(text) print("[tour] " .. text) end
local T0 = os.clock()
local function log(fmt, ...) print(string.format("[crateprobe %.2f] ", os.clock() - T0) .. string.format(fmt, ...)) end

local PPS = game:GetService("ProximityPromptService")
PPS.PromptShown:Connect(function(p) log("prompt shown %s hold=%s", p:GetFullName(), tostring(p.HoldDuration)) end)
PPS.PromptTriggered:Connect(function(p) log("prompt TRIGGERED %s", p:GetFullName()) end)
PPS.PromptButtonHoldBegan:Connect(function(p) log("prompt hold began %s", p.Name) end)
PPS.PromptButtonHoldEnded:Connect(function(p) log("prompt hold ended %s", p.Name) end)

task.spawn(function()
	local events = ReplicatedStorage:WaitForChild("Events")
	for _, e in ipairs({ "ClientWarn" }) do
		local r = events:FindFirstChild(e)
		if r then r.OnClientEvent:Connect(function(t) log("ClientWarn %s", tostring(type(t) == "table" and t[1] or t)) end) end
	end
	local scr = events:WaitForChild("SCRZPAPAPA")
	scr.OnClientEvent:Connect(function(a1, a2) if a1 == "remove" then log("remove event id=%s", tostring(a2 and a2[1])) end end)

	-- wait until the player is in the game (OHIO's framework is up and the character is out of the intro)
	local t0 = os.clock()
	while not (_G.GVF and player.Character and player.Character:FindFirstChild("HumanoidRootPart") and player.Character:FindFirstChildOfClass("Tool") == nil and player:FindFirstChild("Backpack") and #player.Backpack:GetChildren() > 0) and os.clock() - t0 < 300 do task.wait(1) end
	task.wait(15)
	local char = player.Character
	local root = char.HumanoidRootPart
	log("in game at %s", tostring(root.Position))
	-- OHIO's once-a-session setup boxes (APPLY)
	local GuiService = game:GetService("GuiService")
	local function visible(g)
		local x = g
		while x and x:IsA("GuiObject") do if not x.Visible then return false end x = x.Parent end
		return g.AbsoluteSize.X > 2
	end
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
			say(string.format("click %d %d APPLY", math.floor(p.X), math.floor(p.Y)))
			task.wait(4)
		end
	end
	local piles = workspace:WaitForChild("Filter"):WaitForChild("SpawnedPiles")
	local function backpack()
		local n = {}
		for _, t in ipairs(player.Backpack:GetChildren()) do table.insert(n, t.Name) end
		for _, t in ipairs(char:GetChildren()) do if t:IsA("Tool") then table.insert(n, t.Name .. "*") end end
		return table.concat(n, ",")
	end
	local function pick()
		local best, bd
		local crates, scraps = 0, 0
		for _, m in ipairs(piles:GetChildren()) do
			if m.PrimaryPart then
				if m:GetAttribute("IsCrate") then crates += 1 else scraps += 1 end
				local d = (m.PrimaryPart.Position - root.Position).Magnitude + (m:GetAttribute("IsCrate") and 0 or 100000) + (m:GetAttribute("IsLocked") and 200000 or 0)
				if not bd or d < bd then best, bd = m, d end
			end
		end
		log("piles: %d crates, %d scrap piles", crates, scraps)
		return best
	end
	for try = 1, 3 do
		char = player.Character
		root = char:WaitForChild("HumanoidRootPart")
		log("character %s root %s", tostring(char), tostring(root.Position))
		local m
		local ask = ReplicatedStorage:FindFirstChild("ReggieCrateTest")
		if ask then
			local before = {}
			for _, x in ipairs(piles:GetChildren()) do before[x] = true end
			ask:FireServer()
			for _ = 1, 20 do
				for _, x in ipairs(piles:GetChildren()) do if not before[x] and x:GetAttribute("IsCrate") then m = x end end
				if m then break end
				task.wait(0.5)
			end
			log("asked for a crate: %s", tostring(m))
		end
		for _ = 1, 60 do if m then break end m = pick(); if m then break end task.wait(5) end
		if not m then log("no crates"); break end
		local pp = m.PrimaryPart
		log("try %d: %s crate=%s locked=%s id=%s cot=%s at %s", try, m.Name, tostring(m:GetAttribute("IsCrate")), tostring(m:GetAttribute("IsLocked")),
			tostring(m:GetAttribute("jzu") and string.reverse(m:GetAttribute("jzu"))), tostring(m:GetAttribute("cot_")), tostring(pp.Position))
		-- (no teleport: OHIO kills a character that jumps; the crate is spawned in front of the player instead)
		task.wait(2)
		log("before: backpack=%s dist=%.1f", backpack(), (root.Position - pp.Position).Magnitude)
		say("hold E 25") -- long: the test browser runs at a few fps and the prompt counts at most a little per frame
		local tw = os.clock()
		while os.clock() - tw < 28 do
			local ok, fl = pcall(function() return _G.CheckIfFlinching(char) end)
			local p = m.PrimaryPart and m.PrimaryPart:FindFirstChildOfClass("ProximityPrompt")
			log("hold: flinching=%s prompt=%s enabled=%s dist=%.1f", tostring(ok and fl), tostring(p ~= nil), tostring(p and p.Enabled), m.PrimaryPart and (root.Position - m.PrimaryPart.Position).Magnitude or -1)
			task.wait(2)
		end
		log("after hold: crate there=%s backpack=%s", tostring(m.Parent ~= nil), backpack())
		if m.Parent and m:GetAttribute("jzu") then
			log("firing PIC_PU directly")
			events.PIC_PU:FireServer(string.reverse(m:GetAttribute("jzu")))
			task.wait(5)
			log("after fire: crate there=%s backpack=%s", tostring(m.Parent ~= nil), backpack())
		end
		task.wait(4)
	end
	say("done")
end)
