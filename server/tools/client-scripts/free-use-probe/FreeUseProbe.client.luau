-- Test only (Free use: tools/server-scripts/rooms, tools/client-scripts/free-use; Seat adjust: tools/client-scripts/seat-adjust).
-- Two players. "local" asks "Player2" (who has Free use on: tools/server-scripts/free-use-test) for a sync: it must be
-- accepted at once, with no question on Player2's screen but a "local is using you" notice. "local" plays an animation (the
-- game makes the seat), then uses the Seat menu's buttons (clicked through the test driver, as a player would) and a few
-- direct requests: both players must move with the seat, steps and the whole move stay small, Reset puts it back. Player2
-- tries the menu's remote (not theirs: nothing moves), then clicks KICK; "local" asks again and now gets the normal question.
-- Every line starts with "[freetest]".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[freetest]", ...) end
local dom = me.Name == "local"
local _ = me.Character or me.CharacterAdded:Wait()

local function center(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function click(inst, label)
	local c = center(inst)
	print(string.format("[uitest] click %s %d %d", label, c.X, c.Y))
	task.wait(1.4)
end
local function shot(name) print("[uitest] shot " .. name) task.wait(1) end
local function v3(v) return v and string.format("(%.2f, %.2f, %.2f)", v.X, v.Y, v.Z) or "none" end
local function rootOf(p) return p and p.Character and p.Character:FindFirstChild("HumanoidRootPart") end
local function seatModel()
	for _, c in ipairs(workspace:GetChildren()) do if c.Name:sub(1, 9) == "SyncSeat_" then return c end end
end
local function seatAt(m) return m and m:FindFirstChild("blueseat") and m.blueseat.Position end
local function tokens()
	local out = {}
	local syncs = gui:FindFirstChild("Syncs")
	for _, t in ipairs(syncs and syncs:GetChildren() or {}) do table.insert(out, t.Name .. ":IsRequester=" .. tostring(t:GetAttribute("IsRequester"))) end
	return #out == 0 and "none" or table.concat(out, ",")
end
local function questions()
	local ui = gui:FindFirstChild("SyncRequestUI")
	local n, names = 0, {}
	for _, c in ipairs(ui and ui.Frame:GetChildren() or {}) do
		if c:IsA("GuiObject") then n += 1 table.insert(names, c.Name .. "[" .. (c:FindFirstChild("TextLabel") and c.TextLabel.Text or "?") .. "]") end
	end
	return n, table.concat(names, ", ")
end

task.wait(25)
print("[uitest] click play 648 676")
task.wait(3)
local other
for _ = 1, 120 do
	for _, p in ipairs(Players:GetPlayers()) do if p ~= me then other = p end end
	if other and other.Character then break end
	task.wait(1)
end
if not other then say("alone") return end
say(me.Name, "free use attribute:", tostring(me:GetAttribute("ReggieFreeUse")), "| other's:", tostring(other:GetAttribute("ReggieFreeUse")))
local sync = RS:WaitForChild("SyncEvents")
local adjust = RS:WaitForChild("ReggieSeat"):WaitForChild("Adjust")

if dom then
	task.wait(50) -- (the other player's client is still loading when its character first shows: seats made before it is in the game miss it)
	say("asking", other.Name, "for a sync")
	sync.SendRequest:FireServer(other)
	local t0 = os.clock()
	repeat task.wait(0.25) until (gui:FindFirstChild("Syncs") and #gui.Syncs:GetChildren() > 0) or os.clock() - t0 > 10
	say("synced after", string.format("%.1f s", os.clock() - t0), "| my tokens:", tokens())
	task.wait(3)
	local ok, err = pcall(function() return RS:WaitForChild("LocalScriptAPI"):WaitForChild("PlayAnimation"):InvokeServer("FemSitDown ", me.Character) end)
	say("play:", tostring(ok), tostring(err))
	task.wait(8)
	local model = seatModel()
	local humanoid = me.Character:FindFirstChildOfClass("Humanoid")
	say("seat:", model and model.Name or "none", "| I sit:", tostring(humanoid.SeatPart ~= nil), "| partner sits:", tostring(other.Character and other.Character.Humanoid.SeatPart ~= nil))
	local screen = gui:FindFirstChild("ReggieSeatAdjust")
	say("menu shown:", tostring(screen and screen.Enabled))
	shot("seat-menu")
	local panel = screen and screen.Panel
	local home = seatAt(model)
	local function report(label)
		local m = seatModel()
		say(label, "| blue", v3(seatAt(m)), "| pink", v3(m and m:FindFirstChild("pinkseat") and m.pinkseat.Position), "| me", v3(rootOf(me) and rootOf(me).Position), "| partner", v3(rootOf(other) and rootOf(other).Position),
			"| apart", string.format("%.2f", (rootOf(me).Position - rootOf(other).Position).Magnitude))
	end
	report("before")
	if panel then
		for _, step in ipairs({ { "Forward", 2 }, { "TurnLeft", 1 } }) do
			for i = 1, step[2] do
				click(panel[step[1]], step[1])
				task.wait(0.8)
				report(string.format("after %s %d", step[1], i))
			end
		end
	end
	-- Direct requests: one far too big (cut to a step), and a long run (kept within MAX_FAR of where the seat started).
	local before = seatAt(seatModel())
	adjust:FireServer("move", Vector3.new(100, 0, 0))
	task.wait(1)
	say("a 100-stud request moved the seat", string.format("%.2f", (seatAt(seatModel()) - before).Magnitude), "studs")
	for _ = 1, 25 do adjust:FireServer("move", Vector3.new(2, 0, 0)) task.wait(0.07) end
	task.wait(1)
	local m = seatModel()
	local off = seatAt(m) - home
	say("after a long run: along the ground", string.format("%.2f", Vector3.new(off.X, 0, off.Z).Magnitude), "studs from where it started (the limit is 20)")
	for _ = 1, 8 do adjust:FireServer("move", Vector3.new(0, 2, 0)) task.wait(0.07) end
	task.wait(1)
	say("after going up: height above the start", string.format("%.2f", seatAt(seatModel()).Y - home.Y), "(the limit is 6)")
	if panel then click(panel.Reset, "Reset") task.wait(1) end
	report("after Reset")
	say("back at the start:", string.format("%.2f", (seatAt(seatModel()) - home).Magnitude), "studs off")
	-- B kicks about now; wait for it, then ask again.
	repeat task.wait(1) until #gui.Syncs:GetChildren() == 0 or os.clock() - t0 > 150
	say("after the kick: my tokens:", tokens(), "| seat:", tostring(seatModel() and seatModel().Name or "gone"))
	task.wait(2)
	say("asking again")
	sync.SendRequest:FireServer(other)
	task.wait(6)
	say("after asking again: my tokens:", tokens(), "(none = not accepted at once)")
	task.wait(20)
else
	local t0
	repeat task.wait(0.25) until (gui:FindFirstChild("Syncs") and #gui.Syncs:GetChildren() > 0)
	t0 = os.clock()
	task.wait(1.5)
	local n, names = questions()
	say("synced; my tokens:", tokens(), "| things in the notification stack:", n, names)
	shot("free-use-notice")
	local last = os.clock()
	while os.clock() - t0 < 70 do
		task.wait(3)
		local m = seatModel()
		say(string.format("t+%d", os.clock() - t0), "seat", v3(seatAt(m)), "| me", v3(rootOf(me) and rootOf(me).Position), "| sit", tostring(me.Character.Humanoid.SeatPart ~= nil))
	end
	-- Not mine: moving the seat must do nothing.
	local m = seatModel()
	local at = seatAt(m)
	for _ = 1, 5 do adjust:FireServer("move", Vector3.new(2, 0, 0)) task.wait(0.1) end
	adjust:FireServer("reset")
	task.wait(1)
	say("my own attempts to move the seat moved it", string.format("%.2f", at and seatModel() and (seatAt(seatModel()) - at).Magnitude or -1), "studs (should be 0)")
	local notice = gui.SyncRequestUI.Frame:FindFirstChild("FreeUse_local")
	say("notice:", notice and notice.TextLabel.Text or "none", "| buttons:", notice and (notice.Yes.Text .. "/" .. notice.No.Text) or "-")
	if notice then click(notice.Yes, "kick") end
	task.wait(3)
	say("after KICK: my tokens:", tokens(), "| seat:", tostring(seatModel() and seatModel().Name or "gone"))
	-- A asks again: now the game's own question shows.
	task.wait(10)
	local n2, names2 = questions()
	say("after the second request: my tokens:", tokens(), "| notification stack:", n2, names2)
	shot("second-request")
	task.wait(10)
end
say("done")
