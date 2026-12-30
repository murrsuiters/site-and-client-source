-- Test only (physics decoding): rest on known spots, report where it settled.
local root = script.Parent:WaitForChild("HumanoidRootPart")
task.wait(3)
local spots = { Vector3.new(2, 5, 10), Vector3.new(-5, 5, 60), Vector3.new(8, 5, -80), Vector3.new(60, 5, 60) }
for i, p in ipairs(spots) do
	root.CFrame = CFrame.new(p)
	root.AssemblyLinearVelocity = Vector3.new(0, 0, 0)
	task.wait(2.5)
	print("[ground]", i, root.Position)
end
