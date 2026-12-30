-- Morph probe: what this client sees of the other players' characters
-- ("[morph] ..." lines): their children and how many parts, every 20 s.
local Players = game:GetService("Players")
for _ = 1, 8 do
	task.wait(20)
	for _, other in ipairs(Players:GetPlayers()) do
		local c = other.Character
		if c then
			local names, parts, visible = {}, 0, 0
			for _, x in ipairs(c:GetChildren()) do table.insert(names, x.Name) end
			for _, d in ipairs(c:GetDescendants()) do
				if d:IsA("BasePart") then
					parts += 1
					if d.Transparency < 1 then visible += 1 end
				end
			end
			print(string.format("[morph] %s sees %s: %d parts (%d visible) children %s", Players.LocalPlayer.Name, other.Name, parts, visible, table.concat(names, ",")))
			-- Parts far from the body (not held on by their welds), and joints without both parts.
			local root = c:FindFirstChild("HumanoidRootPart")
			if root then
				local far, broken = {}, {}
				for _, d in ipairs(c:GetDescendants()) do
					if d:IsA("BasePart") and (d.Position - root.Position).Magnitude > 8 then
						table.insert(far, string.format("%s(%.0f)", d:GetFullName():gsub("^.-%.", ""), (d.Position - root.Position).Magnitude))
					elseif d:IsA("JointInstance") and (not d.Part0 or not d.Part1) then
						table.insert(broken, string.format("%s[%s,%s]", (d:GetFullName():gsub("^.-%.", "")), tostring(d.Part0), tostring(d.Part1)))
					end
				end
				print(string.format("[morph] %s sees %s: %d far parts %s; %d joints missing a part %s", Players.LocalPlayer.Name, other.Name, #far, table.concat(far, " ", 1, math.min(#far, 6)), #broken, table.concat(broken, " ", 1, math.min(#broken, 6))))
			end
		end
	end
end
