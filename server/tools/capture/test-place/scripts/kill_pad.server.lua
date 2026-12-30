-- 2.8: kills the character that touches it (Humanoid.Health = 0).
local pad = script.Parent
pad.Touched:Connect(function(hit)
	local humanoid = hit.Parent and hit.Parent:FindFirstChildOfClass("Humanoid")
	if humanoid and humanoid.Health > 0 then
		print(string.format("[test] kill pad: killing %s at %.3f", hit.Parent.Name, workspace.DistributedGameTime))
		humanoid.Health = 0
	end
end)
