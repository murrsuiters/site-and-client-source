-- Test only (physics decoding): hold the character at known rotations.
local root = script.Parent:WaitForChild("HumanoidRootPart")
local hum = script.Parent:WaitForChild("Humanoid")
hum.AutoRotate = false
task.wait(3)
local rots = {
	CFrame.Angles(0, math.rad(90), 0), CFrame.Angles(0, math.rad(45), 0), CFrame.Angles(math.rad(30), 0, 0),
	CFrame.Angles(0, 0, math.rad(60)), CFrame.Angles(math.rad(20), math.rad(-70), math.rad(10)), CFrame.Angles(0, math.rad(180), 0), CFrame.Angles(0, math.rad(-90), 0),
}
for i, r in ipairs(rots) do
	local cf = CFrame.new(10 * i, 30, 10) * r
	print("[rot] start", i, table.concat({cf:GetComponents()}, ","))
	for _ = 1, 45 do
		root.CFrame = cf
		root.AssemblyLinearVelocity = Vector3.zero
		root.AssemblyAngularVelocity = Vector3.zero
		task.wait()
	end
end
print("[rot] done")
