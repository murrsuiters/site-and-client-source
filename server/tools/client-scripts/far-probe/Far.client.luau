-- Test only (physics decoding): hold the character at far positions.
local root = script.Parent:WaitForChild("HumanoidRootPart")
task.wait(3)
local targets = {
	Vector3.new(1500, 20, 10), Vector3.new(-2000, 30, 0), Vector3.new(0, 40, 3000),
	Vector3.new(5000, 10, -6000), Vector3.new(100, 2000, 100), Vector3.new(-1100.5, 1200.25, 1300.75),
}
for i, p in ipairs(targets) do
	print("[far] start", i, p)
	for _ = 1, 50 do
		root.CFrame = CFrame.new(p)
		root.AssemblyLinearVelocity = Vector3.zero
		task.wait()
	end
end
print("[far] done")
