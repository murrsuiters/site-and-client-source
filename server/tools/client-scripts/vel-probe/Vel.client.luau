-- Test only (physics decoding): hold known positions while setting known velocities.
local root = script.Parent:WaitForChild("HumanoidRootPart")
task.wait(3)
local tests = {
	{ Vector3.new(10, 0, 0), Vector3.new(0, 0, 0) }, { Vector3.new(0, 20, 0), Vector3.new(0, 0, 0) },
	{ Vector3.new(0, 0, -30), Vector3.new(0, 0, 0) }, { Vector3.new(5, -7, 3), Vector3.new(0, 0, 0) },
	{ Vector3.new(0, 0, 0), Vector3.new(0, 2, 0) }, { Vector3.new(0, 0, 0), Vector3.new(1.5, 0, -0.5) },
	{ Vector3.new(60, 0, -45), Vector3.new(0, 0, 0) },
}
for i, t in ipairs(tests) do
	print("[vel] start", i, t[1], t[2])
	for _ = 1, 40 do
		root.CFrame = CFrame.new(10 * i, 30, 10)
		root.AssemblyLinearVelocity = t[1]
		root.AssemblyAngularVelocity = t[2]
		task.wait()
	end
end
print("[vel] done")
