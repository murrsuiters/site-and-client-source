-- Test only (tools/client-scripts/rooms-ui, rooms-chat, tools/server-scripts/rooms). Two players: "local" says something in
-- the public chat, then makes a private room named "Alpha Room" from the Rooms panel and invites Player2, who first fails to
-- walk in uninvited, then accepts the invite notification; then the room is made public, Player2 leaves and joins again
-- from the list, "local" leaves with the Teleports menu, Player2 leaves, and the room's map is taken down. Every step
-- prints the chat window's lines ("[roomtest] chat ...") so the scoping can be read off the log:
-- the joined / In public chat. lines, and who hears whom.
-- Clicks go through the test driver ("[uitest] click <name> <x> <y>"), so the panel is tested the way a player uses it.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[roomtest]", ...) end
local owner = me.Name == "local"
local char = me.Character or me.CharacterAdded:Wait()
local function root() return me.Character and me.Character:FindFirstChild("HumanoidRootPart") end

local function pageCenter(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function click(inst, label)
	-- (a scrolling list: bring the row into view first, as a player would scroll)
	local sf = inst:FindFirstAncestorOfClass("ScrollingFrame")
	if sf then
		local delta = inst.AbsolutePosition.Y - sf.AbsolutePosition.Y
		sf.CanvasPosition = Vector2.new(0, math.max(0, sf.CanvasPosition.Y + delta - sf.AbsoluteSize.Y / 2))
		task.wait(0.4)
	end
	local c = pageCenter(inst)
	print(string.format("[uitest] click %s %d %d", label, c.X, c.Y))
	task.wait(1.5)
end
local function shot(name) print("[uitest] shot " .. name) task.wait(1) end

local folder = RS:WaitForChild("ReggieRooms", 120)
say("remotes:", tostring(folder ~= nil))
local members = 0
local lockedFlag = false
folder.State.OnClientEvent:Connect(function(text)
	say("state:", (text:gsub("\n", " / "):gsub("\t", ",")))
	local room = text:match("\nroom\t[^\n]*")
	members = room and tonumber(string.split(room:sub(2), "\t")[6]) or 0
	lockedFlag = room and string.split(room:sub(2), "\t")[9] == "1" or false
end)

local beach
local function beachSpot() beach = beach or workspace:WaitForChild("TeleportPoints"):WaitForChild("Beach") return beach.Position end

local roomsGui = gui:WaitForChild("RoomsUI", 120)
local openButton = roomsGui and roomsGui:WaitForChild("RoomsButton", 30)
local panel = roomsGui and roomsGui:WaitForChild("RoomsPanel", 30)
say("ui:", tostring(roomsGui ~= nil), tostring(openButton ~= nil), tostring(panel ~= nil))

task.wait(25)
print("[uitest] click play 648 676")
task.wait(3)

local function row(prefix)
	for _, c in ipairs(panel.List:GetChildren()) do
		if c:IsA("TextButton") and c.Text:sub(1, #prefix) == prefix then return c end
	end
end
local function rows()
	local t = {}
	for _, c in ipairs(panel.List:GetChildren()) do if c:IsA("TextButton") then table.insert(t, c.Name .. "=" .. c.Text) end end
	table.sort(t)
	return table.concat(t, " | ")
end
local function waitFor(fn, seconds)
	local t = 0
	while t < seconds do
		local v = fn()
		if v then return v end
		task.wait(0.5)
		t += 0.5
	end
end
local function where(label)
	local r = root()
	say(string.format("%s: y=%.0f, %.0f studs from the Beach spawn", label, r.Position.Y, (r.Position - beachSpot()).Magnitude))
end

-- The chat window's lines (GOATED's own chat, StarterGui.ChatGui), without rich text tags.
local ChatEvent = RS:WaitForChild("ChatEvent", 120)
local function chatLines()
	local out = {}
	local g = gui:FindFirstChild("ChatGui")
	local frame = g and g:FindFirstChild("ChatContainer") and g.ChatContainer:FindFirstChild("ChatFrame")
	for _, f in ipairs(frame and frame:GetChildren() or {}) do
		if f:IsA("Frame") then
			local b = f:FindFirstChildOfClass("TextButton")
			if b then table.insert(out, (b.Text:gsub("<[^>]+>", ""):gsub("&quot;", '"'))) end
		end
	end
	return out
end
local function chat(label)
	say("chat " .. label .. ":", "[" .. table.concat(chatLines(), " | ") .. "]", "scope", tostring(me:GetAttribute("ReggieChatScope")))
end
local function sendChat(text)
	ChatEvent:FireServer({ Text = text, Type = "All", To = nil, Title = "" })
	task.wait(1)
end
local function open()
	if not panel.Visible then click(openButton, "rooms-button") end
end

if owner then
	where("start")
	open()
	say("empty panel:", rows())
	shot("rooms-empty")
	-- 1. the public chat, with Player2 in it
	waitFor(function() return Players:FindFirstChild("Player2") end, 120)
	task.wait(40) -- (Player2 is in the game and has started its part)
	chat("owner, before anything")
	sendChat("A: hello public")
	task.wait(5)
	chat("owner, after talking in public")
	-- 2. a private room with a name
	local mapRow = row("Map:")
	click(mapRow, "map") -- next map
	click(row("Public"), "visibility") -- to private
	local box
	for _, c in ipairs(panel.List:GetChildren()) do if c:IsA("TextBox") then box = c end end
	say("name box:", tostring(box ~= nil))
	if box then
		click(box, "name-box")
		print("[uitest] type Alpha Room") -- typed on the keyboard, as a player does (the headless client takes a while per key)
		task.wait(10)
		say("name typed on the keyboard:", box.Text)
		if box.Text ~= "Alpha Room" then
			box.Text = "Alpha Room"
			say("(the keyboard did not reach the box: set by the script)")
		end
	end
	say("before create:", rows())
	shot("rooms-before-create")
	click(row("Create room"), "create")
	waitFor(function() return row("Leave room") end, 20)
	task.wait(4)
	where("in my room")
	say("in-room panel:", rows())
	chat("owner, just after creating the room")
	sendChat("A: secret in the room")
	task.wait(4)
	chat("owner, after talking in the room")
	shot("rooms-owner")
	-- Player2 (a second browser, a while behind) tries the door while the room is still private and nobody is invited
	task.wait(40)
	chat("owner, after Player2 talked in public")
	click(row("Invite a player"), "invite")
	say("invite list:", rows())
	click(row("  Player2"), "invite-player2")
	say("after invite:", rows())
	-- Player2 comes in through the invite
	local arrived = waitFor(function() return members >= 2 end, 60)
	say("Player2 arrived in my room:", tostring(arrived == true))
	task.wait(3)
	sendChat("A: welcome to the room")
	task.wait(4)
	chat("owner, with Player2 in the room")
	shot("rooms-with-guest")
	-- make it public
	click(row("Make it public"), "make-public")
	task.wait(2)
	say("after making public:", rows())
	-- Player2 leaves (to the public chat) and comes back through the list
	waitFor(function() return members <= 1 end, 40)
	say("Player2 left")
	task.wait(2)
	sendChat("A: room only again")
	task.wait(8)
	chat("owner, after Player2 went to the public chat")
	local joined = waitFor(function() return members >= 2 end, 60)
	say("Player2 joined again from the list:", tostring(joined == true))
	task.wait(4)
	sendChat("A: together again")
	task.wait(4)
	chat("owner, with Player2 back")
	shot("rooms-rejoined")
	-- 3. the owner's controls: most players, a password, another map, kick, invite again
	say("owner panel:", rows())
	click(row("Most players:"), "max")
	task.wait(2)
	say("after the max click:", rows())
	local pbox
	for _, c in ipairs(panel.List:GetChildren()) do if c:IsA("TextBox") and c.PlaceholderText:find("Password") then pbox = c end end
	say("password box:", tostring(pbox ~= nil))
	if pbox then
		click(pbox, "password-box")
		pbox.Text = "sesame"
		click(row("Save password"), "save-password")
		task.wait(2)
		say("after saving the password:", rows())
	end
	-- Player2 leaves, tries a wrong password, then the right one (it is in the public list: the room is public)
	waitFor(function() return members <= 1 end, 90)
	say("Player2 left to try the password")
	local back = waitFor(function() return members >= 2 end, 90)
	say("Player2 got in with the password:", tostring(back == true))
	task.wait(3)
	click(row("Map:"), "change-map")
	local wasMap = workspace.RoomMaps:GetChildren()[1] and workspace.RoomMaps:GetChildren()[1].Name
	click(row("Move the room to"), "move-room")
	task.wait(25)
	local names = {}
	for _, c in ipairs(workspace.RoomMaps:GetChildren()) do table.insert(names, c.Name) end
	say("room map before:", tostring(wasMap), "| now:", table.concat(names, ","), "| after the move:", rows())
	where("owner after moving the room")
	shot("rooms-moved")
	click(row("Kick a player"), "kick")
	say("kick list:", rows())
	click(row("  Player2"), "kick-player2")
	task.wait(6)
	say("after the kick:", rows())
	local gone = waitFor(function() return members <= 1 end, 30)
	say("Player2 out of the room:", tostring(gone == true))
	task.wait(30) -- Player2 tries to come back and is refused
	click(row("Invite a player"), "invite-again")
	click(row("  Player2"), "invite-player2-again")
	local back2 = waitFor(function() return members >= 2 end, 90)
	say("Player2 back by invite:", tostring(back2 == true))
	task.wait(4)
	-- 4. leave with the Teleports menu (to a public map)
	local settings = gui:WaitForChild("Settings", 30)
	local tpButton = settings and settings:FindFirstChild("Teleport")
	local tpPanel = settings and settings:FindFirstChild("Frame")
	if tpButton then click(tpButton, "teleports-menu") end
	task.wait(1)
	local names = {}
	local beachRow
	for _, c in ipairs(tpPanel and tpPanel.List:GetChildren() or {}) do
		if c:IsA("TextButton") then
			table.insert(names, c.Name .. "=" .. c.Text)
			if c.Text:lower():find("beach") or c.Name:lower():find("beach") then beachRow = c end
		end
	end
	say("teleports list:", table.concat(names, " | "))
	if beachRow then click(beachRow, "teleport-beach") end
	task.wait(5)
	if (root().Position - beachSpot()).Magnitude > 700 then
		-- the click did not do it: the menu's buttons just fire this, with the map's name
		say("the click did not teleport; firing TeleportEvent like the Teleports button does")
		RS:WaitForChild("TeleportEvent"):FireServer("Beach")
	end
	waitFor(function() return members <= 1 end, 30)
	task.wait(6)
	where("after teleporting to the Beach from the room")
	chat("owner, after the Teleports menu")
	sendChat("A: public again")
	task.wait(4)
	chat("owner, after talking in public again")
	say("maps in RoomMaps right after:", tostring(#workspace:WaitForChild("RoomMaps"):GetChildren()))
	task.wait(40)
	say("maps in RoomMaps 40 s later:", tostring(#workspace.RoomMaps:GetChildren()))
	say("done")
else
	where("start")
	-- 1. walk in uninvited: refused (the room is private)
	task.wait(1)
	waitFor(function() return workspace:FindFirstChild("RoomMaps") and #workspace.RoomMaps:GetChildren() > 0 end, 120)
	task.wait(3)
	folder.Action:FireServer("join", 1)
	task.wait(4)
	where("after trying to join the private room uninvited")
	task.wait(12)
	chat("guest, public, while the owner is in the room")
	sendChat("B: public while A is in the room")
	task.wait(5)
	chat("guest, after talking in public")
	-- 2. the invite notification
	local stack = gui:WaitForChild("SyncRequestUI", 30) and gui.SyncRequestUI:WaitForChild("Frame", 30)
	local invite = waitFor(function()
		for _, c in ipairs(stack:GetChildren()) do if c.Name:sub(1, 10) == "RoomInvite" then return c end end
	end, 90)
	say("invite notification:", invite and (invite.TextLabel.Text .. " [" .. invite.Yes.Text .. "/" .. invite.No.Text .. "]") or "none")
	shot("rooms-invite")
	if invite then click(invite.Yes, "accept") end
	task.wait(4)
	where("after accepting")
	task.wait(6)
	chat("guest, just after joining the room")
	shot("rooms-guest")
	-- the panel inside the room
	open()
	say("guest panel:", rows())
	shot("rooms-guest-panel")
	task.wait(6)
	chat("guest, in the room (after the owner's welcome)")
	click(row("Leave room"), "guest-leave")
	task.wait(4)
	where("after leaving")
	chat("guest, just after leaving to the public chat")
	sendChat("B: back in public")
	task.wait(8)
	chat("guest, back in public (the owner said something in the room meanwhile)")
	-- join again from the public list (the owner made it public meanwhile)
	local entry = waitFor(function() return row("Alpha Room") end, 60)
	say("public list:", rows())
	if entry then click(entry, "join-from-list") end
	task.wait(5)
	where("after joining from the list")
	task.wait(8)
	chat("guest, back in the room")
	-- the owner sets a password: leave, try a wrong one, then the right one
	waitFor(function() return lockedFlag end, 120)
	say("the room has a password now")
	if not panel.Visible then click(openButton, "rooms-button") end
	click(row("Leave room"), "guest-leave-2")
	task.wait(5)
	local entry2 = waitFor(function() return row("Alpha Room") end, 30)
	say("public list with a password:", rows())
	local function askBox() for _, c in ipairs(panel.List:GetChildren()) do if c:IsA("TextBox") and c.PlaceholderText == "Password" then return c end end end
	if entry2 then click(entry2, "join-locked-room") end
	task.wait(2)
	say("password prompt:", rows())
	local box = askBox()
	if box then box.Text = "nope" end
	click(row("Join"), "join-wrong")
	task.wait(5)
	where("after the wrong password")
	say("answer:", rows())
	local entry3 = waitFor(function() return row("Alpha Room") end, 30)
	if entry3 then click(entry3, "join-locked-room-again") end
	task.wait(2)
	box = askBox()
	if box then box.Text = "sesame" end
	click(row("Join"), "join-right")
	task.wait(6)
	where("after the right password")
	-- the owner moves the room to another map: Player2 goes along; then it is kicked
	task.wait(30)
	where("guest after the owner moved the room")
	local rmNames = {}
	for _, c in ipairs(workspace.RoomMaps:GetChildren()) do table.insert(rmNames, c.Name) end
	say("room maps seen:", table.concat(rmNames, ","))
	waitFor(function() return me:GetAttribute("ReggieChatScope") == "public" end, 120)
	task.wait(6)
	where("guest after the kick")
	say("kicked: scope", tostring(me:GetAttribute("ReggieChatScope")), "| panel:", rows())
	chat("guest, after the kick")
	-- it tries to come back (right password): refused
	if not panel.Visible then click(openButton, "rooms-button") end
	local entry4 = waitFor(function() return row("Alpha Room") end, 30)
	if entry4 then click(entry4, "join-kicked") end
	task.wait(2)
	box = askBox()
	if box then box.Text = "sesame" end
	click(row("Join"), "join-after-kick")
	task.wait(5)
	say("answer after the kick:", rows())
	where("after trying to come back")
	-- the owner invites it again: that lets it back in (an invite is not stopped by a password or a kick)
	local stack = gui:WaitForChild("SyncRequestUI", 30) and gui.SyncRequestUI:WaitForChild("Frame", 30)
	local invite = waitFor(function()
		for _, c in ipairs(stack:GetChildren()) do if c.Name:sub(1, 10) == "RoomInvite" then return c end end
	end, 120)
	say("invite again:", invite and invite.TextLabel.Text or "none")
	if invite then click(invite.Yes, "accept-again") end
	task.wait(8)
	where("after accepting the new invite")
	task.wait(20)
	click(row("Leave room"), "guest-leave-3")
	task.wait(5)
	where("after leaving again")
	chat("guest, at the end")
	say("done")
end
