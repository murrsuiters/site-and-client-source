-- Test only (Seat adjust): two players sync (Player2 has Free use, tools/server-scripts/free-use-test), "local" plays an
-- animation and then moves, turns and resets the seat with direct requests. After each step it prints where the pink seat is
-- in the blue seat's own frame, which must stay what it was at the start ("[seatreset]").
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[seatreset]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
local function seatModel()
	for _, c in ipairs(workspace:GetChildren()) do if c.Name:sub(1, 9) == "SyncSeat_" then return c end end
end
local function rel()
	local m = seatModel()
	if not (m and m:FindFirstChild("blueseat") and m:FindFirstChild("pinkseat")) then return "no seat" end
	local v = m.blueseat.CFrame:ToObjectSpace(m.pinkseat.CFrame).Position
	return string.format("%.3f, %.3f, %.3f | blue %s", v.X, v.Y, v.Z, tostring(m.blueseat.Position))
end
task.wait(25)
print("[uitest] click play 648 676")
task.wait(3)
if me.Name ~= "local" then
	task.wait(200)
	return
end
local other
for _ = 1, 120 do
	for _, p in ipairs(Players:GetPlayers()) do if p ~= me then other = p end end
	if other and other.Character then break end
	task.wait(1)
end
task.wait(50)
local sync = RS:WaitForChild("SyncEvents")
local adjust = RS:WaitForChild("ReggieSeat"):WaitForChild("Adjust")
sync.SendRequest:FireServer(other)
task.wait(4)
pcall(function() return RS:WaitForChild("LocalScriptAPI"):WaitForChild("PlayAnimation"):InvokeServer("FemSitDown ", me.Character) end)
task.wait(8)
local function step(label, f)
	f()
	task.wait(2)
	say(label, "| pink in blue's frame:", rel())
end
say("start | pink in blue's frame:", rel())
step("turn 10", function() adjust:FireServer("turn", 10) end)
step("reset", function() adjust:FireServer("reset") end)
step("3 x forward", function() for _ = 1, 3 do adjust:FireServer("move", Vector3.new(0, 0, 0.5)) task.wait(0.3) end end)
step("reset", function() adjust:FireServer("reset") end)
step("turn 10 x3", function() for _ = 1, 3 do adjust:FireServer("turn", 10) task.wait(0.3) end end)
step("reset", function() adjust:FireServer("reset") end)
step("40 x move 2 (limit)", function() for _ = 1, 40 do adjust:FireServer("move", Vector3.new(2, 0, 0)) task.wait(0.07) end end)
step("reset", function() adjust:FireServer("reset") end)
task.wait(5)
say("5 s later | pink in blue's frame:", rel())
say("done")
