-- Test only (a recording, tools/client-scripts/ohio-tour): every player gets $50,000 cash once their data has loaded, so the
-- recording can buy a gun (a new player has $0 cash; buying from the bank is off in OHIO). Run with SERVER_TEST_SCRIPT.
local Players = game:GetService("Players")
local ServerStorage = game:GetService("ServerStorage")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local function give(player)
	for _ = 1, 600 do
		local pd = ServerStorage:FindFirstChild("PlayerbaseData") and ServerStorage.PlayerbaseData:FindFirstChild(player.Name)
		local pd2 = ReplicatedStorage:FindFirstChild("PlayerbaseData2") and ReplicatedStorage.PlayerbaseData2:FindFirstChild(player.Name)
		local loaded = pd2 and pd2:FindFirstChild("Loaded")
		local cash = pd and pd:FindFirstChild("Cash")
		if cash and loaded and loaded.Value == true then
			task.wait(2)
			-- (through the game's own money event, the way a cash register or a dropped bill pays: the HUD shows it)
			if cash.Value < 50000 then
				ServerStorage.Events3.nMonee:Fire("IU3898EJKLOY89TYZJDKLJGYI390WKHJSDHG9UKLJLEDGKLJERG9U", player, "Cash", 50000 - cash.Value)
				task.wait(1)
			end
			print(string.format("[ohio-tour] %s has $%d cash", player.Name, cash.Value))
			return
		end
		task.wait(0.5)
	end
	print("[ohio-tour] no player data for " .. player.Name)
end
Players.PlayerAdded:Connect(function(p) task.spawn(give, p) end)
for _, p in ipairs(Players:GetPlayers()) do task.spawn(give, p) end

-- The recording's browser draws in software at 1-2 frames a second with the whole city, where a 300-stud walk takes many
-- minutes: once the player is in the city, they are put a dozen studs from a street-level gun dealer (CTP: the game's own
-- "teleported on purpose" tag, so its movement anti-cheat lets it be), and the recording walks from there.
local function nearDealer(player)
	for _ = 1, 600 do
		local char = player.Character
		local root = char and char:FindFirstChild("HumanoidRootPart")
		local hum = char and char:FindFirstChildOfClass("Humanoid")
		if root and hum and char.Parent and char.Parent.Name == "Characters" and root.Position.X < -1000 then
			task.wait(4)
			local best
			for _, s in ipairs(workspace.Map.Shopz:GetChildren()) do
				local t, mp = s:FindFirstChild("Type"), s:FindFirstChild("MainPart")
				if mp and t and t.Value == "IllegalStore" and math.abs(mp.Position.Y - 4) < 8 then
					if not best or (mp.Position - root.Position).Magnitude < (best.Position - root.Position).Magnitude then best = mp end
				end
			end
			if not best then return end
			local look = best.CFrame.LookVector
			local spot = best.Position + Vector3.new(look.X, 0, look.Z).Unit * 14 + Vector3.new(0, 3, 0)
			if _G.cTag then _G.cTag(hum, "CTP", 10) end
			-- (the client moves its own character there: it owns its physics; the server's move alone can be undone by it)
			player:SetAttribute("ReggieTourSpot", spot)
			root.CFrame = CFrame.lookAt(spot, Vector3.new(best.Position.X, spot.Y, best.Position.Z))
			print(string.format("[ohio-tour] %s put 14 studs from the dealer at %s", player.Name, tostring(best.Position)))
			return
		end
		task.wait(0.5)
	end
end
Players.PlayerAdded:Connect(function(p) task.spawn(nearDealer, p) end)
for _, p in ipairs(Players:GetPlayers()) do task.spawn(nearDealer, p) end
