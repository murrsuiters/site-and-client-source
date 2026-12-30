-- GOATED(ECH): a tip for every rod that has none.
--
-- The game's cum (CumUI Vignette), the Arousal Meter and the Precum switch (tools/client-scripts/cum-physics) all start at the rod's
-- Particle1 part: its top face, pointing along its up direction. 69 rods in ServerStorage.Morphs have no Particle1 (all the Knots, the
-- Conks, the Horses, Dens, Shiwanos ...), so nothing came out of them. Each of those morphs gets an invisible Particle1 here, at the very
-- end of the rod, before anyone puts it on: the morph handler welds every part of the Rod model to its Middle, so it moves with the rod.
--
-- Where the end is: a Knot's own EndPart (it already sits at the end of the shaft, pointing out). Otherwise, of the rod's visible parts,
-- the end of a part's longest side that sticks out farthest in front of Middle (where the rod joins the body), pointing away from that
-- part's centre.

local ServerStorage = game:GetService("ServerStorage")

local morphs = ServerStorage:WaitForChild("Morphs", 60)
if not morphs then return end

local HELPERS = { Middle = true, EndPart = true, SecondaryEndPart = true, cust = true, sound = true, Particle2 = true, Particle3 = true }

-- (a part's size as drawn: a Part with a Block / Sphere / Cylinder SpecialMesh is its Size times the mesh's Scale)
local function drawnSize(part: BasePart): Vector3
	local mesh = part:FindFirstChildOfClass("SpecialMesh")
	if mesh and mesh.MeshType ~= Enum.MeshType.FileMesh then
		return part.Size * mesh.Scale
	end
	return part.Size
end

local function visible(part: BasePart): boolean
	if HELPERS[part.Name] or part.Transparency >= 0.95 then return false end
	local size = drawnSize(part)
	return math.max(size.X, size.Y, size.Z) >= 0.2
end

-- the end of the rod: (position, outward direction)
local function endOf(rod: Model, middle: BasePart): (Vector3?, Vector3?)
	local best, bestDir, bestDistance = nil, nil, -math.huge
	local forward = middle.CFrame.LookVector
	for _, part in ipairs(rod:GetDescendants()) do
		if part:IsA("BasePart") and visible(part) then
			local size = drawnSize(part)
			local cf = part.CFrame
			local axis, half = cf.RightVector, size.X / 2
			if size.Y > size.X and size.Y >= size.Z then
				axis, half = cf.UpVector, size.Y / 2
			elseif size.Z > size.X and size.Z > size.Y then
				axis, half = cf.LookVector, size.Z / 2
			end
			for _, sign in ipairs({ 1, -1 }) do
				local point = cf.Position + axis * half * sign
				-- (how far it sticks out in front: Middle faces the way the character does; checked against the 114 rods that have a Particle1)
				local distance = (point - middle.Position):Dot(forward) + 0.3 * (point - middle.Position).Magnitude
				if distance > bestDistance then
					best, bestDir, bestDistance = point, axis * sign, distance
				end
			end
		end
	end
	local endPart = rod:FindFirstChild("EndPart")
	if endPart and endPart:IsA("BasePart") then
		local out = endPart.Position - middle.Position
		local dir = endPart.CFrame.UpVector
		if out.Magnitude > 0.05 and dir:Dot(out) <= 0 then dir = out.Unit end
		return endPart.Position, dir
	end
	return best, bestDir
end

local added, skipped = 0, 0
local function giveTip(rod: Model)
	if rod:FindFirstChild("Particle1") then return end
	local middle = rod:FindFirstChild("Middle")
	if not (middle and middle:IsA("BasePart")) then skipped += 1 return end
	local at, dir = endOf(rod, middle)
	if not at or not dir or dir.Magnitude < 0.5 then skipped += 1 return end
	dir = dir.Unit
	local other = math.abs(dir.Y) < 0.9 and Vector3.yAxis or Vector3.xAxis
	local right = other:Cross(dir).Unit
	local tip = Instance.new("Part")
	tip.Name = "Particle1"
	tip.Size = Vector3.new(0.1, 0.1, 0.1)
	-- (its top face, where the drops start, at the end of the rod)
	tip.CFrame = CFrame.fromMatrix(at - dir * 0.05, right, dir)
	tip.Transparency = 1
	tip.CanCollide = false
	tip.CanQuery = false
	tip.CanTouch = false
	tip.Massless = true
	tip.Anchored = middle.Anchored
	tip:SetAttribute("ReggieAddedTip", true)
	tip.Parent = rod
	added += 1
end

local function sweep(parent: Instance)
	for _, child in ipairs(parent:GetChildren()) do
		if child.Name == "Rod" and child:IsA("Model") then
			giveTip(child)
		elseif child:IsA("Folder") or child:IsA("Model") then
			sweep(child)
		end
	end
end
sweep(morphs)
print("[rod-tip] " .. added .. " rods given a tip" .. (skipped > 0 and (", " .. skipped .. " without a shape to find it on") or ""))
