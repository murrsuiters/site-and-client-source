-- Terrain probe: what the client's Terrain holds. Every 10 s
-- prints, for each region in the Terrain's attribute "TerrainProbe" (set by
-- a server script: "x0,y0,z0,x1,y1,z1;..." in cells), the count of solid
-- cells per material and a checksum of materials and occupancies, which the
-- server script prints for the same region to compare.
local T = workspace.Terrain
local function sample(x0, y0, z0, x1, y1, z1)
	local m, o = T:ReadVoxels(Region3.new(Vector3.new(x0, y0, z0) * 4, Vector3.new(x1 + 1, y1 + 1, z1 + 1) * 4), 4)
	local counts, sum, list = {}, 0, {}
	for x = 1, #m do for y = 1, #m[x] do for z = 1, #m[x][y] do
		local mat = m[x][y][z]
		if mat ~= Enum.Material.Air then
			counts[mat.Name] = (counts[mat.Name] or 0) + 1
			sum = (sum * 31 + mat.Value * 7 + math.floor(o[x][y][z] * 255 + 0.5) + x * 3 + y * 5 + z) % 1000000007
			if #list < 12 and o[x][y][z] < 1 then table.insert(list, (x - 1) .. "," .. (y - 1) .. "," .. (z - 1) .. "=" .. mat.Name .. "/" .. math.floor(o[x][y][z] * 255 + 0.5)) end
		end
	end end end
	local parts = {}
	for name, n in pairs(counts) do table.insert(parts, name .. ":" .. n) end
	table.sort(parts)
	return table.concat(parts, " ") .. " sum " .. sum .. " first " .. table.concat(list, " ")
end
print("[terrain-probe] started")
while true do
	task.wait(10)
	local spec = T:GetAttribute("TerrainProbe")
	print(string.format("[terrain-probe] water color %s wave size %g transparency %g reflectance %g speed %g grass %s",
		tostring(T.WaterColor), T.WaterWaveSize, T.WaterTransparency, T.WaterReflectance, T.WaterWaveSpeed, tostring(T:GetMaterialColor(Enum.Material.Grass))))
	local character = game:GetService("Players").LocalPlayer.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if humanoid and root then
		print("[terrain-probe] humanoid " .. humanoid:GetState().Name .. " floor " .. humanoid.FloorMaterial.Name .. " at " .. tostring(root.Position))
	end
	if spec then
		for box in string.gmatch(spec, "[^;]+") do
			local n = {}
			for v in string.gmatch(box, "-?%d+") do table.insert(n, tonumber(v)) end
			local ok, result = pcall(sample, table.unpack(n))
			print("[terrain-probe] " .. box .. " " .. (ok and result or ("error " .. tostring(result))))
		end
	end
end
