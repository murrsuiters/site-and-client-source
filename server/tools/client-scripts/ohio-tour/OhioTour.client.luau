-- Test only (a recording): once the player is in OHIO's city, walks the character to the nearest gun dealer (PathfindingService
-- and Humanoid:MoveTo), then says what the recorder should do, one step at a time:
--   "[tour] press E"                      open the dealer's shop
--   "[tour] click <x> <y> <what>"         a point on the screen (the Guns tab, a gun, Buy)
--   "[tour] shoot"                        the gun is in the hand: click to fire
-- (screen points include the top bar inset; the recorder clicks them as they are).
local Players = game:GetService("Players")
local PathfindingService = game:GetService("PathfindingService")
local GuiService = game:GetService("GuiService")
local player = Players.LocalPlayer

local function say(text) print("[tour] " .. text) end
_G.ReggieTour = true
_G.ShopDebuggingEnabled = true -- (the shop GUI's own "ShopUI:" setup log)

local function inCity()
	local char = player.Character
	local root = char and char:FindFirstChild("HumanoidRootPart")
	return root and root.Position.X < -1000 and char.Parent and char.Parent.Name == "Characters" and char or nil
end

local function dealers()
	local out = {}
	local map = workspace:FindFirstChild("Map")
	local shops = map and map:FindFirstChild("Shopz")
	for _, s in ipairs(shops and shops:GetChildren() or {}) do
		local t = s:FindFirstChild("Type")
		if s:FindFirstChild("MainPart") and t and t.Value == "IllegalStore" and math.abs(s.MainPart.Position.Y - 4) < 8 then table.insert(out, s.MainPart) end
	end
	return out
end

local function walkTo(char, target)
	local hum = char:FindFirstChildOfClass("Humanoid")
	local root = char.HumanoidRootPart
	for attempt = 1, 10 do
		local path = PathfindingService:CreatePath({ AgentRadius = 2, AgentHeight = 5, AgentCanJump = true })
		local ok = pcall(function() path:ComputeAsync(root.Position, target) end)
		local points = ok and path.Status == Enum.PathStatus.Success and path:GetWaypoints() or { { Position = target, Action = Enum.PathWaypointAction.Walk } }
		say(string.format("walking: %d waypoints, %.0f studs (try %d)", #points, (root.Position - target).Magnitude, attempt))
		for _, w in ipairs(points) do
			if w.Action == Enum.PathWaypointAction.Jump then hum.Jump = true end
			hum:MoveTo(w.Position)
			local started = os.clock()
			local last, stuck = root.Position, 0
			while (Vector3.new(root.Position.X, 0, root.Position.Z) - Vector3.new(w.Position.X, 0, w.Position.Z)).Magnitude > 3 and os.clock() - started < 4 do
				task.wait(0.25)
				if (root.Position - last).Magnitude < 0.5 then stuck += 1 else stuck = 0 end
				last = root.Position
				if stuck >= 3 then hum.Jump = true; stuck = 0 end
			end
			if (root.Position - target).Magnitude < 4 then return true end
		end
		if (root.Position - target).Magnitude < 4.5 then return true end
	end
	return (root.Position - target).Magnitude < 6
end

local function center(gui)
	local inset = GuiService:GetGuiInset()
	local p = gui.AbsolutePosition + gui.AbsoluteSize / 2 + inset
	return math.floor(p.X), math.floor(p.Y)
end

local function visible(gui)
	local x = gui
	while x and x:IsA("GuiObject") do
		if not x.Visible then return false end
		x = x.Parent
	end
	return gui.AbsoluteSize.X > 2
end

local function clickStep(find, what, timeout)
	local started = os.clock()
	while os.clock() - started < (timeout or 20) do
		local g = find()
		if g and visible(g) then
			local x, y = center(g)
			say(string.format("click %d %d %s", x, y, what))
			return g
		end
		task.wait(0.5)
	end
	say("not found: " .. what)
end

task.spawn(function()
	local char
	repeat task.wait(1); char = inCity() until char
	local root = char.HumanoidRootPart
	-- (the server picks a spot a dozen studs from a dealer, tools/server-scripts/ohio-tour; the character goes there)
	local t0 = os.clock()
	while not player:GetAttribute("ReggieTourSpot") and os.clock() - t0 < 30 do task.wait(0.5) end
	local spot = player:GetAttribute("ReggieTourSpot")
	if spot then
		root.CFrame = CFrame.new(spot)
		task.wait(1)
		root.CFrame = CFrame.new(spot)
	end
	task.wait(3)
	-- A stroll first: a loop of four points around where it stands, then to the dealer.
	local hum0 = char:FindFirstChildOfClass("Humanoid")
	local o = root.Position
	-- OHIO's once-a-session AGE and GENDER boxes: APPLY, as a player would, before anything else
	-- (then its GENDER box: APPLY on each until none is left)
	local function applyButton()
		for _, d in ipairs(player.PlayerGui:GetDescendants()) do
			if d:IsA("TextButton") and string.upper(d.Text) == "APPLY" and visible(d) then return d end
			if d:IsA("TextLabel") and string.upper(d.Text) == "APPLY" and d.Parent and d.Parent:IsA("GuiButton") and visible(d.Parent) then return d.Parent end
		end
	end
	local waited = os.clock()
	while not applyButton() and os.clock() - waited < 20 do task.wait(1) end
	for _ = 1, 4 do
		if not applyButton() then break end
		clickStep(applyButton, "APPLY on OHIO's setup box", 4)
		task.wait(6)
	end
	say("SocietyReputation attribute: " .. tostring(player:GetAttribute("SocietyReputation")))
	do
		local g = player.PlayerGui:FindFirstChild("CurrentGUI")
		local lf = g and g:FindFirstChild("ShopFrame") and g.ShopFrame.MainFrame:FindFirstChild("ListFrame1")
		local counts = {}
		for _, c in ipairs(lf and lf:GetChildren() or {}) do table.insert(counts, c.Name .. "=" .. #c:GetChildren()) end
		say("shop lists: " .. table.concat(counts, " "))
	end
	say("walking around")
	for _, d in ipairs({ Vector3.new(10, 0, 0), Vector3.new(10, 0, 10), Vector3.new(0, 0, 10), Vector3.new(0, 0, 0) }) do
		hum0:MoveTo(o + d)
		local t = os.clock()
		while (root.Position - (o + d)).Magnitude > 2.5 and os.clock() - t < 12 do task.wait(0.2) end
	end
	local list = dealers()
	table.sort(list, function(a, b) return (a.Position - root.Position).Magnitude < (b.Position - root.Position).Magnitude end)
	-- (the nearest that the pathfinder can reach)
	local dealer
	for _, d in ipairs(list) do
		local path = PathfindingService:CreatePath({ AgentRadius = 2, AgentHeight = 5, AgentCanJump = true })
		local ok = pcall(function() path:ComputeAsync(root.Position, d.Position) end)
		say(string.format("dealer %.0f studs away: path %s", (d.Position - root.Position).Magnitude, ok and path.Status.Name or "error"))
		if (ok and path.Status == Enum.PathStatus.Success) or (d.Position - root.Position).Magnitude < 30 then dealer = d break end
	end
	dealer = dealer or list[1]
	if not dealer then say("no dealer in the map") return end
	say(string.format("nearest dealer %.0f studs away at %s", (dealer.Position - root.Position).Magnitude, tostring(dealer.Position)))
	local arrived = walkTo(char, dealer.Position)
	say(arrived and "at the dealer" or string.format("stopped %.0f studs from the dealer", (dealer.Position - root.Position).Magnitude))
	char.HumanoidRootPart.CFrame = CFrame.lookAt(root.Position, Vector3.new(dealer.Position.X, root.Position.Y, dealer.Position.Z))

	local gui = player.PlayerGui:WaitForChild("CurrentGUI", 10)
	local frame = gui and gui:FindFirstChild("ShopFrame", true)
	-- What the game shows here: its ProximityPrompts near the dealer (InteractClient puts one on the shop, key E).
	local function prompts()
		local out = {}
		for _, d in ipairs(workspace:GetDescendants()) do
			if d:IsA("ProximityPrompt") and d.Parent and d.Parent:IsA("Attachment") or (d:IsA("ProximityPrompt") and d.Parent and d.Parent:IsA("BasePart")) then
				local at = d.Parent:IsA("Attachment") and d.Parent.WorldPosition or d.Parent.Position
				if (at - root.Position).Magnitude < 20 then table.insert(out, d) end
			end
		end
		return out
	end
	for _, pr in ipairs(prompts()) do
		say(string.format("prompt %s enabled=%s key=%s dist=%s los=%s at %s", pr:GetFullName():sub(-60), tostring(pr.Enabled), pr.KeyboardKeyCode.Name,
			tostring(pr.MaxActivationDistance), tostring(pr.RequiresLineOfSight), tostring(pr.Parent:IsA("Attachment") and pr.Parent.WorldPosition or pr.Parent.Position)))
	end
	local pps = player.PlayerGui:FindFirstChild("ProximityPrompts")
	say("ProximityPrompts gui children: " .. tostring(pps and #pps:GetChildren() or "none"))
	for _, pr in ipairs(prompts()) do
		pr.Triggered:Connect(function() say("prompt Triggered") end)
		pr.PromptShown:Connect(function() say("prompt shown") end)
	end
	game:GetService("ProximityPromptService").PromptShown:Connect(function(pr) say("a prompt shown: " .. pr:GetFullName():sub(-40)) end)
	for attempt = 1, 5 do
		if attempt == 3 then
			-- (the prompt did not open it from the key: hold it from here, as the key would)
			for _, pr in ipairs(prompts()) do
				say("holding the prompt " .. pr:GetFullName():sub(-50))
				pcall(function() pr:InputHoldBegin() end)
				task.wait(0.3)
				pcall(function() pr:InputHoldEnd() end)
			end
		elseif attempt == 4 then
			-- (nor that: what the prompt does, by hand: the shop GUI's event, after the server's CanUseDealer answer)
			local RS = game:GetService("ReplicatedStorage")
			local ok, allowed = pcall(function() return RS.PlantsStorage.Hooks.remoteFunction:InvokeServer("CanUseDealer", { shop = dealer.Parent }) end)
			say(string.format("CanUseDealer: %s %s", tostring(ok), tostring(allowed)))
			local ev = RS:FindFirstChild("Events2") and RS.Events2:FindFirstChild("Shop")
			say("firing Events2.Shop (" .. (ev and ev.ClassName or "none") .. ")")
			if ev and ev:IsA("BindableEvent") then ev:Fire(dealer) end
		end
		say("press E")
		task.delay(1.5, function()
			for _, g in ipairs(player.PlayerGui:GetChildren()) do
				if g.Name == "CurrentGUI" then
					local f = g:FindFirstChild("ShopFrame")
					local ov = g:FindFirstChild("OpenValue")
					say(string.format("Shop_Active=%s CurrentGUI %s: OpenValue=%s ShopFrame visible=%s size=%s", tostring(_G.Shop_Active), tostring(g), ov and tostring(ov.Value) or "-",
						f and tostring(f.Visible) or "-", f and tostring(f.AbsoluteSize) or "-"))
				end
			end
		end)
		local started = os.clock()
		while os.clock() - started < 6 and not (frame and frame.Visible and frame.AbsoluteSize.X > 2) do
			task.wait(0.3)
			frame = gui and gui:FindFirstChild("ShopFrame", true)
		end
		if frame and frame.Visible then break end
	end
	if not (frame and frame.Visible) then say("the shop did not open") return end
	say("shop open")
	local main = frame:FindFirstChild("MainFrame")
	clickStep(function() return main and main:FindFirstChild("ButtonFrames") and main.ButtonFrames:FindFirstChild("GunsButton") end, "Guns tab")
	task.wait(4)
	clickStep(function()
		local guns = main and main:FindFirstChild("ListFrame1") and main.ListFrame1:FindFirstChild("GunsFrame")
		for _, d in ipairs(guns and guns:GetDescendants() or {}) do
			if d:IsA("GuiButton") and visible(d) then return d end
		end
	end, "a gun")
	task.wait(12) -- (the shop's panel follows slowly at a recording's frame rate)
	local bp = player:FindFirstChildOfClass("Backpack")
	local before = {}
	for _, t in ipairs(bp:GetChildren()) do before[t] = true end
	local gun
	for attempt = 1, 3 do
		clickStep(function()
			local bf = main and main:FindFirstChild("PictureFrame") and main.PictureFrame:FindFirstChild("BuyFrame")
			local available = bf and bf:FindFirstChild("Available")
			return available and (available:FindFirstChildWhichIsA("GuiButton", true))
		end, "Buy")
		-- (PURCHASE opens "Purchase <gun> for $<price>": its button buys)
		task.wait(5)
		clickStep(function()
			local pf = main and main:FindFirstChild("PurchaseFrames") and main.PurchaseFrames:FindFirstChild("PurchaseFrame")
			return pf and pf:FindFirstChild("TextButton")
		end, "confirm the purchase", 12)
		local started = os.clock()
		while os.clock() - started < 15 and not gun do
			task.wait(0.5)
			for _, t in ipairs(bp:GetChildren()) do
				if t:IsA("Tool") and not before[t] then gun = t end
			end
		end
		if gun then break end
		say("nothing bought yet (try " .. attempt .. ")")
	end
	if not gun then say("no new tool in the backpack") return end
	say("bought " .. gun.Name)
	task.wait(2)
	local close = frame:FindFirstChild("TopBar") and frame.TopBar:FindFirstChild("CloseButton")
	if close and visible(close) then
		local x, y = center(close)
		say(string.format("click %d %d close the shop", x, y))
	end
	task.wait(3)
	char:FindFirstChildOfClass("Humanoid"):EquipTool(gun)
	task.wait(2)
	say(string.format("equipped %s (in hand: %s)", gun.Name, tostring(gun.Parent == char)))
	say("shoot")
end)
