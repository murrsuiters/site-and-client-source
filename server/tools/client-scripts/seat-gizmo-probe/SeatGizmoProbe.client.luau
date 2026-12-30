-- Test only (Seat adjust handles: tools/client-scripts/seat-adjust, and the free-use KICK: tools/client-scripts/free-use). Two players, "Player2"
-- has Free use on (tools/server-scripts/free-use-test). "local" asks for a sync, plays an animation, switches "Move seats" on (the Player
-- attribute the Animations tab's button sets), and drags the arrows and the ring with the mouse (through the test driver); the seat must move
-- along each arrow and turn with the ring. Player2 then clicks KICK: the notice has no OK, and the animation stops for both.
-- Lines start with "[freetest]".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[freetest]", ...) end
local dom = me.Name == "local"
local _ = me.Character or me.CharacterAdded:Wait()
local camera = workspace.CurrentCamera

local function center(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function v3(v) return v and string.format("(%.2f, %.2f, %.2f)", v.X, v.Y, v.Z) or "none" end
local function shot(name) print("[uitest] shot " .. name) task.wait(1) end
local function rootOf(p) return p and p.Character and p.Character:FindFirstChild("HumanoidRootPart") end
local function seatModel()
	for _, c in ipairs(workspace:GetChildren()) do if c.Name:sub(1, 9) == "SyncSeat_" then return c end end
end
local function seatAt(m) return m and m:FindFirstChild("blueseat") and m.blueseat.Position end
local function yawOf(m)
	local seat = m and m:FindFirstChild("blueseat")
	if not seat then return 0 end
	local look = seat.CFrame.LookVector
	return math.deg(math.atan2(-look.X, -look.Z))
end
local function tokens()
	local out = {}
	local syncs = gui:FindFirstChild("Syncs")
	for _, t in ipairs(syncs and syncs:GetChildren() or {}) do table.insert(out, t.Name) end
	return #out == 0 and "none" or table.concat(out, ",")
end
local function playing(p)
	local humanoid = p.Character and p.Character:FindFirstChildOfClass("Humanoid")
	local animator = humanoid and humanoid:FindFirstChildOfClass("Animator")
	if not animator then return "no animator" end
	local ok, tracks = pcall(function() return animator:GetPlayingAnimationTracks() end)
	if not ok then return "unreadable" end
	local names = {}
	for _, t in ipairs(tracks) do table.insert(names, t.Name) end
	return #tracks .. " [" .. table.concat(names, ",") .. "]"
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
local sync = RS:WaitForChild("SyncEvents")

if dom then
	task.wait(50)
	say("asking", other.Name, "for a sync")
	sync.SendRequest:FireServer(other)
	local t0 = os.clock()
	repeat task.wait(0.25) until (gui:FindFirstChild("Syncs") and #gui.Syncs:GetChildren() > 0) or os.clock() - t0 > 10
	say("synced | my tokens:", tokens())
	task.wait(3)
	pcall(function() return RS:WaitForChild("LocalScriptAPI"):WaitForChild("PlayAnimation"):InvokeServer("FemSitDown ", me.Character) end)
	task.wait(8)
	local model = seatModel()
	say("seat:", model and model.Name or "none", "| I sit:", tostring(me.Character.Humanoid.SeatPart ~= nil), "| animation tracks (mine / theirs):", playing(me), "/", playing(other))
	say("gizmo while Move seats is off:", tostring(workspace:FindFirstChild("ReggieSeatGizmo") ~= nil), "(should be false)")
	me:SetAttribute("ReggieMoveSeats", true)
	task.wait(2)
	local part = workspace:FindFirstChild("ReggieSeatGizmo")
	local x = gui:FindFirstChild("ReggieSeatX")
	say("Move seats on: gizmo part", tostring(part ~= nil), "| arrows adornee", tostring(x and x.Adornee ~= nil), "| reset button shown", tostring(gui:FindFirstChild("ReggieSeatAdjust") and gui.ReggieSeatAdjust.Enabled))
	-- Log what the ring reports while it is dragged.
	local ring = gui:FindFirstChild("ReggieSeatTurn")
	local lastAngle = 0
	if ring then ring.MouseDrag:Connect(function(_, angle) lastAngle = angle end) end
	camera.CameraType = Enum.CameraType.Scriptable
	local c = part.Position
	camera.CFrame = CFrame.new(c + Vector3.new(0, 7, 8), c)
	task.wait(2)
	shot("gizmo")
	local function project(p) local v = camera:WorldToViewportPoint(p) return Vector2.new(v.X, v.Y) end
	-- An arrow's tip is farther from the middle than the box (the handles stand off it): try a few reaches until one is grabbed.
	local function dragOut(label, dir, axisOf)
		for _, reach in ipairs({ 4.3 }) do
			local p = seatAt(seatModel())
			local c0 = part.Position
			local a = project(c0 + dir * reach)
			local b = project(c0)
			local away = (a - b).Magnitude > 1 and (a - b).Unit or Vector2.new(1, 0)
			local e = a + away * 120
			print(string.format("[uitest] drag %s %d %d %d %d", label, a.X, a.Y, e.X, e.Y))
			task.wait(22)
			local now = seatAt(seatModel())
			local moved = now - p
			say(label, "reach", reach, "moved the seat by", v3(moved), "| partner", string.format("%.2f studs apart", (rootOf(me).Position - rootOf(other).Position).Magnitude))
			if math.abs(axisOf(moved)) > 0.1 then return end
		end
	end
	dragOut("arrowY", Vector3.new(0, 1, 0), function(v) return v.Y end)
	dragOut("arrowZ", Vector3.new(0, 0, 1), function(v) return v.Z end)
	shot("after-drags")
	-- The ring: a tangent drag at three radii.
	for _, r in ipairs({ 1.6, 2.2, 3 }) do
		local m = seatModel()
		local before = yawOf(m)
		lastAngle = 0
		local c0 = part.Position
		local a = project(c0 + Vector3.new(r, 0, 0))
		local b = project(c0 + Vector3.new(r, 0, 1.2))
		local d = b - a
		local e = a + (d.Magnitude > 1 and d.Unit or Vector2.new(0, 1)) * 90
		print(string.format("[uitest] drag ring%.1f %d %d %d %d", r, a.X, a.Y, e.X, e.Y))
		task.wait(5)
		local after = yawOf(seatModel())
		say(string.format("ring at %.1f: yaw %.1f -> %.1f (change %.1f deg) | the ring said %.2f rad", r, before, after, after - before, lastAngle))
	end
	shot("after-ring")
	say("reset:")
	local reset = gui.ReggieSeatAdjust:FindFirstChild("Reset")
	if reset then
		local rc = center(reset)
		print(string.format("[uitest] click reset %d %d", rc.X, rc.Y))
		task.wait(3)
		say("after Reset the seat is", v3(seatAt(seatModel())), "yaw", string.format("%.1f", yawOf(seatModel())))
	end
	me:SetAttribute("ReggieMoveSeats", false)
	task.wait(1.5)
	say("Move seats off again: gizmo part", tostring(workspace:FindFirstChild("ReggieSeatGizmo") ~= nil), "(should be false)")
	-- Wait for the kick.
	repeat task.wait(1) until #gui.Syncs:GetChildren() == 0 or os.clock() - t0 > 220
	task.wait(3)
	say("after the kick: my tokens:", tokens(), "| my animation tracks:", playing(me), "| theirs:", playing(other))
	task.wait(5)
else
	repeat task.wait(0.25) until (gui:FindFirstChild("Syncs") and #gui.Syncs:GetChildren() > 0)
	task.wait(2)
	local notice = gui.SyncRequestUI.Frame:FindFirstChild("FreeUse_local")
	say("notice:", notice and notice.TextLabel.Text or "none", "| children:", notice and (function() local o = {} for _, c in ipairs(notice:GetChildren()) do if c:IsA("TextButton") then table.insert(o, c.Name .. "=" .. c.Text .. string.format(" w%d", c.AbsoluteSize.X)) end end return table.concat(o, ", ") end)() or "-", "| notice width", notice and notice.AbsoluteSize.X)
	shot("notice")
	task.wait(120)
	notice = gui.SyncRequestUI.Frame:FindFirstChild("FreeUse_local")
	if notice and notice:FindFirstChild("Yes") then
		local c = center(notice.Yes)
		say("clicking KICK; animation tracks before (mine):", playing(me))
		print(string.format("[uitest] click kick %d %d", c.X, c.Y))
		task.wait(3)
		say("after KICK: my tokens:", tokens(), "| my animation tracks:", playing(me))
	else
		say("no notice to click")
	end
	task.wait(30)
end
say("done")
