-- Test only (physics rotation format): hold the character at rotations whose
-- largest quaternion component is each of x, y, z and w, with and without
-- the others zero; prints each one's quaternion (x, y, z, w) as it starts.
local root = script.Parent:WaitForChild("HumanoidRootPart")
local hum = script.Parent:WaitForChild("Humanoid")
hum.AutoRotate = false
task.wait(4)
local r = math.rad
local rots = {
	{"yaw 0", CFrame.Angles(0, 0, 0)},
	{"yaw 120", CFrame.Angles(0, r(120), 0)},
	{"yaw 180", CFrame.Angles(0, r(180), 0)},
	{"yaw -120", CFrame.Angles(0, r(-120), 0)},
	{"pitch 120", CFrame.Angles(r(120), 0, 0)},
	{"roll 120", CFrame.Angles(0, 0, r(120))},
	{"yaw 150 pitch 20", CFrame.Angles(0, r(150), 0) * CFrame.Angles(r(20), 0, 0)},
	{"pitch 150 yaw 30", CFrame.Angles(r(150), 0, 0) * CFrame.Angles(0, r(30), 0)},
	{"roll 150 yaw 30", CFrame.Angles(0, 0, r(150)) * CFrame.Angles(0, r(30), 0)},
	{"yaw 100 roll 15", CFrame.Angles(0, r(100), 0) * CFrame.Angles(0, 0, r(15))},
}
local function quat(cf)
	local _, _, _, r00, r01, r02, r10, r11, r12, r20, r21, r22 = cf:GetComponents()
	local tr = r00 + r11 + r22
	local x, y, z, w
	if tr > 0 then local s = math.sqrt(tr + 1) * 2; w = s / 4; x = (r21 - r12) / s; y = (r02 - r20) / s; z = (r10 - r01) / s
	elseif r00 > r11 and r00 > r22 then local s = math.sqrt(1 + r00 - r11 - r22) * 2; w = (r21 - r12) / s; x = s / 4; y = (r01 + r10) / s; z = (r02 + r20) / s
	elseif r11 > r22 then local s = math.sqrt(1 + r11 - r00 - r22) * 2; w = (r02 - r20) / s; x = (r01 + r10) / s; y = s / 4; z = (r12 + r21) / s
	else local s = math.sqrt(1 + r22 - r00 - r11) * 2; w = (r10 - r01) / s; x = (r02 + r20) / s; y = (r12 + r21) / s; z = s / 4 end
	return x, y, z, w
end
for i, entry in ipairs(rots) do
	local cf = CFrame.new(10 * i, 40, 10) * entry[2]
	print(string.format("[rot2] start %d %s q %.4f %.4f %.4f %.4f", i, entry[1], quat(cf)))
	for _ = 1, 60 do
		root.CFrame = cf
		root.AssemblyLinearVelocity = Vector3.zero
		root.AssemblyAngularVelocity = Vector3.zero
		task.wait()
	end
end
print("[rot2] done")
