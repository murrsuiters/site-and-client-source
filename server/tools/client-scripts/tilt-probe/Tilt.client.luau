-- Test only (other players' characters as this client sees them): ten
-- times a second, how upright each other player's root is; every 10 s,
-- how many samples were tilted (up vector Y below 0.9) or upside down.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local samples, tilted, flipped, worst = 0, 0, 0, 1
local t0 = os.clock()
while os.clock() - t0 < 150 do
	task.wait(0.1)
	for _, p in ipairs(Players:GetPlayers()) do
		if p ~= me then
			local c = p.Character
			local root = c and c:FindFirstChild("HumanoidRootPart")
			if root then
				local y = root.CFrame.UpVector.Y
				samples += 1
				if y < 0.9 then tilted += 1 end
				if y < 0 then flipped += 1 end
				if y < worst then worst = y end
			end
		end
	end
	if samples > 0 and samples % 100 == 0 then
		print(string.format("[tilt] %s: %d samples of others, %d tilted, %d upside down, lowest up %.2f", me.Name, samples, tilted, flipped, worst))
	end
end
