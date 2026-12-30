-- Test only (physics decoding): hold the character at known positions.
local root = script.Parent:WaitForChild("HumanoidRootPart")
task.wait(3)
local targets = {
	Vector3.new(5, 20, 5), Vector3.new(100, 20, 50), Vector3.new(-200, 40, 300),
	Vector3.new(1000, 20, -1000), Vector3.new(30.5, 60.25, -7.75), Vector3.new(-3000, 100, 4000),
}
for i, p in ipairs(targets) do
	print("[tp] start", i, p)
	for _ = 1, 50 do
		root.CFrame = CFrame.new(p)
		root.AssemblyLinearVelocity = Vector3.new(0, 0, 0)
		task.wait()
	end
	print("[tp] end", i)
end
