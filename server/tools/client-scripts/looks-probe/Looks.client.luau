-- Test only (GOATED(ECH)'s beach looks): what the client has for custom
-- materials (MaterialService), a palm frond's SurfaceAppearance, a rock and
-- the sand.
task.wait(25)
local ms = game:GetService("MaterialService")
local variants = {}
for _, d in ipairs(ms:GetDescendants()) do if d:IsA("MaterialVariant") then table.insert(variants, d.Name .. "(" .. tostring(d.BaseMaterial) .. ")") end end
print("[looks] MaterialService variants:", #variants, table.concat(variants, ", "))
local function try(f) local ok, v = pcall(f) return ok and tostring(v) or ("error: " .. tostring(v)) end
print("[looks] overrides: Rock=", try(function() return ms:GetBaseMaterialOverride(Enum.Material.Rock) end), "Sand=", try(function() return ms:GetBaseMaterialOverride(Enum.Material.Sand) end), "Use2022Materials=", try(function() return ms.Use2022Materials end))
local function first(pred)
	for _, d in ipairs(workspace:GetDescendants()) do
		local ok, hit = pcall(pred, d)
		if ok and hit then return d end
	end
end
local function section(name, f) local ok, err = pcall(f) if not ok then print("[looks] " .. name .. " failed: " .. tostring(err)) end end
section("frond", function()
	local frond = first(function(d) return d:IsA("MeshPart") and string.find(d.Name, "Fronds") ~= nil end)
	if not frond then print("[looks] no frond in workspace") return end
	local sa = frond:FindFirstChildOfClass("SurfaceAppearance")
	print("[looks] frond", frond:GetFullName(), "Color", tostring(frond.Color), "TextureID", frond.TextureID, "SurfaceAppearance", sa and ("ColorMap=" .. tostring(sa.ColorMap)) or "none")
end)
section("rock", function()
	local rock = first(function(d) return d:IsA("MeshPart") and string.match(d.Name, "^Rock") ~= nil end)
	if not rock then print("[looks] no rock") return end
	print("[looks] rock", rock:GetFullName(), "Material", tostring(rock.Material), "Variant", rock.MaterialVariant, "Color", tostring(rock.Color))
end)
section("variant part", function()
	local sand = first(function(d) return d:IsA("BasePart") and d.MaterialVariant ~= "" end)
	print("[looks] variant part", sand and (sand:GetFullName() .. " " .. tostring(sand.Material) .. " " .. sand.MaterialVariant) or "none")
end)
section("count", function()
	local count = 0
	for _, d in ipairs(workspace:GetDescendants()) do if d:IsA("SurfaceAppearance") then count += 1 end end
	print("[looks] SurfaceAppearances in workspace:", count)
end)
