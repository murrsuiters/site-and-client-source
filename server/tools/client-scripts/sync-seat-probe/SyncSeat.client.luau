-- Test only (GOATED(ECH)'s sync seats): two players sync (the requester is
-- the one with the smaller UserId: SyncEvents.SyncPlayer, as the menu
-- sends it), then the requester plays a two-person animation
-- (LocalScriptAPI.PlayAnimation). The server makes a SyncSeat_<requester>
-- and seats both (Seat:Sit). Each player prints, from its own client,
-- whether it sits and how far its root is from its seat.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
print("[seatprobe] running")
local _ = me.Character or me.CharacterAdded:Wait()
local other
for _ = 1, 150 do
	for _, p in ipairs(Players:GetPlayers()) do if p ~= me then other = p end end
	if other and other.Character then break end
	task.wait(1)
end
if not other then print("[seatprobe] alone") return end
task.wait(12)
local requester = me.UserId < other.UserId
if requester then
	RS:WaitForChild("SyncEvents"):WaitForChild("SyncPlayer"):FireServer(other)
	task.wait(3)
	print("[seatprobe] synced:", #me.PlayerGui:WaitForChild("Syncs"):GetChildren())
	local ok, err = pcall(function() return RS:WaitForChild("LocalScriptAPI"):WaitForChild("PlayAnimation"):InvokeServer("FemSitDown ", me.Character) end)
	print("[seatprobe] play:", ok, err)
end
for _ = 1, 10 do
	task.wait(2)
	local h = me.Character and me.Character:FindFirstChild("Humanoid")
	local root = me.Character and me.Character:FindFirstChild("HumanoidRootPart")
	-- The game names the seat after whichever of the two it counts as requester.
	local model
	for _, c in ipairs(workspace:GetChildren()) do if c.Name:sub(1, 9) == "SyncSeat_" then model = c end end
	local near, nearName
	for _, s in ipairs(model and model:GetChildren() or {}) do
		if s:IsA("Seat") and root then
			local d = (s.Position - root.Position).Magnitude
			if not near or d < near then near, nearName = d, s.Name end
		end
	end
	local other = Players:GetPlayers()[1] == me and Players:GetPlayers()[2] or Players:GetPlayers()[1]
	local otherRoot = other and other.Character and other.Character:FindFirstChild("HumanoidRootPart")
	-- The template's seats hide themselves (Transparency 1) while occupied.
	local blue = model and model:FindFirstChild("blueseat")
	local pink = model and model:FindFirstChild("pinkseat")
	print(string.format("[seatprobe] %s Sit=%s state=%s seat=%s nearest-seat=%s %s partner-dist=%s transparency blue %s pink %s",
		me.Name, tostring(h and h.Sit), tostring(h and h:GetState()), model and model.Name or "none",
		nearName or "-", near and string.format("%.2f", near) or "-",
		(otherRoot and root) and string.format("%.2f", (otherRoot.Position - root.Position).Magnitude) or "-",
		blue and string.format("%.2f", blue.Transparency) or "-", pink and string.format("%.2f", pink.Transparency) or "-"))
end
-- Unsync (the menu's RemoveSync): the game destroys the SyncSeat model.
if requester then
	RS.SyncEvents.RemoveSync:FireServer(other)
end
task.wait(3)
local left = 0
for _, c in ipairs(workspace:GetChildren()) do if c.Name:sub(1, 9) == "SyncSeat_" then left += 1 end end
print("[seatprobe] after unsync: sync seat models left", left)
print("[seatprobe] done")
