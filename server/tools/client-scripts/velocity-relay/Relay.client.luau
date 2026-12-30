-- Legacy physics only (places built before network ownership, e.g.
-- Crossroads): applies server velocity writes on the local character, which
-- the server sends as short-lived __ServerVelocity / __ServerRotVelocity
-- values (server.mjs). Lives in PlayerScripts, not in the character.
local player = game:GetService("Players").LocalPlayer
workspace.DescendantAdded:Connect(function(v)
	local character = player.Character
	if not character or not v:IsDescendantOf(character) then return end
	local part = v.Parent
	if v.Name == "__ServerVelocity" then
		part.AssemblyLinearVelocity = v.Value
	elseif v.Name == "__ServerRotVelocity" then
		part.AssemblyAngularVelocity = v.Value
	end
end)
