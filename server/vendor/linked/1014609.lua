-- Trowel wall cleanup (LinkedSource 1014609, a disabled template cloned into
-- each wall). Original implementation: removes the wall after 25 seconds.
local wall = script.Parent
if wall:IsA("Tool") then return end
task.wait(25)
wall:Destroy()
