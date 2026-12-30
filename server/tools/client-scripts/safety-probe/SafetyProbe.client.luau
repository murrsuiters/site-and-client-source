-- Test only (tools/client-scripts/chat-safety). Two players: "Player2" (B) says something in the public chat every 6 seconds
-- with the server time in it, whispers "local" every 12 s, and makes a private room it invites "local" to now and again.
-- "local" (A) types the chat commands for real (keyboard, Enter): /mute, /unmute, /block, /report, /muted, and prints the
-- chat window's lines and any room invite it was shown, with the server time of each step, so what was hidden when can be
-- read off the log. A second run shows that the block was kept between visits.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local owner = me.Name == "local"
local say = function(...) print("[safetytest]", ...) end
local now = function() return math.floor(workspace:GetServerTimeNow()) end
local ChatEvent = RS:WaitForChild("ChatEvent", 120)
local folder = RS:WaitForChild("ReggieRooms", 120)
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
local function center(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function play()
	local function shown(d)
		while d and d ~= gui do
			if d:IsA("GuiObject") and not d.Visible then return false end
			if d:IsA("ScreenGui") and not d.Enabled then return false end
			d = d.Parent
		end
		return true
	end
	for _ = 1, 40 do
		local found
		for _, d in ipairs(gui:GetDescendants()) do
			if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then found = d break end
		end
		if not found then return end
		print("[uitest] click play 648 676")
		task.wait(4)
	end
end

task.wait(30)
play()
task.wait(6)

if not owner then
	-- B: talk (public) and whisper on a timer; after a while a private room with an invite for "local", twice
	local a = Players:WaitForChild("local", 60)
	local started = os.clock()
	task.spawn(function()
		local n = 0
		while os.clock() - started < 130 do
			task.wait(6)
			n += 1
			ChatEvent:FireServer({ Text = "B-pub-" .. now(), Type = "All", To = nil, Title = "" })
			if n % 2 == 0 then ChatEvent:FireServer({ Text = "B-whisper-" .. now(), Type = "Private", To = "local", Title = "" }) end
		end
	end)
	task.wait(130)
	folder.Action:FireServer("create", "Cafe", false, "Bee")
	task.wait(8)
	for round = 1, 2 do
		folder.Action:FireServer("invite", a.UserId)
		say("invite sent at", now())
		task.wait(30)
	end
	say("done")
else
	-- A
	local prefsLoaded = false
	for _ = 1, 40 do if me:GetAttribute("ReggieSafetyLoaded") then prefsLoaded = true break end task.wait(0.5) end
	local second = (me:GetAttribute("ReggieBlockedIds") or "") ~= ""
	say("saved prefs loaded:", tostring(prefsLoaded), "| blocked ids:", tostring(me:GetAttribute("ReggieBlockedIds")), "| second visit:", tostring(second))
	local stack = gui:WaitForChild("SyncRequestUI", 30):WaitForChild("Frame", 30)
	stack.ChildAdded:Connect(function(c)
		if c.Name:sub(1, 10) == "RoomInvite" then say("invite notification at", now(), c.TextLabel.Text) end
	end)
	local input = gui:WaitForChild("ChatGui"):WaitForChild("ChatContainer"):WaitForChild("ChatInput")
	local cm = require(gui.ChatGui.ChannelManager)
	local function typeChat(text)
		local c = center(input)
		print(string.format("[uitest] click chat %d %d", c.X, c.Y))
		task.wait(2)
		print("[uitest] type " .. text)
		task.wait(#text * 0.6 + 2)
		print("[uitest] key Enter")
		task.wait(3)
		local last = chatLines()
		say("typed", text, "at", now(), "->", last[#last] or "")
	end
	local function readTimes(lines)
		local pub, wh = {}, {}
		for _, l in ipairs(lines) do
			local t = l:match("B%-pub%-(%d+)") if t then table.insert(pub, t) end
			local w = l:match("B%-whisper%-(%d+)") if w then table.insert(wh, w) end
		end
		return pub, wh
	end
	local function seen(label)
		local pub = readTimes(chatLines())
		local wh = {}
		pcall(function()
			cm:SwitchChannel("Player2")
			local _, w = readTimes(chatLines())
			wh = w
			cm:SwitchChannel("All")
		end)
		local tab = gui.ChatGui.ChatContainer.ChannelsContainer:FindFirstChild("Player2")
		say(label, "| public from B:", table.concat(pub, ","), "| whispers from B:", table.concat(wh, ","), "| whisper tab:", tostring(tab ~= nil), "| server time", now())
	end
	task.wait(40)
	seen("before anything")
	if second then
		say("second visit: B was blocked last time")
		seen("start of the second visit (blocked: nothing from B)")
		task.wait(30)
		seen("still blocked")
		typeChat("/unblock Player2")
		task.wait(30)
		seen("after /unblock")
		say("done at", now())
	else
		typeChat("/mute Player2")
		task.wait(30)
		seen("while muted (public hidden, whispers still shown)")
		typeChat("/unmute Play")
		task.wait(26)
		seen("after unmute")
		typeChat("/block Player2")
		task.wait(36)
		seen("while blocked (public, whispers hidden)")
		typeChat("/report Player2 test report")
		typeChat("/muted")
		print("[uitest] shot safety-end")
		task.wait(45) -- B's invites come now: a blocked player's are not shown
		say("done at", now())
	end
end
