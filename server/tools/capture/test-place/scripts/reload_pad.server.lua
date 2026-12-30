-- 2.8: respawns the player at once with Player:LoadCharacter().
local pad = script.Parent
local Players = game:GetService("Players")
local cooldown = {}
pad.Touched:Connect(function(hit)
	local player = hit.Parent and Players:GetPlayerFromCharacter(hit.Parent)
	if not player or cooldown[player] then return end
	cooldown[player] = true
	print(string.format("[test] reload pad: LoadCharacter for %s at %.3f", player.Name, workspace.DistributedGameTime))
	player:LoadCharacter()
	task.wait(3)
	cooldown[player] = nil
end)
