-- Test only (GOATED(ECH)'s PLAYER STUFF menu): what typing ids in its boxes
-- does. Fires the remotes as the menu's CatalogAccHandler does when a box
-- loses focus (the id as text), then prints what the character wears.
local player = game:GetService("Players").LocalPlayer
local RS = game:GetService("ReplicatedStorage")
local RE = RS:WaitForChild("CatalogStuff", 90)
local REUser = RS:WaitForChild("CharUser", 90)
if not (RE and REUser) then print("[catprobe] no CatalogStuff / CharUser remote") return end
print("[catprobe] running")
local _ = player.Character or player.CharacterAdded:Wait()
task.wait(15)
local function wearing(tag)
	local c = player.Character
	local parts = {}
	local accessories = 0
	for _, x in ipairs(c:GetChildren()) do
		if x:IsA("Shirt") then table.insert(parts, "Shirt=" .. x.ShirtTemplate)
		elseif x:IsA("Pants") then table.insert(parts, "Pants=" .. x.PantsTemplate)
		elseif x:IsA("ShirtGraphic") then table.insert(parts, "TShirt=" .. x.Graphic)
		elseif x:IsA("Accoutrement") then
			local h = x:FindFirstChild("Handle")
			accessories += 1
			if not h or not h:FindFirstChild("AccessoryWeld") then table.insert(parts, "loose:" .. x.Name) end
			if x.Name:lower():find("cap") then table.insert(parts, "Acc:" .. x.Name) end
		end
	end
	table.insert(parts, "accessories=" .. accessories)
	local face = c:FindFirstChild("Head") and c.Head:FindFirstChild("face")
	table.insert(parts, "face=" .. (face and face.Texture or "none"))
	print("[catprobe]", tag, table.concat(parts, " "))
end
wearing("start")
RE:FireServer("607785314", "Shirt") task.wait(8) wearing("shirt")
RE:FireServer("301811432", "Pants") task.wait(8) wearing("pants")
RE:FireServer("607702162") task.wait(8) wearing("hat")
RE:FireServer("144075659", "Face") task.wait(8) wearing("face")
REUser:FireServer("Roblox") task.wait(15) wearing("charuser")
print("[catprobe] done")
