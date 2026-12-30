-- Gear probe (task 2.1): equips each Crossroads tool and activates it, then
-- reports what the server makes. The probe aims each tool through its
-- TargetPointRelay (what the LinkedSource "Local Gui" does with the mouse),
-- at a point 30 studs ahead.
local player = game:GetService("Players").LocalPlayer
local character = player.Character or player.CharacterAdded:Wait()
local humanoid = character:WaitForChild("Humanoid")
local root = character:WaitForChild("HumanoidRootPart")
local backpack = player:WaitForChild("Backpack")
workspace.ChildAdded:Connect(function(child)
	if child:IsA("BasePart") or child:IsA("Model") or child:IsA("Explosion") then
		print("[gear] added " .. child.Name .. " " .. child.ClassName)
	end
end)
task.wait(8)
for _, name in ipairs({ "LinkedSuperball", "LinkedSlingshot", "LinkedRocketLauncher", "LinkedTrowel", "LinkedTimebomb", "LinkedSword" }) do
	local tool = backpack:WaitForChild(name, 5)
	if tool then
		humanoid:EquipTool(tool)
		task.wait(1)
		local relay = tool:FindFirstChild("TargetPointRelay")
		print("[gear] " .. name .. " relay " .. tostring(relay ~= nil))
		if relay then
			relay:FireServer(root.Position + root.CFrame.LookVector * 30 + Vector3.new(0, -2, 0))
			task.wait(0.3)
		end
		print("[gear] activate " .. name)
		tool:Activate()
		task.wait(3)
		humanoid:UnequipTools()
		task.wait(1)
	else
		print("[gear] missing " .. name)
	end
end
task.wait(6)
print("[gear] done")
