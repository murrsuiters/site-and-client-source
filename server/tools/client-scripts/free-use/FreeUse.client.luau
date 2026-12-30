-- Free use (GOATED(ECH)): the client half of the free-use section in tools/server-scripts/rooms. A player with Free use on
-- (the Player attribute ReggieFreeUse, from the account's setting on the site) has every sync request accepted by the server
-- at once. The game still asks them with its own notification ("<name> wants to sync", SyncNotif); that one is dropped here,
-- and a notification of the same look takes its place while the sync lasts: "<name> is using you" with a KICK button
-- (the game's own un-sync, SyncEvents.RemoveSync, which also lets the server hold that player off for a while, and the animation
-- is stopped for both players). There is no OK: the notice goes when the sync does. One at a time, with a line (tools/server-scripts/rooms): a request that is held because they are with someone is dropped
-- the same way, and the one who asked sees "<name> is with someone right now".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local folder = RS:WaitForChild("ReggieFreeUse", 240)
if not folder then return end
local notice = folder:WaitForChild("Notice", 30)
local kickEvent = folder:WaitForChild("Kick", 30)
local syncEvents = RS:WaitForChild("SyncEvents", 60)
local removeSync = syncEvents and syncEvents:WaitForChild("RemoveSync", 30)
if not notice or not removeSync or not kickEvent then return end

local function stripScripts(root)
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("LuaSourceContainer") then d:Destroy() end
	end
end
local function stackOf()
	local ui = gui:FindFirstChild("SyncRequestUI")
	return ui and ui:FindFirstChild("Frame"), ui
end

-- The game's question for a request that was accepted for this player: dropped as it arrives (it can come before or after
-- the server's word, so both orders are covered), for a few seconds after the word.
local accepted = {} -- requester name -> os.clock() of the server's word
local hooked = setmetatable({}, { __mode = "k" })
local function isQuestion(child)
	if child.Name ~= "SyncNotif" then return nil end
	local who = child:FindFirstChild("PlayerName")
	return who and who.Value
end
local function hook(stack)
	if not stack or hooked[stack] then return end
	hooked[stack] = true
	stack.ChildAdded:Connect(function(child)
		local name = isQuestion(child)
		if name and accepted[name] and os.clock() - accepted[name] < 6 then child:Destroy() end
	end)
end
local function dropQuestions(name)
	local stack = stackOf()
	if not stack then return end
	for _, child in ipairs(stack:GetChildren()) do
		if isQuestion(child) == name then child:Destroy() end
	end
end
gui.ChildAdded:Connect(function(child)
	if child.Name == "SyncRequestUI" then task.defer(function() hook(child:WaitForChild("Frame", 10)) end) end
end)
hook((stackOf()))

local function dropNotice(name)
	local stack = stackOf()
	local n = stack and stack:FindFirstChild("FreeUse_" .. name)
	if n then n:Destroy() end
end

local function showNotice(name)
	local stack, ui = stackOf()
	local handler = ui and ui:FindFirstChild("SyncRequestHandler")
	local template = handler and handler:FindFirstChild("SyncNotif")
	if not stack or not template or stack:FindFirstChild("FreeUse_" .. name) then return end
	local n = template:Clone()
	stripScripts(n)
	n.Name = "FreeUse_" .. name
	local who = n:FindFirstChild("PlayerName")
	if who then who.Value = name end
	local label = n:FindFirstChild("TextLabel")
	if label then label.Text = name .. " is using you" end
	local kick, ok = n:FindFirstChild("Yes"), n:FindFirstChild("No")
	-- (the template's Yes is green and No is red: KICK is the red one here, and it takes the whole row)
	if kick and ok then
		kick.BackgroundColor3 = ok.BackgroundColor3
		ok:Destroy()
	end
	if kick then
		kick.Text = "KICK"
		-- (the template has Yes on the left half of the row and No on the right half: KICK takes the whole row)
		kick.Position = UDim2.new(0, 2, 0.5, 0)
		kick.Size = UDim2.new(1, -4, 0.5, -2)
		kick.MouseButton1Click:Connect(function()
			local other = Players:FindFirstChild(name)
			if other then
				kickEvent:FireServer(other) -- (the server tells both players to stop their animation, then this un-syncs)
				removeSync:FireServer(other)
			end
			n:Destroy()
		end)
	end
	n.Visible = true
	n.Parent = stack
	-- Gone when the sync is (the other player left or died, or either un-synced).
	task.spawn(function()
		task.wait(1)
		while n.Parent do
			local syncs = gui:FindFirstChild("Syncs")
			if not (syncs and syncs:FindFirstChild(name)) then n:Destroy() break end
			task.wait(0.5)
		end
	end)
end

-- A line near the top of the screen for a few seconds (the asker, told a request was declined).
local screen = Instance.new("ScreenGui")
screen.Name = "ReggieFreeUseNote"
screen.ResetOnSpawn = false
screen.DisplayOrder = 8
screen.Parent = gui
local noteLabel = Instance.new("TextLabel")
noteLabel.AnchorPoint = Vector2.new(0.5, 0)
noteLabel.Position = UDim2.new(0.5, 0, 0, 70)
noteLabel.Size = UDim2.fromOffset(420, 34)
noteLabel.BackgroundColor3 = Color3.fromRGB(26, 26, 30)
noteLabel.BackgroundTransparency = 0.15
noteLabel.BorderSizePixel = 0
noteLabel.Font = Enum.Font.GothamBold
noteLabel.TextSize = 15
noteLabel.TextColor3 = Color3.new(1, 1, 1)
noteLabel.Visible = false
noteLabel.Parent = screen
Instance.new("UICorner", noteLabel).CornerRadius = UDim.new(0, 8)
local noteId = 0
local function note(text)
	noteId += 1
	local mine = noteId
	noteLabel.Text = text
	noteLabel.Visible = true
	task.delay(4, function() if noteId == mine then noteLabel.Visible = false end end)
end

notice.OnClientEvent:Connect(function(kind, name, who)
	if type(name) ~= "string" then return end
	if kind == "declined" then
		accepted[name] = os.clock()
		dropQuestions(name)
		for _ = 1, 20 do
			task.wait(0.1)
			dropQuestions(name)
		end
	elseif kind == "queued" then
		note(name .. " is with someone. You are in line (#" .. tostring(who) .. ")")
	elseif kind == "accepted" then
		note(name .. " accepted your sync")
	elseif kind == "agegap" then
		note("You can't send a sync request to " .. name .. ": your ages are too far apart")
	elseif kind == "noseat" then
		note(who == "off" and "No sync seat: Autoseat is off in your Settings" or "No sync seat: you or " .. name .. " is already sitting")
	elseif kind == "busy" then
		note(who == "you" and "You are already in a sync" or (name .. " is with someone right now"))
	elseif kind == "using" then
		accepted[name] = os.clock()
		dropQuestions(name)
		showNotice(name)
		-- (the game's question may still be on its way)
		for _ = 1, 20 do
			task.wait(0.1)
			dropQuestions(name)
		end
	elseif kind == "ended" then
		accepted[name] = nil
		dropNotice(name)
	elseif kind == "stop" then
		-- KICK: this player's animation stops (the game's own call, as its Stop button makes it).
		local api = RS:FindFirstChild("LocalScriptAPI")
		local humanoid = me.Character and me.Character:FindFirstChildOfClass("Humanoid")
		local stop = api and api:FindFirstChild("StopAnimationOnHumanoid")
		if stop and humanoid then pcall(function() stop:FireServer(humanoid) end) end
	end
end)
