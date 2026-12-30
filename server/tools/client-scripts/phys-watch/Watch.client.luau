-- Test only (server -> client physics): report where the server-moved part is.
-- Starts 3 s after the client has loaded and the part exists, so boot-up
-- (the client still settling, the part's first physics packets) does not
-- eat into the samples.
if not game:IsLoaded() then game.Loaded:Wait() end
local part = workspace:WaitForChild("PhysTest", 30)
print("[watch] part", part ~= nil)
task.wait(3)
for _ = 1, 12 do
	task.wait(0.5)
	if part then print("[watch]", part.Position, part.AssemblyLinearVelocity) end
end
