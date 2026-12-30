-- Test only (Touched): drop the character onto the big trampoline pad, which
-- the server's Bouncer script answers with Torso.Velocity = (0, 200, 0).
local character = script.Parent
local root = character:WaitForChild("HumanoidRootPart")
local torso = character:WaitForChild("Torso")
local seen, value = 0, nil
torso:GetPropertyChangedSignal("Velocity"):Connect(function()
	seen += 1
	value = torso.Velocity
	root.AssemblyLinearVelocity = torso.Velocity -- relay the server's write into the owner's physics
end)
task.wait(3)
root.CFrame = CFrame.new(-134, 10, -59)
print("[bounce] dropped; relay in character:", character:FindFirstChild("Relay") ~= nil)
local top, fastest = root.Position.Y, 0
for _ = 1, 60 do
	task.wait(0.1)
	top = math.max(top, root.Position.Y)
	fastest = math.max(fastest, torso.AssemblyLinearVelocity.Y)
end
print("[bounce] highest Y", top, "fastest up", fastest, "velocity changes", seen, "value", value)
