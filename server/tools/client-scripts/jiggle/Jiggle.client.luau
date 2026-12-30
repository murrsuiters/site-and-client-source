-- Jiggle (every game; JIGGLE_REWRITE=0 turns it off): the jiggle physics of morphs tagged "SmartBone" (GOATED's phys balls,
-- butts, chests, bellies), in place of SmartBone itself. (2026-12-20; SmartBone's own motion since 2026-12-22)
--
-- SmartBone gives every jiggly part its own Actor and script, and wrote every bone each time, so the engine skinned the whole mesh
-- again every frame. Six jiggle morphs took a 150 fps client down to 35. Here the bones move by the same sums as SmartBone 0.1.2
-- (points that hang from each other, pulled back to where they rest; the names below are its names), so it looks the same, but:
--   - one loop does every jiggly part, and a jiggle at rest is skipped until its part moves;
--   - a bone is only written when it moved visibly, so a jiggle at rest, or carried along by its part, costs no skinning;
--   - this player's own morphs update every frame; others less often the farther away they are (rates and ranges from
--     tools/client-scripts/jiggle-budget's level, the Player attribute ReggieJiggle), not at all behind the camera or out of
--     range, and at most MAX_WRITES bone writes a frame go to them (the farthest wait their turn);
--   - bones move with Bone.Transform. Bone.CFrame, where a bone rests, is never touched (SmartBone writes over it).
-- The place's SmartBone runtime (ReplicatedFirst.SmartBoneRuntime, tools/places/goatedech-jiggle-rewrite.json) waits for the
-- Player attribute ReggieJiggleRewrite this script sets and only starts SmartBone without it.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local me = Players.LocalPlayer
-- Places start SmartBone from more than one script (GOATED: SmartBoneRuntime, which waits for this one, and
-- StarterPlayerScripts.ClientLoader, which doesn't), before or after this script. Its module is one table for all of them:
-- starting it does nothing from here on, and one that has started finds no bones in what comes later. What it already
-- moves is taken over (below).
local function takeOver(): boolean
	local module = game:GetService("ReplicatedStorage"):FindFirstChild("SmartBone")
	local parts = module and module:FindFirstChild("Dependencies")
	local tools = parts and parts:FindFirstChild("Utilities")
	if not (module and module:IsA("ModuleScript") and tools and tools:IsA("ModuleScript")) then return false end
	return (pcall(function()
		local smartBone, utilities = (require :: any)(module), (require :: any)(tools)
		assert(type(smartBone.Start) == "function" and type(utilities.WaitForChildOfClass) == "function")
		smartBone.Start = function() end
		utilities.WaitForChildOfClass = function() return nil end -- (registerSmartBoneObject's first question)
	end))
end
local taken = takeOver()
local scripts = me:FindFirstChildOfClass("PlayerScripts")
local actors: { Instance } = {} -- (SmartBone.Start makes such a folder first thing; started twice, there are two)
for _, folder in ipairs(if scripts then scripts:GetChildren() else {}) do
	if folder.Name == "Actors" and folder:IsA("Folder") then table.insert(actors, folder) end
end
if #actors > 0 and not taken then
	print("[jiggle] SmartBone is already running here: not used")
	return
end
me:SetAttribute("ReggieJiggleRewrite", true)
local function moving(): { Instance }
	local list = {}
	for _, folder in ipairs(actors) do for _, actor in ipairs(folder:GetChildren()) do table.insert(list, actor) end end
	return list
end
if #moving() > 0 then
	-- SmartBone has bent bones already, by writing over where they rest. It puts them back when a part goes out of its range: so
	-- every part goes out of range for a moment, and then its Actors go.
	local ranges = {}
	for _, part in ipairs(CollectionService:GetTagged("SmartBone")) do
		ranges[part] = part:GetAttribute("ActivationDistance") or 45 -- (SmartBone's own)
		part:SetAttribute("ActivationDistance", 0.001)
	end
	task.wait(1.2)
	for _, actor in ipairs(moving()) do actor:Destroy() end
	for part, range in pairs(ranges) do
		-- (unless jiggle-budget has set it meanwhile)
		if part:GetAttribute("ActivationDistance") == 0.001 then part:SetAttribute("ActivationDistance", range) end
	end
end
for _, folder in ipairs(actors) do
	-- (parts it was still waiting for bones of get their Actor yet: gone before it moves anything)
	folder.ChildAdded:Connect(function(actor) task.defer(function() actor:Destroy() end) end)
end

local STEP = 1 / 60 -- seconds: the points move in steps of this
local MAX_STEPS = 6
local WRITE_MOVE, WRITE_DOT = 0.002, 0.99998 -- a bone that moved (studs) and turned (0.4 degrees) less than this is not written again
local QUIET = 3e-4 -- studs a step: slower than this everywhere, and the tree rests until its part moves
local JUMP = 12 -- studs in one update: a teleport or a respawn, so start again from rest
local MAX_WRITES = 160 -- bone writes a frame for other players' jiggles
-- jiggle-budget's levels (0 best .. 3 cheapest): others' update rate and range, and this player's own rate
local LEVELS = {
	[0] = { rate = 60, near = 15, range = 45, own = 60 },
	[1] = { rate = 30, near = 12, range = 40, own = 60 },
	[2] = { rate = 20, near = 10, range = 32, own = 40 },
	[3] = { rate = 12, near = 6, range = 24, own = 30 },
}

type Settings = {
	damping: number, stiffness: number, inertia: number, elasticity: number, anchorDepth: number, anchorsRotate: boolean,
	force: Vector3, gravity: Vector3, windDirection: Vector3, windSpeed: number, windStrength: number, windInfluence: number,
}
-- A bone, or the end of the last one (SmartBone's "_Tail" bones; no bone is made for it here).
type Point = {
	bone: Bone?, parent: number, depth: number, anchored: boolean,
	rest: CFrame, -- against the bone above
	rel: CFrame, -- against the root, at rest
	len: number, -- to the bone above
	follow: number, -- the point this bone turns towards (0: none, it isn't moved)
	pos: Vector3, last: Vector3, -- in the world
	pose: CFrame, wrote: CFrame, -- against the root: now, and as last written
	fresh: boolean, -- written this time
}
type Tree = {
	part: BasePart, root: CFrame, points: { Point }, settings: Settings, force: Vector3, wind: number,
	frame: CFrame?, quiet: boolean, active: boolean, own: boolean, due: number,
}

local trees: { Tree } = {}
local byPart: { [BasePart]: { Tree } } = {}
local links: { [BasePart]: { RBXScriptConnection } } = {}

-- ---- reading a jiggly part ----------------------------------------------------------------------------------

local function settingsOf(part: BasePart): Settings
	local function number(name: string, default: number, low: number, high: number): number
		local v = tonumber(part:GetAttribute(name)) -- (some are written as text)
		return if v and v == v then math.clamp(v, low, high) else default
	end
	local function vector(name: string, default: Vector3): Vector3
		local v = part:GetAttribute(name)
		return if typeof(v) == "Vector3" and v == v then v else default
	end
	return {
		damping = number("Damping", 0.1, 0, 1), stiffness = number("Stiffness", 0.2, 0, 1), inertia = number("Inertia", 0, 0, 1),
		elasticity = number("Elasticity", 0.5, 0, 6), anchorDepth = number("AnchorDepth", 0, 0, 100),
		anchorsRotate = part:GetAttribute("AnchorsRotate") == true,
		force = vector("Force", Vector3.yAxis * 0.2), gravity = vector("Gravity", -Vector3.yAxis),
		windDirection = vector("WindDirection", -Vector3.xAxis), windSpeed = number("WindSpeed", 8, 0, 100),
		windStrength = number("WindStrength", 1, 0, 1000), windInfluence = number("WindInfluence", 1, 0, 100),
	}
end

local function isBone(i: Instance): boolean return i:IsA("Bone") and not i.Name:match("_Tail$") end

local function treeFor(part: BasePart, root: Bone): Tree?
	local settings = settingsOf(part)
	-- where the root rests against its part
	local above = root.CFrame
	local up = root.Parent
	while up and up ~= part do
		if up:IsA("Bone") then above = up.CFrame * above end
		up = up.Parent
	end
	local points: { Point } = {}
	local function add(bone: Bone?, parent: number, rest: CFrame): number
		local from = points[parent]
		local depth = if from then from.depth + 1 else 0
		local rel = if from then from.rel * rest else CFrame.identity
		table.insert(points, {
			bone = bone, parent = parent, depth = depth, anchored = depth <= settings.anchorDepth, rest = rest, rel = rel,
			len = if from then rest.Position.Magnitude else 0, follow = 0,
			pos = Vector3.zero, last = Vector3.zero, pose = rel, wrote = rel, fresh = false,
		})
		-- (as in SmartBone, a bone with more than one below it turns towards the last; the root itself never turns)
		if from and parent > 1 then from.follow = #points end
		return #points
	end
	local function walk(bone: Bone, index: number)
		local any = false
		for _, child in ipairs(bone:GetChildren()) do
			if isBone(child) then
				any = true
				walk(child :: Bone, add(child :: Bone, index, (child :: Bone).CFrame))
			end
		end
		if not any and index > 1 then add(nil, index, CFrame.new(0, points[index].len, 0)) end -- the tail: as far again, along its up
	end
	walk(root, add(root, 0, CFrame.identity))
	if #points < 2 then return nil end
	-- SmartBone's UpdateParticles: what is left of gravity after the way it rests, and Force (both tiny: "ObjectScale" is in millimetres)
	local force = settings.force
	if settings.gravity.Magnitude > 1e-6 then
		local way = settings.gravity.Unit
		local here = root.CFrame:PointToWorldSpace(settings.gravity)
		local mine = if here.Magnitude > 1e-6 then here.Unit * settings.gravity.Magnitude else Vector3.zero
		force += settings.gravity - way * math.max(root.CFrame:PointToWorldSpace(mine):Dot(way), 0)
	end
	return {
		part = part, root = above, points = points, settings = settings, force = force * (math.abs(part.Size.X) * 0.00028 * STEP * 10),
		wind = math.random() * 1000, frame = nil, quiet = false, active = false, own = false, due = 0,
	}
end

local function rest(tree: Tree)
	for _, p in ipairs(tree.points) do
		if p.wrote ~= p.rel then
			p.wrote = p.rel
			if p.bone then p.bone.Transform = CFrame.identity end
		end
		p.pose = p.rel
	end
	tree.frame, tree.quiet, tree.active = nil, false, false
end

local function drop(part: BasePart)
	local list = byPart[part]
	if not list then return end
	byPart[part] = nil
	for _, tree in ipairs(list) do
		pcall(rest, tree)
		local i = table.find(trees, tree)
		if i then table.remove(trees, i) end
	end
end

local function unregister(part: Instance)
	drop(part :: BasePart)
	for _, link in ipairs(links[part :: BasePart] or {}) do link:Disconnect() end
	links[part :: BasePart] = nil
end

local function read(part: BasePart, roots: { Bone })
	drop(part)
	local made = {}
	for _, root in ipairs(roots) do
		-- ("Roots" often names every bone: the ones that hang from another root are in its tree)
		local inside = false
		for _, other in ipairs(roots) do inside = inside or root:IsDescendantOf(other) end
		if not inside then
			local ok, tree = pcall(treeFor, part, root)
			if ok and tree then
				table.insert(made, tree)
				table.insert(trees, tree)
			end
		end
	end
	if #made > 0 then byPart[part] = made end
end

local function rootsOf(part: BasePart): { Bone }
	local roots = {}
	local list = part:GetAttribute("Roots")
	if type(list) == "string" then
		for _, name in ipairs(string.split(list, ",")) do
			local bone = part:FindFirstChild(name, true)
			if bone and isBone(bone) and not table.find(roots, bone) then table.insert(roots, bone) end
		end
	end
	return roots
end

local function register(part: Instance)
	if not part:IsA("BasePart") or links[part] then return end
	local mine = {}
	links[part] = mine
	task.spawn(function()
		-- (the bones can arrive a moment after the part, and not all at once)
		local count = -1
		for _ = 1, 40 do
			if links[part] ~= mine then return end
			if not part:IsDescendantOf(workspace) then break end
			local n = #part:GetDescendants()
			if n == count and #rootsOf(part) > 0 then break end
			count = n
			task.wait(0.25)
		end
		if links[part] ~= mine then return end
		local roots = rootsOf(part)
		if #roots == 0 or not part:IsDescendantOf(workspace) then
			links[part] = nil
			return
		end
		read(part, roots)
		-- a resized morph's bones rest elsewhere, and its settings can change
		local due = false
		local function again()
			if due then return end
			due = true
			task.delay(0.2, function()
				due = false
				if links[part] == mine then read(part, rootsOf(part)) end
			end)
		end
		table.insert(mine, part:GetPropertyChangedSignal("Size"):Connect(again))
		table.insert(mine, part.AttributeChanged:Connect(function(name)
			-- (jiggle-budget's own three, which are for SmartBone)
			if name ~= "UpdateRate" and name ~= "ThrottleDistance" and name ~= "ActivationDistance" then again() end
		end))
	end)
end

for _, part in ipairs(CollectionService:GetTagged("SmartBone")) do register(part) end
CollectionService:GetInstanceAddedSignal("SmartBone"):Connect(register)
CollectionService:GetInstanceRemovedSignal("SmartBone"):Connect(unregister)

-- ---- the motion ------------------------------------------------------------------------------------------------

-- One step of SmartBone's UpdateParticles and CorrectParticles; returns the fastest point's speed (studs a step).
local function step(tree: Tree, root: CFrame, moved: Vector3, clock: number): number
	local s, points = tree.settings, tree.points
	local keep, pull = 1 - s.damping, math.min(s.elasticity * STEP * 10, 1)
	local push = moved * s.inertia
	-- (SmartBone's own setting, 1 and 1, sways every bone by a hundredth of a stud for ever: not seen, and it would keep the mesh busy)
	local windy = s.windInfluence * s.windStrength > 1
	local fastest = 0
	for _, p in ipairs(points) do
		if p.anchored then
			p.pos = (root * p.rel).Position
			p.last = p.pos
		else
			local velocity = p.pos - p.last
			local add = tree.force + push
			if windy then
				local t = tree.wind + clock - p.depth / 5 + p.rel.Position.Magnitude / 5 * s.windInfluence
				local wave, d = math.sin(t * s.windSpeed), s.windDirection
				add += Vector3.new(d.X + d.X * wave, d.Y + 0.05 * wave, d.Z + d.X * wave)
					* (0.7 * s.windInfluence * s.windStrength / 100 * math.min(p.depth, 10) / 10)
			end
			p.last = p.pos + push
			p.pos += velocity * keep + add
		end
	end
	for _, p in ipairs(points) do
		if not p.anchored then
			local above = points[p.parent]
			local want = above.pos + (root * above.rel):VectorToWorldSpace(p.rest.Position)
			p.pos += (want - p.pos) * pull
			if s.stiffness > 0 then
				local away = want - p.pos
				local length, most = away.Magnitude, p.len * (1 - s.stiffness) * 2
				if length > most then p.pos += away * ((length - most) / length) end
			end
			-- as far from the bone above as it always is
			local out = p.pos - above.pos
			if out.Magnitude > 1e-6 then p.pos = above.pos + out.Unit * p.len end
			fastest = math.max(fastest, (p.pos - p.last).Magnitude)
		end
	end
	return fastest
end

local function start(tree: Tree, root: CFrame)
	for _, p in ipairs(tree.points) do
		p.pos = (root * p.rel).Position
		p.last = p.pos
	end
	tree.frame, tree.quiet = root, false
end

-- SmartBone's CalculateTransforms and TransformBones: where each bone goes; returns how many were written.
local function bend(tree: Tree, root: CFrame, dt: number): number
	local points, written = tree.points, 0
	local alpha = 1 - 0.00001 ^ dt
	local back = root:Inverse()
	local still = true
	for _, p in ipairs(points) do
		p.fresh = false
		if p.follow > 0 then
			local target = p.rel
			if not p.anchored or tree.settings.anchorsRotate then
				local up = p.rel.UpVector
				local to = back:VectorToWorldSpace(points[p.follow].pos - p.pos)
				local across = up:Cross(to)
				local turn = CFrame.identity
				-- (SmartBone doesn't make "to" one stud long first, so short bones turn less than all the way)
				if across.Magnitude > 1e-6 then turn = CFrame.fromAxisAngle(across.Unit, 2 * math.atan2(across.Magnitude, 1 + up:Dot(to))) end
				target = CFrame.new(back * p.pos) * turn * p.rel.Rotation
			end
			local pose = p.pose:Lerp(target, alpha)
			if (pose.Position - target.Position).Magnitude > 0.001 or pose.UpVector:Dot(target.UpVector) < 0.99999 then still = false end
			p.pose = pose
			local was = p.wrote
			-- (a bone below one that was written goes along with it, so it is written too)
			local above = points[p.parent]
			if (pose.Position - was.Position).Magnitude > WRITE_MOVE or pose.UpVector:Dot(was.UpVector) < WRITE_DOT
				or pose.RightVector:Dot(was.RightVector) < WRITE_DOT or above.fresh then
				p.wrote, p.fresh = pose, true
				if p.bone then p.bone.Transform = p.rest:Inverse() * (above.wrote:Inverse() * pose) end
				written += 1
			end
		end
	end
	tree.active = true
	if not still then tree.quiet = false end
	return written
end

local function update(tree: Tree, dt: number, clock: number): number
	local root = tree.part.CFrame * tree.root
	local from = tree.frame
	if not from or (root.Position - from.Position).Magnitude > JUMP then
		start(tree, root)
		return bend(tree, root, dt)
	end
	local moved = root.Position - from.Position
	if tree.quiet and moved.Magnitude < 1e-4 and root.UpVector:Dot(from.UpVector) > 0.999999 and root.LookVector:Dot(from.LookVector) > 0.999999 then return 0 end
	local steps = math.clamp(math.round(dt / STEP), 1, MAX_STEPS)
	local fastest = 0
	for i = 1, steps do
		fastest = math.max(fastest, step(tree, if i == steps then root else from:Lerp(root, i / steps), moved / steps, clock - (steps - i) * STEP))
	end
	tree.frame = root
	tree.quiet = fastest < QUIET
	return bend(tree, root, dt)
end

-- ---- every frame -------------------------------------------------------------------------------------------------

local turn = 0 -- (which far tree goes first when the writes run out: each gets its turn)
RunService.Heartbeat:Connect(function(dt)
	local camera = workspace.CurrentCamera
	if not camera or #trees == 0 then return end
	local camCF = camera.CFrame
	local eye, look = camCF.Position, camCF.LookVector
	local level = LEVELS[me:GetAttribute("ReggieJiggle") or 1] or LEVELS[1]
	local character = me.Character
	local clock = os.clock()
	local writes = 0
	local n = #trees
	turn = turn % n + 1
	for k = 0, n - 1 do
		local tree = trees[(turn + k - 1) % n + 1]
		local part = tree.part
		local ok, err = pcall(function()
			if not part.Parent then return end
			tree.own = character ~= nil and part:IsDescendantOf(character)
			local toPart = part.Position - eye
			local distance = toPart.Magnitude
			local rate
			if tree.own then
				rate = level.own
			elseif distance > level.range or (distance > 8 and toPart:Dot(look) < 0) then
				rate = 0 -- out of range, or behind the camera
			elseif distance <= level.near then
				rate = level.rate
			else
				rate = math.max(4, level.rate * (1 - (distance - level.near) / (level.range - level.near)))
			end
			if rate == 0 then
				if tree.active then rest(tree) end
				return
			end
			tree.due += dt
			if tree.due < 1 / rate - 1e-3 then return end
			if not tree.own and writes >= MAX_WRITES then return end -- (its turn comes on a later frame)
			local since = math.min(tree.due, 0.1)
			tree.due = 0
			local w = update(tree, since, clock)
			if not tree.own then writes += w end
		end)
		if not ok then
			warn("[jiggle]", part:GetFullName(), err)
			unregister(part)
			return -- (the list changed)
		end
	end
end)

print("[jiggle] one loop for every jiggly part (SmartBone not used)")
