-- Menu extras for GOATED(ECH) (and any game with the same menu), added to its own menus when they appear:
--   * Animations tab: an "Anchor" button next to Speed. It anchors your character's root part where you stand, so a solo
--     animation doesn't make you drift. It lets go on its own when you sit (a sync seat) or respawn.
--   * Animations tab: a "Move seats" switch beside it. On, a player who sits on a sync or bot seat (the one who asked for the sync or the one who was asked,
--     or a player with their bot) gets arrows and a ring on the seat to drag (tools/client-scripts/seat-adjust); it is the Player
--     attribute ReggieMoveSeats here. Off by default.
--   * Settings tab: "Moan sounds" and "Mute sex sounds" (see below). (The "Rod crop" switch that was here is gone: the rod crop, tools/client-scripts/body-clip, is on for everyone.)
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local GREEN, RED = Color3.fromRGB(100, 200, 100), Color3.fromRGB(200, 100, 100)

local function stripScripts(root)
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("LuaSourceContainer") then d:Destroy() end
	end
end

-- A button with the look of `model` (a TextButton of the game's own), without its scripts.
local function lookAlike(model, name, text)
	local b = model:Clone()
	stripScripts(b)
	b.Name = name
	b.Text = text
	b.Visible = true
	return b
end

-- ---- Anchor ------------------------------------------------------------------------------------------------------

task.spawn(function()
	local menu = gui:WaitForChild("Menu", 180)
	local panel = menu and menu:WaitForChild("Animation", 60)
	local speed = panel and panel:WaitForChild("Speed", 60)
	if not speed then return end
	-- Room for it: Speed keeps the left half of its row.
	speed.AnchorPoint = Vector2.new(0, 0)
	speed.Position = UDim2.new(0.04, 0, speed.Position.Y.Scale, speed.Position.Y.Offset)
	speed.Size = UDim2.new(0.3, 0, speed.Size.Y.Scale, speed.Size.Y.Offset)
	local button = Instance.new("TextButton")
	button.Name = "AnchorButton"
	button.AnchorPoint = Vector2.new(0, 0)
	button.Position = UDim2.new(0.36, 0, speed.Position.Y.Scale, speed.Position.Y.Offset)
	button.Size = UDim2.new(0.28, 0, speed.Size.Y.Scale, speed.Size.Y.Offset)
	button.BackgroundColor3 = speed.BackgroundColor3
	button.BackgroundTransparency = speed.BackgroundTransparency
	button.BorderSizePixel = 0
	button.FontFace = speed.FontFace
	button.TextScaled = true
	button.TextColor3 = Color3.new(1, 1, 1)
	button.Text = "Anchor: OFF"
	local corner = speed:FindFirstChildOfClass("UICorner")
	if corner then corner:Clone().Parent = button end
	button.Parent = panel

	-- Move seats: shows the handles on the player's own sync seat.
	local seatsButton = button:Clone()
	seatsButton.Name = "MoveSeatsButton"
	seatsButton.Position = UDim2.new(0.68, 0, speed.Position.Y.Scale, speed.Position.Y.Offset)
	seatsButton.Size = UDim2.new(0.28, 0, speed.Size.Y.Scale, speed.Size.Y.Offset)
	seatsButton.Text = "Move seats: OFF"
	seatsButton.Parent = panel
	local function showSeats()
		local on = me:GetAttribute("ReggieMoveSeats") == true
		seatsButton.Text = on and "Move seats: ON" or "Move seats: OFF"
		seatsButton.TextColor3 = on and GREEN or Color3.new(1, 1, 1)
	end
	seatsButton.MouseButton1Click:Connect(function()
		me:SetAttribute("ReggieMoveSeats", not (me:GetAttribute("ReggieMoveSeats") == true))
		showSeats()
	end)
	showSeats()

	-- Anchor: a seat under you where you stand (the server's, Workspace.AnchorSeat_<name>: tools/server-scripts/rooms "Anchor seat"),
	-- so a solo animation stays in place, and Move seats moves and turns it like a sync seat. The button shows the Player attribute
	-- ReggieAnchored (the server turns it off when you jump off, take a sync seat, respawn).
	local anchorEvent = RS:WaitForChild("ReggieSeat", 120)
	anchorEvent = anchorEvent and anchorEvent:WaitForChild("Anchor", 30)
	local function show()
		local on = me:GetAttribute("ReggieAnchored") == true
		button.Text = on and "Anchor: ON" or "Anchor: OFF"
		button.TextColor3 = on and GREEN or Color3.new(1, 1, 1)
	end
	button.MouseButton1Click:Connect(function()
		if anchorEvent then anchorEvent:FireServer(me:GetAttribute("ReggieAnchored") ~= true) end
	end)
	me:GetAttributeChangedSignal("ReggieAnchored"):Connect(show)
	show()
end)

-- ---- Settings: Morphs off on rejoin / room exit ---------------------------------------------------------------------------
-- ON (the default): joining the game puts you in with your morphs off (naked; "Morphs: ON" in the Morph tab puts them back) and leaving a
-- room takes them off too. OFF: your morphs come back on rejoin and leaving a room changes nothing. The server keeps it
-- (tools/server-scripts/morph-persist, the Player attribute ReggieMorphAuto).
task.spawn(function()
	local settings = gui:WaitForChild("Settings", 180)
	local window = settings and settings:WaitForChild("SETTINGS", 60)
	local list = window and window:WaitForChild("ScrollingFrame", 60)
	local model = list and list:WaitForChild("UIHoverSounds", 60)
	local remote = RS:WaitForChild("ReggieMorphAuto", 120)
	if not model or not remote or list:FindFirstChild("zzMorphAuto") then return end
	local b = lookAlike(model, "zzMorphAuto", "")
	b.LayoutOrder = 903
	local function paint()
		local on = me:GetAttribute("ReggieMorphAuto") ~= false
		b.Text = on and "Auto morphs off: ON" or "Auto morphs off: OFF"
		b.TextColor3 = on and GREEN or RED
	end
	b.MouseButton1Click:Connect(function() remote:FireServer(me:GetAttribute("ReggieMorphAuto") == false) end)
	me:GetAttributeChangedSignal("ReggieMorphAuto"):Connect(paint)
	paint()
	b.Parent = list
end)

-- ---- Settings: Moan sounds ---------------------------------------------------------------------------------------
-- Default (the game's), Cat, Boy (the puppy clips; the pack is still called "puppy" inside) or None (no moans, the folders stay empty): the server fills this character's moan folders with that pack (tools/server-scripts/rooms,
-- "Moan sounds"), so everyone hears this character with that voice. Kept between visits (settings-store, key "moanpack").
task.spawn(function()
	local settings = gui:WaitForChild("Settings", 180)
	local window = settings and settings:WaitForChild("SETTINGS", 60)
	local list = window and window:WaitForChild("ScrollingFrame", 60)
	local model = list and list:WaitForChild("UIHoverSounds", 60)
	local folder = RS:WaitForChild("ReggieMoan", 120)
	local remote = folder and folder:WaitForChild("Set", 30)
	if not model or not remote then return end
	local PACKS = { "default", "cat", "puppy", "none" }
	local LABEL = { default = "Default", cat = "Cat", puppy = "Boy", none = "None" }
	local current = "default"
	local b = lookAlike(model, "zzMoanPack", "")
	b.LayoutOrder = 902
	local function paint()
		b.Text = "Moan sounds: " .. LABEL[current]
		b.TextColor3 = current == "default" and RED or GREEN
	end
	local function choose(pack)
		current = pack
		remote:FireServer(pack)
		if shared.ReggieSettings then shared.ReggieSettings.set("moanpack", pack) end
		paint()
	end
	b.MouseButton1Click:Connect(function()
		local at = table.find(PACKS, current) or 1
		choose(PACKS[at % #PACKS + 1])
	end)
	paint()
	b.Parent = list
	-- What was chosen on an earlier visit.
	task.spawn(function()
		local waited = 0
		while not shared.ReggieSettings and waited < 100 do task.wait(0.1) waited += 1 end
		local saved = shared.ReggieSettings and shared.ReggieSettings.get("moanpack", "default")
		if saved == "cat" or saved == "puppy" or saved == "none" then
			local deadline = os.clock() + 60
			while not (me.Character and me.Character:FindFirstChild("HumanoidRootPart")) and os.clock() < deadline do task.wait(0.5) end
			choose(saved)
		end
	end)
end)

-- ---- Settings: Mute sex sounds ------------------------------------------------------------------------------------
-- ON: this player hears no moans, plaps or wet sounds from anyone (their own included). Only on this screen; the others still
-- hear them. LocalAudioHandler plays each one as a copy, put straight in the character's HumanoidRootPart, of a sound from that
-- root's Moan, LocalMoans or Sex folder or from ReplicatedStorage.Sounds.Wet: a copy that turns up there with one of those
-- SoundIds gets volume 0 before it plays. Kept between visits (settings-store, key "mutesexsounds").
task.spawn(function()
	local muted = false
	local function wetIds()
		local ids = {}
		local sounds = RS:FindFirstChild("Sounds")
		local wet = sounds and sounds:FindFirstChild("Wet")
		if wet then
			for _, w in ipairs(wet:GetChildren()) do
				if w:IsA("Sound") then ids[w.SoundId] = true end
			end
		end
		return ids
	end
	local wet = wetIds()
	local function isSexSound(sound, root)
		if wet[sound.SoundId] then return true end
		for _, name in ipairs({ "Moan", "LocalMoans", "Sex" }) do
			local folder = root:FindFirstChild(name)
			if folder then
				for _, c in ipairs(folder:GetChildren()) do
					if c:IsA("Sound") and c.SoundId == sound.SoundId then return true end
				end
			end
		end
		return false
	end
	workspace.DescendantAdded:Connect(function(d)
		if not muted or not d:IsA("Sound") then return end
		local root = d.Parent
		if not root or root.Name ~= "HumanoidRootPart" then return end
		if next(wet) == nil then wet = wetIds() end
		if isSexSound(d, root) then d.Volume = 0 end
	end)

	local settings = gui:WaitForChild("Settings", 180)
	local window = settings and settings:WaitForChild("SETTINGS", 60)
	local list = window and window:WaitForChild("ScrollingFrame", 60)
	local model = list and list:WaitForChild("UIHoverSounds", 60)
	if not model or list:FindFirstChild("zzMuteSex") then return end
	local b = lookAlike(model, "zzMuteSex", "")
	b.LayoutOrder = 904
	local function paint()
		b.Text = muted and "Mute sex sounds: ON" or "Mute sex sounds: OFF"
		b.TextColor3 = muted and GREEN or RED
	end
	b.MouseButton1Click:Connect(function()
		muted = not muted
		if shared.ReggieSettings then shared.ReggieSettings.set("mutesexsounds", muted) end
		paint()
	end)
	paint()
	b.Parent = list
	-- What was chosen on an earlier visit.
	local waited = 0
	while not shared.ReggieSettings and waited < 100 do task.wait(0.1) waited += 1 end
	if shared.ReggieSettings and shared.ReggieSettings.get("mutesexsounds", false) == true then
		muted = true
		paint()
	end
end)

-- ---- Animation panel: no gradient --------------------------------------------------------------------------------------------
-- The animations panel (PlayerGui.AnimModernUI.MainFrame) is drawn with a UIGradient (dark, tilted 45 degrees) over its flat colour: taken
-- off, the panel is the flat colour it already has.
task.spawn(function()
	local ui = gui:WaitForChild("AnimModernUI", 240)
	local main = ui and ui:WaitForChild("MainFrame", 60)
	if not main then return end
	local function clean(child) if child:IsA("UIGradient") then child:Destroy() end end
	for _, child in ipairs(main:GetChildren()) do clean(child) end
	main.ChildAdded:Connect(clean)
end)
