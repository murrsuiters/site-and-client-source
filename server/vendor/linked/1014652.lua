-- Slingshot pellet (LinkedSource 1014652, a disabled template the
-- Slingshot clones into each pellet). Original implementation: 15 damage to
-- the first humanoid it hits (not its owner), gone after 5 seconds.
local pellet = script.Parent
if not pellet:IsA("BasePart") then return end
local creator = pellet:FindFirstChild("creator")
local done = false
pellet.Touched:Connect(function(hit)
	if done or not hit.Parent then return end
	local humanoid = hit.Parent:FindFirstChildOfClass("Humanoid")
	if not humanoid or (creator and creator.Value and creator.Value.Character == hit.Parent) then return end
	done = true
	humanoid:TakeDamage(15)
	pellet:Destroy()
end)
game:GetService("Debris"):AddItem(pellet, 5)
