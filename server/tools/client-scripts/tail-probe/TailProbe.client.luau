-- Test only: what is the thin pink tapered thing on the test avatar? Prints every part/accessory of the local character
-- whose name or mesh looks like a tail ("[tail] ...").
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local char = me.Character or me.CharacterAdded:Wait()
task.wait(30)
for _, d in ipairs(char:GetDescendants()) do
	local lower = d.Name:lower()
	if lower:find("tail") or (d:IsA("Accessory")) or (d:IsA("SpecialMesh") and tostring(d.MeshId):find("rbxassetid")) or d:IsA("MeshPart") then
		local extra = ""
		if d:IsA("Accessory") then extra = " accType=" .. tostring(d.AccessoryType) end
		if d:IsA("MeshPart") then extra = " mesh=" .. tostring(d.MeshId) .. " size=" .. tostring(d.Size) end
		print("[tail] " .. d.ClassName .. " " .. d:GetFullName():gsub("^.-%." .. me.Name .. "%.?", "") .. extra)
	end
end
print("[tail] done")
