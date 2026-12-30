-- 2.8: character lifecycle as the client sees it.
local player = game:GetService("Players").LocalPlayer
local function onCharacter(character)
	print(string.format("[test] client CharacterAdded %s at %.3f", character:GetFullName(), workspace.DistributedGameTime))
	local humanoid = character:WaitForChild("Humanoid")
	humanoid.Died:Connect(function()
		print(string.format("[test] client Died at %.3f", workspace.DistributedGameTime))
	end)
	print("[test] client character children", #character:GetChildren(), "backpack", #player:WaitForChild("Backpack"):GetChildren())
end
player.CharacterAdded:Connect(onCharacter)
player.CharacterRemoving:Connect(function() print(string.format("[test] client CharacterRemoving at %.3f", workspace.DistributedGameTime)) end)
if player.Character then onCharacter(player.Character) end
