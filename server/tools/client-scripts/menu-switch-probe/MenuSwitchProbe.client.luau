-- Test only (GOATED(ECH)'s sync seats, as its menu switches animations): two
-- players sync, the requester plays a two-person animation, then switches to
-- another, each time as the menu does it: StopAnimationOnHumanoid first, then
-- PlayAnimation. Each player prints ("[switch] ...") whether it is seated, in
-- which seat, before and after the switch, and the SyncSeat models in Workspace.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local _ = me.Character or me.CharacterAdded:Wait()
local other
for _ = 1, 150 do
	for _, p in ipairs(Players:GetPlayers()) do if p ~= me then other = p end end
	if other and other.Character then break end
	task.wait(1)
end
if not other then print("[switch] alone") return end
task.wait(12)
local requester = me.UserId < other.UserId
local function humanoid() return me.Character and me.Character:FindFirstChild("Humanoid") end
local function syncSeat() for _, c in ipairs(workspace:GetChildren()) do if c.Name:sub(1, 9) == "SyncSeat_" then return c end end end
-- When the seat appears, and when this player is seated.
task.spawn(function()
	local appeared
	for _ = 1, 400 do
		local s = syncSeat()
		if s and not appeared then appeared = os.clock() end
		local h = humanoid()
		if appeared and h and h.Sit and h.SeatPart then
			print(string.format("[switch] %s seated %.2f s after the seat appeared (in %s)", me.Name, os.clock() - appeared, h.SeatPart.Name))
			return
		end
		task.wait(0.05)
	end
	print("[switch] " .. me.Name .. " never seated")
end)
if requester then
	RS:WaitForChild("SyncEvents"):WaitForChild("SyncPlayer"):FireServer(other)
	task.wait(3)
	RS:WaitForChild("LocalScriptAPI"):WaitForChild("StopAnimationOnHumanoid"):FireServer(me.Character.Humanoid)
	pcall(function() return RS:WaitForChild("LocalScriptAPI"):WaitForChild("PlayAnimation"):InvokeServer("FemSitDown ", me.Character) end)
end
task.wait(10)
local h = humanoid()
local before = h and h.SeatPart
print(string.format("[switch] %s before switch: Sit=%s seat=%s", me.Name, tostring(h and h.Sit), before and before:GetFullName() or "none"))
if requester then
	RS.LocalScriptAPI.StopAnimationOnHumanoid:FireServer(me.Character.Humanoid)
	pcall(function() return RS.LocalScriptAPI.PlayAnimation:InvokeServer("Cuddle Hug ", me.Character) end)
end
for i = 1, 5 do
	task.wait(1)
	h = humanoid()
	local seat = h and h.SeatPart
	local seats = {}
	for _, c in ipairs(workspace:GetChildren()) do if c.Name:sub(1, 9) == "SyncSeat_" then table.insert(seats, c.Name) end end
	print(string.format("[switch] %s %d s after switch: Sit=%s same seat=%s seat=%s; seats in Workspace: %s", me.Name, i, tostring(h and h.Sit), tostring(seat ~= nil and seat == before), seat and seat:GetFullName() or "none", table.concat(seats, ",")))
end
