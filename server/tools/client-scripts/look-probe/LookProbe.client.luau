-- Test only: what each player's character wears, as this client sees it
-- ("[look] ..." lines every 10 s): shirt, pants, accessories, torso colour.
local Players = game:GetService("Players")
for _ = 1, 30 do
	task.wait(10)
	for _, p in ipairs(Players:GetPlayers()) do
		local c = p.Character
		if c then
			local shirt = c:FindFirstChildOfClass("Shirt")
			local pants = c:FindFirstChildOfClass("Pants")
			local acc = {}
			for _, x in ipairs(c:GetChildren()) do if x:IsA("Accessory") then table.insert(acc, x.Name) end end
			table.sort(acc)
			local torso = c:FindFirstChild("Torso") or c:FindFirstChild("UpperTorso")
			print(string.format("[look] %s sees %s (%d): shirt=%s pants=%s torso=%s accessories=%d %s", Players.LocalPlayer.Name, p.Name, p.UserId,
				shirt and shirt.ShirtTemplate:match("%d+$") or "none", pants and pants.PantsTemplate:match("%d+$") or "none",
				torso and tostring(torso.BrickColor) or "?", #acc, table.concat(acc, ",", 1, math.min(#acc, 4))))
		end
	end
end
