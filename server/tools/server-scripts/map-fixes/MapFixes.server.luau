-- GOATED(ECH): fixes to the game's maps.
--
-- Sauna: the black, almost see-through (95 %) wall behind the spawn (Interior's MeshPart, 18 x 6 x 10 studs) lagged the game badly with
-- the camera inside it: a see-through mesh that fills the screen is drawn over everything behind it. It is made fully invisible (not
-- drawn at all); it stays solid, as it was. Fixed on the map templates (ServerStorage.Maps / ReplicatedStorage.Maps: the rooms' copies
-- are made from them) and on a Sauna loaded into Workspace.ServerMaps.
local ServerStorage = game:GetService("ServerStorage")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local fixed = 0

local function fixSauna(map: Instance)
	local interior = map:FindFirstChild("Interior")
	if not interior then return end
	for _, part in ipairs(interior:GetChildren()) do
		if part:IsA("BasePart") and part.Transparency >= 0.9 and part.Transparency < 1 and part.Size.X > 15 and part.Size.Y > 5 then
			part.Transparency = 1
			part.CastShadow = false
			fixed += 1
		end
	end
end

-- Bar (Club): the four strip lights under the main room's ceiling gave no light: three dark grey neon tubes each, just inside the black
-- casing. The tubes are warm white and a little lower, so they show, and the middle one of each three has a light (without shadows).
local TUBE = Vector3.new(7.2, 0.43, 0.26)
local TUBE_COLOR, LIGHT_COLOR = Color3.fromRGB(255, 214, 160), Color3.new(1, 0.8, 0.58)
local lit = 0
local function fixBar(map: Instance)
	local tubes: { Part } = {}
	local top = -math.huge
	for _, part in ipairs(map:GetDescendants()) do
		if part:IsA("Part") and part.Material == Enum.Material.Neon and (part.Size - TUBE).Magnitude < 0.05 then
			table.insert(tubes, part)
			top = math.max(top, part.Position.Y)
		end
	end
	for _, tube in ipairs(tubes) do
		-- (not the one in the cellar, which has its light; a copy of a map that is done already is left as it is)
		if top - tube.Position.Y < 5 and not tube:GetAttribute("ReggieRoofLight") then
			local beside = 0
			for _, other in ipairs(tubes) do
				if other ~= tube and (other.Position - tube.Position).Magnitude < 0.5 then beside += 1 end
			end
			if beside == 2 then
				local light = Instance.new("PointLight")
				light.Name = "ReggieRoofLight"
				light.Brightness = 1
				light.Range = 24
				light.Color = LIGHT_COLOR
				light.Shadows = false
				light.Parent = tube
				lit += 1
			end
		end
	end
	for _, tube in ipairs(tubes) do
		if top - tube.Position.Y < 5 and not tube:GetAttribute("ReggieRoofLight") then
			tube:SetAttribute("ReggieRoofLight", true)
			tube.Color = TUBE_COLOR
			tube.CFrame += Vector3.new(0, -0.12, 0)
		end
	end
end

local function fixMap(map: Instance)
	if string.sub(map.Name, 1, 3) == "Bar" then fixBar(map) end
	if map.Name == "Sauna" or string.find(map.Name, "Sauna", 1, true) then fixSauna(map) end
end

local function watch(folder: Instance?)
	if not folder then return end
	for _, map in ipairs(folder:GetChildren()) do fixMap(map) end
	folder.ChildAdded:Connect(function(map)
		task.wait() -- (its contents arrive with it)
		fixMap(map)
	end)
end

-- Morphs: SlimeCock's own script (Morph_Script: script.Parent.Orbs.color5.Transparency = 0.2 every 0.5 s) looked for the balls in
-- the morph's folder, but the morph handler moves them onto the character, so it errored as soon as anyone put the morph on and the
-- balls never went see-through. The script goes; the part says how see-through it should be (attribute ReggieTransparency), and
-- tools/server-scripts/morph-collision keeps it so on the character (the morph handler sets every part to 0 when it puts a morph on).
local morphs = ServerStorage:FindFirstChild("Morphs")
for _, category in ipairs(morphs and morphs:GetChildren() or {}) do
	local slime = category:FindFirstChild("SlimeCock")
	if slime then
		local script = slime:FindFirstChild("Morph_Script")
		if script then script:Destroy() end
		local orbs = slime:FindFirstChild("Orbs")
		local part = orbs and orbs:FindFirstChild("color5")
		if part and part:IsA("BasePart") then part:SetAttribute("ReggieTransparency", 0.2) end
	end
end

watch(ServerStorage:FindFirstChild("Maps"))
watch(ReplicatedStorage:FindFirstChild("Maps"))
watch(workspace:FindFirstChild("ServerMaps") or workspace:WaitForChild("ServerMaps", 30))
watch(workspace:FindFirstChild("RoomMaps") or workspace:WaitForChild("RoomMaps", 30))
print("[map-fixes] Sauna's see-through wall made invisible (" .. fixed .. " so far)")
print("[map-fixes] the bar's roof lights: " .. lit .. " lit so far")
