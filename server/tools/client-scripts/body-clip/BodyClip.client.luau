-- Body clip (GOATED(ECH) and any game with the same rigs: R6 characters whose morph "Rod" model is
-- welded to the torso). Runs on every client and only changes how things LOOK here; nothing is
-- sent to the server.
--
--   * Crop: a rod that goes into someone's head (a sucking animation) or body and would come out
--     the far side (the back of the head or the back) is cut so it ends at that
--     surface. Reggie's own client cuts the meshes themselves; Roblox's shows pre-cut pieces.
--   * A rod that would come out of the stomach is cropped the same way. (Stretch, off unless
--     ReplicatedStorage's BodyClipBulge is true: where the tip reaches the stomach, the stomach bulges,
--     a skin coloured dome on the front of the torso that grows as the tip comes closer.)
--
-- On for everyone, always (2026-12-13: no Settings switch; 2026-12-19: the BodyClipCrop and BodyClip test hooks are gone too).
-- BodyClipDebug (ReplicatedStorage attribute): prints what it does ("[bodyclip] ...").
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local MIN_ROD = 0.6 -- studs: shorter rods are left alone
local MIN_KEEP = 0.12 -- never cut below this share of the rod
local HOLD = 0.04 -- seconds a new cut or bulge has to hold before it shows (0.5 until 2026-12-09: the cut came 3 s late)
local JUMP = 0.5 -- studs the two may change their distance in one frame before it counts as a pose reset
local JUMP_SPEED = 10 -- studs a second the two may move apart or together as part of an animation (a fast thrust at 20-30 fps
-- moved more than JUMP in a frame, counted as a pose reset and put the rod back whole for JUMP_SETTLE: the rod flickered; 2026-12-19)
local JUMP_SETTLE = 0.15 -- seconds nothing is cut after such a jump (1.2 until 2026-12-09)
local SETTLE = 0.25 -- (2 until 2026-12-09) seconds nothing is cut or bulged after either character's seat changes (the game unseats and re-seats both players when an animation starts or switches, and for a moment they overlap)
local INSIDE = 0.05 -- studs the cropped tip stays inside the surface
local MIN_CHORD = 0.35 -- studs the line must run inside a body to count (a graze doesn't)
local TORSO_MIN_CHORD = 0.7 -- the same for a torso: a rod that only goes in a little at its edge (the end of the torso) isn't in it
local MAX_BULGE = 0.38 -- studs the stomach pushes out
local MAX_INSET = 0 -- studs: (the thickness of the rod is tested on its real shape now, see `pokes`)
local DEEP = 0.1 -- studs the middle of the rod has to be inside a body to count as in it (a rod lying on a back isn't)
local POKE = 0.25 -- studs a rod part may stick out of a body it went into before the rod is cut (0.04 until 2026-12-10: parts are measured by their boxes' corners, which stick out of a round rod, so a rod ending near the back of the torso was cut to almost nothing)
local CUT_INSIDE = 0.15 -- studs of the rod that stay inside a body it is cut in
local DISTANCE = 14 -- studs: only characters this close to the rod are looked at
local NEAR = 0.7 -- studs: a rod whose tip is this close to a torso (outside it) and points at it dives into it (the bend), as if it went in
local STOMACH_TOP = 0.2 -- the stomach is the part of the torso below this share of its half height (the chest is above)

-- Debug output, also for one player: typing /clipdebug in the chat switches it on and off on this client only (the lines go to
-- the client's log: player.log in the Windows app, the browser's console otherwise).
local localDebug = false
local function debugOn() return localDebug or ReplicatedStorage:GetAttribute("BodyClipDebug") == true end
local function onChat(text)
	if typeof(text) == "string" and text:lower():match("^%s*/clipdebug%s*$") then
		localDebug = not localDebug
		print("[bodyclip] debug " .. (localDebug and "on" or "off") .. " (/clipdebug)")
	end
end
pcall(function() Players.LocalPlayer.Chatted:Connect(onChat) end)
pcall(function()
	game:GetService("TextChatService").SendingMessage:Connect(function(message) onChat(message.Text) end)
end)
-- The new chat answers "Invalid command" to an unknown /word and never sends it, so /clipdebug is a chat command of its own.
pcall(function()
	local tcs = game:GetService("TextChatService")
	local commands = tcs:FindFirstChild("TextChatCommands")
	if not commands then
		commands = Instance.new("Folder")
		commands.Name = "TextChatCommands"
		commands.Parent = tcs
	end
	local command = Instance.new("TextChatCommand")
	command.Name = "ReggieClipDebug"
	command.PrimaryAlias = "/clipdebug"
	command.Triggered:Connect(function() onChat("/clipdebug") end)
	command.Parent = commands
end)
local debug = function(...) if debugOn() then print("[bodyclip]", ...) end end
local noted = {}
-- A debug line that is only printed when it changes (the rod is looked at every frame).
local function note(key, text)
	if debugOn() and noted[key] ~= text then noted[key] = text print("[bodyclip]", text) end
end

local function isCharacter(model)
	return model:IsA("Model") and model:FindFirstChildOfClass("Humanoid") ~= nil and model:FindFirstChild("Torso") ~= nil and model:FindFirstChild("Head") ~= nil
end

-- ---- reading a rod -----------------------------------------------------------------------

local function visible(part)
	return part.Transparency < 0.99 and not part.Name:find("^Particle") and part:FindFirstChild("Hidden") == nil
end

-- Reggie's own client can cut a mesh with a plane while it draws it (client/experimental/src/cut.js): exact, on any mesh, texture or union, with nothing to
-- make beforehand. Then no part is hidden or swapped for a pre-cut piece. (Roblox's client doesn't have it: pieces as before.)
local meshCut = workspace:GetAttribute("ReggieMeshCut") == true

-- The rod of a character: its parts, the joints that hold them to the rod's middle, and its axis.
-- Returns a table, false when this rod can't be changed safely, or nil when it isn't ready yet.
local function readRod(char)
	local model = char:FindFirstChild("Rod")
	local torso = char:FindFirstChild("Torso")
	if not model or not model:IsA("Model") or not torso then return false end
	local mid = model:FindFirstChild("M6DRod")
	if not mid or not mid:IsA("BasePart") then return nil end
	local parts, anyVisible = {}, false
	local far, farLength = Vector3.new(0, 0, -1), 0
	local strings = {} -- ropes and springs that hang from the rod (its own parts are welded): the ones past a cut are hidden
	for _, d in ipairs(model:GetDescendants()) do
		if (d:IsA("RopeConstraint") or d:IsA("SpringConstraint")) and d.Visible then table.insert(strings, { string = d }) end
		if d:IsA("BasePart") and d ~= mid then
			local weld
			for _, w in ipairs(mid:GetChildren()) do
				if w:IsA("Weld") and w.Part1 == d and w.Part0 == mid then weld = w break end
			end
			if not weld then
				if visible(d) then return nil end -- its joint hasn't arrived yet
			else
				local rel = weld.C0 * weld.C1:Inverse()
				local mesh = d:FindFirstChildOfClass("SpecialMesh")
				table.insert(parts, { part = d, weld = weld, c0 = weld.C0, base0 = weld.C0, rel = rel, size = d.Size, mesh = mesh, meshScale = mesh and mesh.Scale, meshOffset = mesh and mesh.Offset, visible = visible(d), transparency = d.Transparency, hidden = false, sized = 1 })
				if visible(d) then
					anyVisible = true
					local h = d.Size / 2
					for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
						local corner = rel:PointToWorldSpace(Vector3.new(h.X * sx, h.Y * sy, h.Z * sz))
						if corner.Magnitude > farLength then far, farLength = corner, corner.Magnitude end
					end end end
				end
			end
		end
	end
	if not anyVisible then return false end
	-- The rod's axis: the long side of its biggest visible part (the shaft), pointing away from the middle.
	local axis = Vector3.new(0, 0, -1)
	do
		local biggest, volume = nil, 0
		for _, p in ipairs(parts) do
			local v = p.visible and p.size.X * p.size.Y * p.size.Z or 0
			if v > volume then biggest, volume = p, v end
		end
		if biggest then
			local r = biggest.rel.Rotation
			local sizes = { biggest.size.X, biggest.size.Y, biggest.size.Z }
			local k = 1
			for i = 2, 3 do if sizes[i] > sizes[k] then k = i end end
			local v = ({ r.RightVector, r.UpVector, r.LookVector })[k]
			if v:Dot(biggest.rel.Position) < 0 then v = -v end
			if v:Dot(Vector3.new(0, 0, -1)) > 0.5 then axis = v.Unit end
		end
	end
	local lo, hi = math.huge, -math.huge
	for _, p in ipairs(parts) do
		p.lo, p.hi = math.huge, -math.huge
		if p.visible then
			local h = p.part.Size / 2
			for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
				local t = p.rel:PointToWorldSpace(Vector3.new(h.X * sx, h.Y * sy, h.Z * sz)):Dot(axis)
				p.lo, p.hi = math.min(p.lo, t), math.max(p.hi, t)
			end end end
			lo, hi = math.min(lo, p.lo), math.max(hi, p.hi)
		end
	end
	if hi - lo < MIN_ROD then return false end
	-- The corners of every visible part (rod space) and how far along the axis each is: what pokes out of a body.
	for _, p in ipairs(parts) do
		p.corners, p.cornerU = {}, {}
		if p.visible then
			local h = p.part.Size / 2
			for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
				local corner = p.rel:PointToWorldSpace(Vector3.new(h.X * sx, h.Y * sy, h.Z * sz))
				table.insert(p.corners, corner)
				table.insert(p.cornerU, corner:Dot(axis))
			end end end
		end
	end
	-- How thick the rod is (a radius): the biggest average of the two sides across a part's long side.
	local radius = 0
	for _, p in ipairs(parts) do
		if p.visible then
			local sz = { p.size.X, p.size.Y, p.size.Z }
			local k, across = 1, 0
			for i = 1, 3 do if sz[i] > sz[k] then k = i end end
			for i = 1, 3 do if i ~= k then across += sz[i] / 2 end end
			radius = math.max(radius, across / 2) -- (the mean of the two sides, halved)
		end
	end
	-- A mesh with bones (a physics rod: tools/client-scripts/jiggle swings them) bends: where each bone rests, in the part's space and along the rod.
	local bends = false
	for _, p in ipairs(parts) do
		if p.visible and p.part:FindFirstChildOfClass("Bone") then
			local bones = {}
			local function walk(at, rest, above)
				for _, b in ipairs(at:GetChildren()) do
					if b:IsA("Bone") then
						local cf = rest * b.CFrame
						local entry = { bone = b, above = above, rest = cf, back = cf:Inverse(), u = p.rel:PointToWorldSpace(cf.Position):Dot(axis) }
						table.insert(bones, entry)
						walk(b, cf, entry)
					end
				end
			end
			walk(p.part, CFrame.identity, nil)
			p.bones, bends = bones, true
			p.byU = table.clone(bones)
			table.sort(p.byU, function(a, b) return a.u < b.u end)
			-- (it can stick out in its middle: corners all along it, not only at its two ends)
			local r, h = p.rel, p.part.Size / 2
			local side = { r.RightVector * h.X, r.UpVector * h.Y, r.LookVector * h.Z }
			local long = 1
			for i = 2, 3 do if math.abs(side[i]:Dot(axis)) > math.abs(side[long]:Dot(axis)) then long = i end end
			local a, b = side[long % 3 + 1], side[(long + 1) % 3 + 1]
			for _, t in ipairs({ -0.6, -0.2, 0.2, 0.6 }) do
				for _, sa in ipairs({ -1, 1 }) do for _, sb in ipairs({ -1, 1 }) do
					local corner = r.Position + side[long] * t + a * sa + b * sb
					table.insert(p.corners, corner)
					table.insert(p.cornerU, corner:Dot(axis))
				end end
			end
		end
	end
	for _, s in ipairs(strings) do
		-- (how far along the rod it hangs)
		s.u = -math.huge
		for _, at in ipairs({ s.string.Attachment0 or false, s.string.Attachment1 or false }) do
			for _, p in ipairs(parts) do
				if at and at.Parent == p.part then s.u = math.max(s.u, p.rel:PointToWorldSpace(at.Position):Dot(axis)) end
			end
		end
	end
	-- Which of a part's own axes runs along the rod, and how well.
	for _, p in ipairs(parts) do
		local r = p.rel.Rotation
		local dots = { math.abs(r.RightVector:Dot(axis)), math.abs(r.UpVector:Dot(axis)), math.abs(r.LookVector:Dot(axis)) }
		local best = 1
		for i = 2, 3 do if dots[i] > dots[best] then best = i end end
		p.axis, p.along = best, dots[best]
		local dir = ({ r.RightVector, r.UpVector, r.LookVector })[best]
		p.dir = dir:Dot(axis) < 0 and -dir or dir
		-- Points down the middle of the part: where the rod itself is (`pokes` asks which of them are inside a body).
		p.samples, p.sampleU = {}, {}
		if p.visible then
			local halfLen = ({ p.size.X, p.size.Y, p.size.Z })[best] / 2
			for _, t in ipairs(p.bones and { -1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1 } or { -1, -0.5, 0, 0.5, 1 }) do
				local pt = p.rel.Position + p.dir * (t * halfLen)
				table.insert(p.samples, pt)
				table.insert(p.sampleU, pt:Dot(axis))
			end
		end
	end
	-- The rod's own line, from the middle of the part that starts at the base to the middle of the one that ends at
	-- the tip (rods curve: a straight line through the middle of the model misses a raised tip).
	local baseP, tipP, baseLo, tipHi = axis * lo, axis * hi, math.huge, -math.huge
	for _, p in ipairs(parts) do
		if p.visible then
			local c = p.rel.Position
			local along = c:Dot(axis)
			if p.lo < baseLo then baseLo, baseP = p.lo, c + axis * (lo - along) end
			if p.hi > tipHi then tipHi, tipP = p.hi, c + axis * (hi - along) end
		end
	end
	return { model = model, mid = mid, parts = parts, axis = axis, base = lo, tip = hi, length = hi - lo, radius = radius, baseP = baseP, tipP = tipP, scale = 1, strings = strings, bends = bends }
end

-- ---- a physics rod's shape now -----------------------------------------------------------------------
-- Everything about where a rod meets a body is worked out along its length, as it was measured at rest. When its bones have moved, the same
-- places are looked at where they are now: p.nowSamples and p.nowCorners (rod space), and rod.line, the rod's middle line from its base to its
-- tip in LINE_STEPS even steps. The cut itself needs nothing: it is made at a place along the rod, and bends with it.
local LINE_STEPS = 12
local function poseRod(rod)
	rod.line = nil
	if not rod.bends then return end
	local main -- the biggest part that is bent now: the line follows it
	for _, p in ipairs(rod.parts) do
		p.nowSamples, p.nowCorners = nil, nil
		if p.bones and p.part.Parent then
			local moved = false
			for _, b in ipairs(p.bones) do
				local own = b.bone.CFrame * b.bone.Transform
				b.now = b.above and b.above.now * own or own
				b.turned = b.now * b.back
				if not moved and ((b.turned.Position).Magnitude > 0.01 or b.turned.UpVector.Y < 0.9995 or b.turned.RightVector.X < 0.9995) then moved = true end
			end
			if moved and #p.byU > 0 then
				local back = p.rel:Inverse()
				p.bendAt = function(point, u)
					local b = p.byU[1]
					for _, other in ipairs(p.byU) do if other.u <= u then b = other else break end end
					return p.rel * (b.turned * (back * point))
				end
				p.nowSamples, p.nowCorners = {}, {}
				for k, point in ipairs(p.samples) do p.nowSamples[k] = p.bendAt(point, p.sampleU[k]) end
				for k, point in ipairs(p.corners) do p.nowCorners[k] = p.bendAt(point, p.cornerU[k]) end
				if not main or p.hi - p.lo > main.hi - main.lo then main = p end
			end
		end
	end
	if main then
		rod.line = {}
		for i = 0, LINE_STEPS do
			local point = rod.baseP:Lerp(rod.tipP, i / LINE_STEPS)
			rod.line[i + 1] = main.bendAt(point, point:Dot(rod.axis))
		end
	end
end

-- ---- pre-cut pieces (CSG) ------------------------------------------------------------------------
-- A part the cut goes through used to be shrunk along its length, which squashes its shape (a knot went flat). Now the
-- first time a part is cut, copies of it cut straight across at steps of PIECE_STEP studs are made in the background with
-- CSG (GeometryService:SubtractAsync, once per mesh and size: other players with the same morph reuse them) and welded to
-- the part, hidden. While cut, the part is hidden and the piece that ends just before the cut is shown: the real shape up
-- to there, with no CSG work while playing. Until a part's pieces are ready, or for a part CSG can't cut (a texture or
-- decals), it stays whole: nothing is ever shrunk (2026-12-23; it squashed the shape).
local PIECE_STEP = 0.12 -- studs between two pre-cut lengths
local MAX_PIECES = 24 -- per part
local PIECE_LIMIT = 2000 -- pre-cut pieces made at most (all morphs together); past it parts stay whole
local okGeometry, GeometryService = pcall(function() return game:GetService("GeometryService") end)
if not okGeometry then GeometryService = nil end
local templates = {} -- key -> { state = "queued" | "ready" | "failed", pieces = { { s = cut along the part's axis, part = template or false, offset } } }
local pieceCount = 0
local pieceQueue = {}
local piecesFolder
local function pieceFolder()
	if not piecesFolder or not piecesFolder.Parent then
		piecesFolder = Instance.new("Folder")
		piecesFolder.Name = "ReggieCutPieces"
		piecesFolder.Parent = workspace
	end
	return piecesFolder
end

-- Whether CSG can cut the part: a mesh part, a union, a plain part, or a part drawn by a file SpecialMesh (cut as a MeshPart
-- made from the same mesh). Returns the SpecialMesh for the last.
local function cuttable(part)
	if part:IsA("MeshPart") then
		if part.TextureID ~= "" then return false end
	elseif not (part:IsA("UnionOperation") or part.ClassName == "Part") then
		return false
	end
	local special
	for _, c in ipairs(part:GetChildren()) do
		if c:IsA("SpecialMesh") and c.MeshType == Enum.MeshType.FileMesh and c.MeshId ~= "" and c.TextureId == "" and part.ClassName == "Part" and not special then
			special = c
		elseif c:IsA("DataModelMesh") or c:IsA("SurfaceAppearance") or c:IsA("Decal") then
			return false -- (Texture is a Decal)
		end
	end
	return true, special
end

local function subtract(base, cutter)
	if GeometryService then
		local ok, result = pcall(function()
			return GeometryService:SubtractAsync(base, { cutter }, {
				CollisionFidelity = Enum.CollisionFidelity.Box, RenderFidelity = Enum.RenderFidelity.Precise, SplitApart = false })
		end)
		if ok and type(result) == "table" then return result[1] end
	end
	local ok, result = pcall(function() return base:SubtractAsync({ cutter }, Enum.CollisionFidelity.Box, Enum.RenderFidelity.Precise) end)
	if ok then return result end
	return nil, result
end

-- Makes the pieces of one template (runs in the background worker, one CSG call at a time).
local function makePieces(job)
	local t, source, axisLocal = job.t, job.part, job.axisLocal
	local origin = CFrame.new(0, -4000, 0) -- out of sight while it is cut
	local base
	if job.mesh then
		-- A SpecialMesh part: a MeshPart of the same mesh at the size and place the SpecialMesh draws it.
		base = game:GetService("AssetService"):CreateMeshPartAsync(job.mesh.id)
		base.Size = base.MeshSize * job.mesh.scale
		base.Color, base.Material, base.Transparency = source.Color, source.Material, source.Transparency
	else
		base = source:Clone()
		for _, c in ipairs(base:GetChildren()) do c:Destroy() end
		base.Size = job.size -- (as measured)
	end
	base.Anchored, base.CanCollide, base.CanQuery, base.CanTouch = true, false, false, false
	base.CFrame = origin * (job.mesh and CFrame.new(job.mesh.offset) or CFrame.new())
	base.Parent = pieceFolder()
	if job.mesh then
		-- The mesh drawn can be longer or shorter than the part's box (which the cut steps were spread over): spread them
		-- over the mesh instead.
		local h, o = base.Size / 2, job.mesh.offset
		local sLo, sHi = math.huge, -math.huge
		for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
			local along = (o + Vector3.new(h.X * sx, h.Y * sy, h.Z * sz)):Dot(axisLocal)
			sLo, sHi = math.min(sLo, along), math.max(sHi, along)
		end end end
		local n = #t.pieces + 1
		for k, piece in ipairs(t.pieces) do piece.s = sLo + (sHi - sLo) * k / n end
	end
	local baseReach = -math.huge -- (how far the uncut part reaches along the rod)
	do
		local rel, h = origin:ToObjectSpace(base.CFrame), base.Size / 2
		for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
			baseReach = math.max(baseReach, rel:PointToWorldSpace(Vector3.new(h.X * sx, h.Y * sy, h.Z * sz)):Dot(axisLocal))
		end end end
	end
	local L = math.max(base.Size.X, base.Size.Y, base.Size.Z) * 2 + 2 + (job.mesh and job.mesh.offset.Magnitude * 2 or 0)
	local made, failure = 0, nil
	for _, piece in ipairs(t.pieces) do
		local cutter = Instance.new("Part")
		cutter.Anchored, cutter.CanCollide, cutter.CanQuery, cutter.CanTouch, cutter.Transparency = true, false, false, false, 1
		cutter.Size = Vector3.new(L, L, L)
		local center = axisLocal * (piece.s + L / 2) -- the cube's face nearest the base lies on the cut
		cutter.CFrame = origin * CFrame.lookAt(center, center + axisLocal)
		cutter.Parent = pieceFolder()
		local result, err = subtract(base, cutter)
		cutter:Destroy()
		local reach
		if result and result:IsA("BasePart") then
			-- How far along the rod the piece's box reaches: a piece that still reaches past its cut wasn't cut (CSG
			-- refused quietly and handed back the whole shape), and showing it would show the whole rod.
			local rel, h = origin:ToObjectSpace(result.CFrame), result.Size / 2
			reach = -math.huge
			for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
				reach = math.max(reach, rel:PointToWorldSpace(Vector3.new(h.X * sx, h.Y * sy, h.Z * sz)):Dot(axisLocal))
			end end end
			if reach > baseReach - 0.01 then
				failure = failure or "not cut: the piece is as long as the part"
				result:Destroy()
				result = nil
			end
		end
		if result and result:IsA("BasePart") then
			piece.offset = origin:ToObjectSpace(result.CFrame)
			result.Parent = nil
			piece.part = result
			made += 1
		else
			piece.part = false
			failure = failure or err
		end
		task.wait()
	end
	base:Destroy()
	pieceCount += made
	t.state = made > 0 and "ready" or "failed"
	-- (always printed, once per mesh: whether CSG works here shows in player.log / the console without /clipdebug)
	print(string.format("[bodyclip] pre-cut %s: %d of %d pieces%s", job.name, made, #t.pieces, failure and (" (" .. tostring(failure) .. ")") or ""))
end

task.spawn(function()
	while true do
		local job = table.remove(pieceQueue, 1)
		if job then
			local ok, err = pcall(makePieces, job)
			if not ok then
				job.t.state = "failed"
				debug("pre-cut failed:", err)
			end
		else
			task.wait(0.25)
		end
	end
end)

local function dropPieces(p)
	if p.pieceConn then p.pieceConn:Disconnect() p.pieceConn = nil end
	if p.pieces then for _, piece in ipairs(p.pieces) do if piece.part then piece.part:Destroy() end end end
	p.pieces, p.shownPiece = nil, nil
end

-- Unions can't be told apart by a property: each union instance gets its own templates.
local unionIds, nextUnionId = setmetatable({}, { __mode = "k" }), 0
local function unionId(part)
	if not unionIds[part] then nextUnionId += 1 unionIds[part] = "u" .. nextUnionId end
	return unionIds[part]
end

-- The pieces of part p to choose from (u: where each ends along the rod), or nil while they aren't there (asked for).
local function piecesOf(rod, p)
	if p.pieces then return p.pieces end
	if p.pieceFail then return nil end
	if p.bones then p.pieceFail = true return nil end -- (a pre-cut piece can't bend with its bones: a physics rod's part stays whole here)
	local can, special = cuttable(p.part)
	if not can then
		p.pieceFail = true
		print(string.format("[bodyclip] %s can't be pre-cut (%s): kept whole", p.part.Name, p.part.ClassName))
		return nil
	end
	local axisLocal = p.rel:VectorToObjectSpace(rod.axis)
	local uOff = p.rel.Position:Dot(rod.axis)
	local part = p.part
	local key = string.format("%s|%s|%s|%.3f,%.3f,%.3f|%.3f,%.3f,%.3f|%.3f|%.3f", part.ClassName,
		part:IsA("MeshPart") and part.MeshId or "", part.ClassName == "Part" and tostring(part.Shape) or (part:IsA("UnionOperation") and unionId(part) or ""),
		p.size.X, p.size.Y, p.size.Z, axisLocal.X, axisLocal.Y, axisLocal.Z, p.lo - uOff, p.hi - uOff)
		.. (special and string.format("|%s|%s|%s", special.MeshId, tostring(p.meshScale), tostring(p.meshOffset)) or "")
	local t = templates[key]
	if not t then
		if pieceCount >= PIECE_LIMIT then p.pieceFail = true return nil end
		local n = math.clamp(math.ceil((p.hi - p.lo) / PIECE_STEP), 2, MAX_PIECES)
		t = { state = "queued", pieces = {} }
		for k = 1, n - 1 do table.insert(t.pieces, { s = p.lo - uOff + (p.hi - p.lo) * k / n }) end
		templates[key] = t
		-- (a SpecialMesh's scale and offset as measured)
		local mesh = special and { id = special.MeshId, scale = p.meshScale or special.Scale, offset = p.meshOffset or special.Offset } or nil
		table.insert(pieceQueue, { t = t, part = part, size = p.size, mesh = mesh, axisLocal = axisLocal, name = part.Name })
		return nil
	end
	if t.state == "failed" then p.pieceFail = true return nil end
	if t.state ~= "ready" then return nil end
	-- Ready: this part's own copies, welded to it and hidden.
	p.pieces = {}
	for _, piece in ipairs(t.pieces) do
		local d = false
		if piece.part then
			d = piece.part:Clone()
			d.Name = "ReggieCutPiece"
			d.Anchored, d.CanCollide, d.CanQuery, d.CanTouch, d.Massless = false, false, false, false, true
			d.CastShadow = part.CastShadow
			d.Transparency = 1
			local w = Instance.new("Weld")
			w.Part0, w.Part1, w.C0 = part, d, piece.offset
			w.Parent = d
			d.Parent = pieceFolder()
		end
		table.insert(p.pieces, { u = piece.s + uOff, part = d })
	end
	p.pieceConn = part.AncestryChanged:Connect(function()
		if not part:IsDescendantOf(workspace) then dropPieces(p) end
	end)
	return p.pieces
end

-- Shows piece k of part p (nil: none).
local function showPiece(p, k)
	if p.shownPiece == k then return end
	if p.shownPiece and p.pieces and p.pieces[p.shownPiece] and p.pieces[p.shownPiece].part then
		p.pieces[p.shownPiece].part.Transparency = 1
	end
	p.shownPiece = k
	local d = k and p.pieces and p.pieces[k] and p.pieces[k].part
	if d then
		-- One colour (a mesh, a plain part, a union drawn in its part colour): the part's colour now, which may have changed.
		if not (p.part:IsA("PartOperation") and not p.part.UsePartColor) then
			pcall(function() d.UsePartColor = true end)
			d.Color = p.part.Color
		end
		d.Material, d.Reflectance = p.part.Material, p.part.Reflectance
		d.Transparency = p.transparency
	end
end

-- Cuts part p with a plane straight across the rod, `cut` along its axis (nil: whole). See client/experimental/src/cut.js for what the attribute holds.
local function setPlane(rod, p, cut)
	if not cut and not p.plane then return end -- (never cut yet)
	local way = p.rel:VectorToObjectSpace(rod.axis).Unit
	-- (once cut, a part keeps its attribute: whole is a cut out of its reach, so a cut that comes and goes costs nothing)
	local far = cut and cut < p.hi and math.max(cut - p.rel.Position:Dot(rod.axis), -99) or 900
	if p.plane == far then return end
	p.plane = far
	p.part:SetAttribute("ReggieCut", way * (100 + far))
end

-- Cut the rod off where `c` (0..1) of its length is: parts past the cut are hidden and the one it goes through
-- ends there (a plane through the mesh, or its pre-cut piece). 1 puts everything back.
local function setCut(rod, c)
	rod.scale = c
	-- (the throb, tools/client-scripts/morph-throb, leaves a cropped rod alone)
	if rod.model then rod.model:SetAttribute("ReggieCropped", c < 0.999 or nil) end
	local cut = rod.base + c * rod.length
	rod.waitingPieces = false
	for _, s in ipairs(rod.strings) do
		local hide = c < 0.999 and s.u > cut
		if hide ~= (s.hidden or false) then s.hidden = hide s.string.Visible = not hide end
	end
	if meshCut then
		for _, p in ipairs(rod.parts) do
			if p.part.Parent then
				if p.weld.C0 ~= p.base0 then p.weld.C0 = p.base0 end
				if p.visible then setPlane(rod, p, c < 0.999 and cut or nil) end
			end
		end
		return
	end
	for _, p in ipairs(rod.parts) do
		local part = p.part
		if part.Parent then
			local hide, piece = false, nil
			if c < 0.999 then
				if not p.visible then
					-- (a helper, like the tip the drops start at: left where it is)
				elseif p.lo >= cut - 0.02 then
					hide = true
				elseif p.hi > cut then
					local list = piecesOf(rod, p)
					if not list and not p.pieceFail then rod.waitingPieces = true end
					if list then
						-- The pre-cut piece that ends just before the cut (none: the whole part is past it).
						for k = #list, 1, -1 do
							if list[k].u <= cut and list[k].part then piece = k break end
						end
						if not piece then hide = true end
					-- (no piece: it stays whole while any of it is before the cut)
					end
				end
			end
			p.weld.C0 = p.base0
			showPiece(p, piece)
			if piece then hide = true end -- (the part itself is hidden, its piece shown)
			if hide ~= p.hidden then
				p.hidden = hide
				part.Transparency = hide and 1 or p.transparency
			end
		end
	end
end

-- ---- the bend (like VRChat's SPS) -------------------------------------------------------------

local BEND_FULL = 0.6 -- studs of the rod that go into a torso for the full bend
local BEND_SAMPLES = 24
local LIFT = 1.0 -- studs the rod's aim point is lifted up the torso (or down the throat), so it climbs as it goes in
local BEND_MAX = math.rad(70) -- the most the rod turns from its own direction on its way to the torso's middle

-- The rotation that takes the unit vector a to the unit vector b.
local function turn(a, b)
	local axis = a:Cross(b)
	local sine, cosine = axis.Magnitude, a:Dot(b)
	if sine < 1e-5 then
		if cosine > 0 then return CFrame.new() end
		local other = math.abs(a.X) < 0.9 and Vector3.new(1, 0, 0) or Vector3.new(0, 1, 0)
		return CFrame.fromAxisAngle(a:Cross(other).Unit, math.pi)
	end
	return CFrame.fromAxisAngle(axis / sine, math.atan2(sine, cosine))
end

-- The rod straight again.
local function unbend(rod)
	if not rod.bent then return end
	rod.bent = false
	rod.bendNoted = 0
	for _, p in ipairs(rod.parts) do p.base0, p.bendR = p.c0, nil end
	setCut(rod, rod.scale)
end

-- A rod that goes into someone's body bends into it instead of running straight through (like VRChat's SPS): its base stays on the
-- pelvis, the rod leaves along its own axis and curves to the middle of the part it touches, and from there goes on INSIDE the body,
-- keeping its full length (nothing is cut or squashed; the body hides what is inside it):
--   "stomach": a rod that goes into the torso turns UP the torso (towards the chest) and stays inside it;
--   "throat": a rod that goes into the head (a mouth) turns DOWN the throat (neck, then the torso) and stays inside.
-- Each part of the rod is placed along that path and turned to follow it. `want` (0..1) is how far into the body the rod goes (the bend
-- follows it, so a thrust bends it more and less in turn). Returns 1 (the whole rod stays) while it is bent, or nil while it is hardly bent.
local function updateBend(rod, dt, now, want, kind, char, main, entry, chord)
	if want > 0 then
		rod.bendSince = rod.bendSince or now
		if now - rod.bendSince < HOLD then want = 0 end -- (a contact has to hold, as a cut does)
		rod.bendKind, rod.bendChar, rod.bendMain, rod.bendEntry, rod.bendChord = kind, char, main, entry, chord
	else
		rod.bendSince = nil
	end
	local before = rod.bendAmount or 0
	local amount = before + (want - before) * math.min(1, dt * 30)
	kind, char, main, entry = rod.bendKind, rod.bendChar, rod.bendMain, rod.bendEntry
	local torso, head = char and char:FindFirstChild("Torso"), char and char:FindFirstChild("Head")
	if amount < 0.01 or not (main and main.Parent and entry and torso and head) then
		rod.bendAmount = 0
		unbend(rod)
		return nil
	end
	local M = rod.mid.CFrame
	local base, axis = rod.baseP, rod.axis
	-- Where the bent rod ends up: the middle of the part of the rod that is inside the body, drawn three quarters of the way towards the
	-- middle of it, and at most BEND_MAX away from the rod's own direction (a rod that grazes at a shallow angle must not turn sideways).
	local chordWorld = rod.bendChord or main.Position
	local centre = main.CFrame:PointToWorldSpace(Vector3.new(entry.X * 0.25, entry.Y * 0.5, 0))
	local middle = M:PointToObjectSpace(chordWorld:Lerp(centre, 0.75))
	-- The rod must already be heading up (stomach) or down (throat) as it goes in: its parts are long and stiff, so each one points the
	-- way the path goes at its middle. So the point it aims at is lifted along the body.
	local bodyUp = M:ToObjectSpace(torso.CFrame).YVector
	middle += bodyUp * (kind == "throat" and -LIFT or LIFT)
	local toMiddle = middle - base
	local reach = toMiddle.Magnitude
	if reach < 0.3 then
		rod.bendAmount = 0
		unbend(rod)
		return nil
	end
	local along = toMiddle:Dot(axis)
	local across = toMiddle - axis * along
	if across.Magnitude > 1e-4 and math.atan2(across.Magnitude, along) > BEND_MAX then
		middle = base + (axis * math.cos(BEND_MAX) + across.Unit * math.sin(BEND_MAX)) * reach
		toMiddle = middle - base
	end
	rod.bendAmount = amount
	if math.abs(amount - (rod.bendNoted or 0)) > 0.25 then
		rod.bendNoted = amount
		debug(rod.model.Parent and rod.model.Parent.Name or "?", string.format("rod bent %d%% into the %s (%s)", amount * 100, kind == "throat" and "head" or "torso", kind))
	end
	-- A quadratic curve: it leaves along the axis (its control point is on it) and reaches `middle`, inside the body.
	local control = base + axis * (reach * 0.45)
	local arrive = middle - control
	arrive = arrive.Magnitude > 1e-4 and arrive.Unit or axis
	local points, lengths = { base }, { 0 }
	for i = 1, BEND_SAMPLES do
		local t = i / BEND_SAMPLES
		local u = 1 - t
		local point = base * (u * u) + control * (2 * u * t) + middle * (t * t)
		points[i + 1] = point
		lengths[i + 1] = lengths[i] + (point - points[i]).Magnitude
	end
	local curveEnd = #points
	-- Past `middle` the rod goes on inside the body: the torso box, and for the throat the head box too (they touch at the neck). It
	-- steers a little each step towards the way it has to go (up the torso, or down the throat), slides along the walls, and where it
	-- is stuck (the end of the path) the rest of the rod piles up there, out of sight. The box is kept off the walls by the rod's
	-- thickness, and off the end it is heading to by a part's length (a part is long, its end must not stick out).
	local margin = math.clamp(rod.radius + 0.2, 0.1, 0.45)
	local function shrunk(body, lowGap, highGap)
		local h = body.Size / 2
		local lo = Vector3.new(-h.X + margin, -h.Y + lowGap, -h.Z + margin)
		local hi = Vector3.new(h.X - margin, h.Y - highGap, h.Z - margin)
		-- (a body thinner than twice the margin: a thin slab in the middle)
		if lo.X > hi.X then lo, hi = Vector3.new(-0.05, lo.Y, lo.Z), Vector3.new(0.05, hi.Y, hi.Z) end
		if lo.Z > hi.Z then lo, hi = Vector3.new(lo.X, lo.Y, -0.05), Vector3.new(hi.X, hi.Y, 0.05) end
		return { cf = M:ToObjectSpace(body.CFrame), lo = lo, hi = hi }
	end
	local boxes, flow
	if kind == "throat" then
		boxes = { shrunk(head, 0, 0), shrunk(torso, 0.8, 0) }
		flow = -M:ToObjectSpace(torso.CFrame).YVector -- down the body
	else
		boxes = { shrunk(torso, 0, 0.8) }
		flow = M:ToObjectSpace(torso.CFrame).YVector -- up the body
	end
	local function nearest(p)
		local best, bestDistance
		for _, box in ipairs(boxes) do
			local q = box.cf:PointToObjectSpace(p)
			local c = Vector3.new(math.clamp(q.X, box.lo.X, box.hi.X), math.clamp(q.Y, box.lo.Y, box.hi.Y), math.clamp(q.Z, box.lo.Z, box.hi.Z))
			local d = (c - q).Magnitude
			if not bestDistance or d < bestDistance then best, bestDistance = box.cf:PointToWorldSpace(c), d end
		end
		return best, bestDistance
	end
	local pos, dir = nearest(middle), arrive
	points[curveEnd] = pos
	local ds = math.max(rod.length, 0.5) / 24
	for _ = 1, 64 do
		if lengths[#lengths] >= rod.length + ds then break end
		local steer = dir + flow * 0.6
		if steer.Magnitude > 1e-3 then dir = steer.Unit end
		local want = pos + dir * ds
		local clamped, distance = nearest(want)
		local nextPos = want
		if distance > 1e-4 then
			-- Hits a wall: slide along it (and where it can't, it stays: the rod is at the end of its path).
			local moved = clamped - pos
			if moved.Magnitude < ds * 0.35 then
				nextPos = pos
			else
				nextPos = clamped
				dir = moved.Unit
			end
		end
		points[#points + 1] = nextPos
		lengths[#lengths + 1] = lengths[#lengths] + ds
		pos = nextPos
	end
	local total = lengths[#lengths]
	local lastDirection = dir
	-- Where the bent rod is, s studs along it from its base: position and direction (rod space).
	local function path(s)
		local straight = base + axis * s
		if s <= 0 then return straight, axis end
		local position, direction
		if s >= total then
			position, direction = points[#points], lastDirection
		else
			local i = 1
			while lengths[i + 1] < s do i += 1 end
			local f = (s - lengths[i]) / math.max(1e-6, lengths[i + 1] - lengths[i])
			position = points[i]:Lerp(points[i + 1], f)
			local d = points[i + 1] - points[i]
			if d.Magnitude > 1e-6 then direction = d.Unit else direction = i > 1 and (points[i] - points[i - 1]).Magnitude > 1e-6 and (points[i] - points[i - 1]).Unit or lastDirection end
		end
		local blended = axis:Lerp(direction, amount)
		return straight:Lerp(position, amount), blended.Magnitude > 1e-4 and blended.Unit or axis
	end
	for _, p in ipairs(rod.parts) do
		if not p.bendS then
			local v = p.rel.Position - base
			p.bendS = v:Dot(axis)
			p.bendLateral = v - axis * p.bendS
		end
		local position, direction = path(p.bendS)
		local R = turn(axis, direction)
		p.bendR = R
		p.base0 = (CFrame.new(position + R * p.bendLateral) * R * p.rel.Rotation) * p.weld.C1
	end
	rod.bent = true
	rod.bendFull = amount >= 0.5
	if amount >= 0.5 and debugOn() then
		-- (debug) how many rod parts are outside the body (torso, and for the throat the head), and the farthest, in studs
		local out, farthest = 0, 0
		for _, p in ipairs(rod.parts) do
			local world = M:PointToWorldSpace((path(p.bendS)))
			local best = math.huge
			for _, body in ipairs(kind == "throat" and { head, torso } or { torso }) do
				local q = body.CFrame:PointToObjectSpace(world)
				best = math.min(best, math.max(math.abs(q.X) - body.Size.X / 2, math.abs(q.Y) - body.Size.Y / 2, math.abs(q.Z) - body.Size.Z / 2))
			end
			if best > 0.05 then out += 1 if best > farthest then farthest = best end end
		end
		local text = string.format("%s: %d of %d rod parts are outside the body (farthest %.1f studs)", kind, out, #rod.parts, farthest)
		if text ~= rod.bendOutNoted then rod.bendOutNoted = text print("[bodyclip]", text) end
	end
	setCut(rod, rod.scale)
	if amount < 0.5 then return nil end
	return 1
end

-- ---- where a rod meets a body --------------------------------------------------------------

-- The line from B to T through a box (its CFrame and size): enters at tIn and leaves at tOut
-- (shares of the line, 0 at B and 1 at T), the axis (1 x, 2 y, 3 z) and side (+1/-1) it leaves
-- by, and where it leaves (in the box's own space). nil when it misses.
local function through(cf, size, B, T, inset)
	local p0, p1 = cf:PointToObjectSpace(B), cf:PointToObjectSpace(T)
	-- The box is shrunk by `inset` (the rod's radius): the rod's middle line stays that far inside the surface so
	-- that its sides don't poke out of it.
	local d, h = p1 - p0, Vector3.new(math.max(0.05, size.X / 2 - inset), math.max(0.05, size.Y / 2 - inset), math.max(0.05, size.Z / 2 - inset))
	local o = { p0.X, p0.Y, p0.Z }
	local dd = { d.X, d.Y, d.Z }
	local hh = { h.X, h.Y, h.Z }
	local tmin, tmax, exitAxis, exitSide, entryAxis, entrySide = -math.huge, math.huge, 0, 0, 0, 0
	for i = 1, 3 do
		if math.abs(dd[i]) < 1e-6 then
			if math.abs(o[i]) > hh[i] then return nil end
		else
			local t1, t2 = (-hh[i] - o[i]) / dd[i], (hh[i] - o[i]) / dd[i]
			local side = dd[i] > 0 and 1 or -1
			if t1 > t2 then t1, t2 = t2, t1 end
			if t1 > tmin then tmin, entryAxis, entrySide = t1, i, -side end
			if t2 < tmax then tmax, exitAxis, exitSide = t2, i, side end
		end
	end
	if tmin > tmax or tmax < 0 or tmin > 1 then return nil end
	return tmin, tmax, exitAxis, exitSide, p0 + d * tmax, p1, entryAxis, entrySide, p0 + d * math.max(tmin, 0)
end

-- `through` for a rod that is bent now (rod.line, world space in `points`): along the line instead of straight from base to tip.
local function throughLine(cf, size, points, inset)
	local n = #points - 1
	local tIn, inAxis, inSide, inPoint
	local tip = cf:PointToObjectSpace(points[n + 1])
	for i = 1, n do
		local a, b, axis, side, out, _, axisIn, sideIn, entry = through(cf, size, points[i], points[i + 1], inset)
		if a then
			if not tIn then tIn, inAxis, inSide, inPoint = i == 1 and a / n or (i - 1 + math.max(a, 0)) / n, axisIn, sideIn, entry end
			if b < 1 then return tIn, (i - 1 + b) / n, axis, side, out, tip, inAxis, inSide, inPoint end
		elseif tIn then
			-- (it left right at the joint between two steps)
			local q = cf:PointToObjectSpace(points[i])
			local far = { math.abs(q.X) - size.X / 2, math.abs(q.Y) - size.Y / 2, math.abs(q.Z) - size.Z / 2 }
			local k = 1
			for j = 2, 3 do if far[j] > far[k] then k = j end end
			return tIn, (i - 1) / n, k, ({ q.X, q.Y, q.Z })[k] > 0 and 1 or -1, q, tip, inAxis, inSide, inPoint
		end
	end
	if not tIn then return nil end
	return tIn, 1.001, inAxis, inSide, tip, tip, inAxis, inSide, inPoint -- (ends inside)
end

-- ---- the stomach bulge ----------------------------------------------------------------------

local folder
local function bulgeFolder()
	if not folder or not folder.Parent then
		folder = Instance.new("Folder")
		folder.Name = "ReggieBodyClip"
		folder.Parent = workspace
	end
	return folder
end
local function newBulge()
	local part = Instance.new("Part")
	part.Name = "StomachBulge"
	part.Anchored, part.CanCollide, part.CanQuery, part.CanTouch, part.CastShadow, part.Massless = true, false, false, false, false, true
	part.Material = Enum.Material.SmoothPlastic
	part.Size = Vector3.new(1, 1, 1)
	part.Transparency = 1
	local mesh = Instance.new("SpecialMesh")
	mesh.MeshType = Enum.MeshType.Sphere
	mesh.Parent = part
	part.Parent = bulgeFolder()
	return part
end

-- ---- every frame ----------------------------------------------------------------------------

local lastBetween = setmetatable({}, { __mode = "k" }) -- owner -> other -> how far apart their torsos were last frame
local seatOf = setmetatable({}, { __mode = "k" }) -- character -> the seat it was in last frame (false: none)
local settleUntil = setmetatable({}, { __mode = "k" }) -- character -> the time it is settled again after a seat change
local rods = setmetatable({}, { __mode = "k" }) -- character -> rod table | false | { tries = n }
local bulges = setmetatable({}, { __mode = "k" }) -- character -> { part, amount }
local characters = {}
local clock = 0

-- GOATED(ECH)'s animation players live in Workspace.GoatAnimFol: one comes or goes whenever an animation starts, stops
-- or is switched, and for a moment after it the two characters stand in their seats' default pose, overlapping.
-- Each animation player is named after the player who started it. Only that player's character and the characters near it
-- (its partners) are held back; until 2026-12-19 any animation change anywhere held back every rod, so on a busy server,
-- where someone is always switching animations, nothing was ever cut.
local animChangedAt = -100 -- an animation player that names no player in the game: everyone is held back, as before
local watching
local function animationChanged(child)
	local now = os.clock()
	local player = Players:FindFirstChild(child.Name)
	local char = player and player.Character
	local root = char and (char:FindFirstChild("HumanoidRootPart") or char:FindFirstChild("Torso") or char:FindFirstChild("UpperTorso"))
	if not (root and root:IsA("BasePart")) then
		animChangedAt = now
		return
	end
	settleUntil[char] = now + SETTLE
	for _, m in ipairs(characters) do
		local r = m:FindFirstChild("HumanoidRootPart") or m:FindFirstChild("Torso") or m:FindFirstChild("UpperTorso")
		if r and r:IsA("BasePart") and (r.Position - root.Position).Magnitude <= DISTANCE then settleUntil[m] = now + SETTLE end
	end
end
local function watchAnimations()
	local folder = workspace:FindFirstChild("GoatAnimFol")
	if folder and folder ~= watching then
		watching = folder
		folder.ChildAdded:Connect(animationChanged)
		folder.ChildRemoved:Connect(animationChanged)
	end
end

local function scan()
	watchAnimations()
	characters = {}
	for _, m in ipairs(workspace:GetChildren()) do
		if isCharacter(m) then table.insert(characters, m) end
	end
	for char, bulge in pairs(bulges) do
		if not char.Parent then bulge.part:Destroy() bulges[char] = nil end
	end
end

local function rodOf(char)
	local model = char:FindFirstChild("Rod")
	local entry = rods[char]
	if not model then rods[char] = nil return nil end
	if entry and entry.model ~= model then entry = nil rods[char] = nil end -- a new rod: the morph changed
	if entry and entry.rod and entry.version ~= model:GetAttribute("ReggieEditVersion") then
		-- The player resized or moved the rod (tools/server-scripts/morph-edit): put it back as it was measured, and measure it again.
		local old = entry.rod
		if old.scale < 1 then setCut(old, 1) end
		unbend(old)
		for _, p in ipairs(old.parts) do dropPieces(p) end
		entry = nil
		rods[char] = nil
	end
	if entry then
		if entry.rod then return entry.rod end
		if entry.dead or os.clock() < entry.retryAt then return nil end
	end
	local throb = shared.ReggieThrob
	if throb then throb.rest(model) end -- (measured at rest, not part way through a throb)
	local read = readRod(char)
	if read then
		read.model = model
		rods[char] = { model = model, rod = read, version = model:GetAttribute("ReggieEditVersion") }
		debug(char.Name, "rod ready:", string.format("%.2f long, axis %s, %d parts", read.length, tostring(read.axis), #read.parts))
		return read
	elseif read == false then
		rods[char] = { model = model, dead = true }
		debug(char.Name, "rod left alone (not a plain welded rod)")
	else
		local tries = (entry and entry.tries or 0) + 1
		-- (not ready after 10 s: tried again every 5 s, not given up for good: the rod's joints can arrive late on a busy server)
		rods[char] = { model = model, tries = tries, retryAt = os.clock() + (tries > 20 and 5 or 0.5), dead = false }
	end
	return nil
end

-- Phones and Performance mode (the Player's ReggiePerf attribute, tools/client-scripts/perf-detail): rods more than FAR_ROD studs from
-- the camera are left as they are (cropped or not) until they come nearer.
local FAR_ROD = 60
local function farAway(char)
	if not Players.LocalPlayer:GetAttribute("ReggiePerf") then return false end
	local torso = char:FindFirstChild("Torso")
	local camera = workspace.CurrentCamera
	return torso ~= nil and camera ~= nil and (torso.Position - camera.CFrame.Position).Magnitude > FAR_ROD
end

local printedErrors = {} -- (each error printed once)
local restored = false -- switched off and every rod already whole again: nothing more to do each frame
local function step(dt)
	local cropOn = true -- on for everyone, always (2026-12-19: the BodyClipCrop test hook is gone, nothing can switch it off)
	local bulgeOn = ReplicatedStorage:GetAttribute("BodyClipBulge") == true -- the stomach bulge: off unless switched on (2026-12-09: crop only)
	if not cropOn and not bulgeOn then
		if restored then return end
		restored = true
		-- Switched off: every rod whole again, no bulges.
		for _, entry in pairs(rods) do
			if entry.rod then
				entry.rod.bendAmount = 0
				unbend(entry.rod)
				if entry.rod.scale < 1 then setCut(entry.rod, 1) end
			end
		end
		for _, bulge in pairs(bulges) do
			bulge.amount, bulge.since = 0, nil
			if bulge.part.Transparency ~= 1 then bulge.part.Transparency = 1 end
		end
		return
	end
	restored = false
	clock += dt
	if clock > 0.1 or #characters == 0 then clock = 0 scan() end -- (1 s until 2026-12-10: a new character or morph was found up to a second late)
	local bulgeWanted = {} -- character -> amount, this frame
	local now = os.clock()
	local animating = now - animChangedAt < SETTLE
	local debugging = debugOn() == true
	local bendOn = ReplicatedStorage:GetAttribute("BodyClipBend") == true -- the SPS-style bend (torso up, throat down): off for now (2026-12-10), set BodyClipBend true to try it; off: the rod is only cropped
	for _, char in ipairs(characters) do
		local humanoid = char:FindFirstChildOfClass("Humanoid")
		local seat = humanoid and humanoid.SeatPart or false
		if seatOf[char] ~= seat then
			if seatOf[char] ~= nil then settleUntil[char] = now + SETTLE end
			seatOf[char] = seat
		end
	end

	for _, owner in ipairs(characters) do
		-- (one character that goes wrong, a body part gone for a frame, must not stop everybody else's rod from being cropped:
		-- the whole step used to fail with it, every frame, and wait a second each time)
		local ownerOk, ownerErr = pcall(function()
		local rod = rodOf(owner)
		if rod and rod.mid.Parent and not farAway(owner) and owner.Parent and owner:FindFirstChild("Torso") then
			local M = rod.mid.CFrame
			local B = M:PointToWorldSpace(rod.baseP)
			local T = M:PointToWorldSpace(rod.tipP)
			local length = (T - B).Magnitude -- (along the rod: the same when it is bent)
			poseRod(rod)
			local line
			if rod.line then
				line = {}
				for i, point in ipairs(rod.line) do line[i] = M:PointToWorldSpace(point) end
				B, T = line[1], line[#line]
			end
			local function meet(body, by)
				if line then return throughLine(body.CFrame, body.Size, line, by) end
				return through(body.CFrame, body.Size, B, T, by)
			end
			local limit = 1 -- the share of the rod that may stay, the smallest over all bodies it goes through
			local wouldCut = 1 -- (BodyClipDebug) the same while held back: when the contact started, to log how long the wait was
			local torsoLimit = 1 -- the part of `limit` that comes from a torso (a bent rod has its own cut instead)
			local headLimit = 1 -- the part of `limit` that comes from a head (a rod bent down a throat has no cut instead)
			local bendWant, bendTorso, bendEntry, bendChord, bendChar = 0, nil, nil, nil, nil -- how far into a torso the rod goes (0..1), which, where it enters, the middle of the part inside, whose
			local throatWant, throatHead, throatEntry, throatChord, throatChar = 0, nil, nil, nil, nil -- the same for a head (the throat bend)
			local inset = math.min(rod.radius, MAX_INSET)
			for _, other in ipairs(characters) do
				if other ~= owner then
					-- A sudden jump in how far apart the two are is a pose reset (an animation starting): wait it out.
					local otherTorso = other:FindFirstChild("Torso")
					local between = otherTorso and (otherTorso.Position - owner.Torso.Position).Magnitude or 0
					local last = lastBetween[owner] and lastBetween[owner][other]
					lastBetween[owner] = lastBetween[owner] or setmetatable({}, { __mode = "k" })
					lastBetween[owner][other] = between
					if last and math.abs(between - last) > JUMP + JUMP_SPEED * math.min(dt, 0.1) then
						settleUntil[owner], settleUntil[other] = now + JUMP_SETTLE, now + JUMP_SETTLE
					end
				end
				local blocked = animating or (settleUntil[owner] or 0) >= now or (settleUntil[other] or 0) >= now
				local limitBefore, bulgeBefore, torsoBefore, bendBefore, headBefore, throatBefore = limit, bulgeWanted[other], torsoLimit, bendWant, headLimit, throatWant
				if other ~= owner and (not blocked or debugging) then
					local torso, head = other:FindFirstChild("Torso"), other:FindFirstChild("Head")
					if torso and head and (torso.Position - B).Magnitude < DISTANCE then
						-- Head: a rod that goes in and comes out again (the back or top of the head).
						-- Geometry: once the rod is inside a body, none of its (thick, bent) parts may be outside it; if any
						-- is, the rod stops just inside where it went in. Anything inside is hidden by the body anyway.
						local function pokes(body)
							local half, cf = body.Size / 2, body.CFrame
							local uIn = math.huge
							for _, p in ipairs(rod.parts) do
								for k, point in ipairs(p.nowSamples or p.samples) do
									local q = cf:PointToObjectSpace(M:PointToWorldSpace(point))
									local out = math.max(math.abs(q.X) - half.X, math.abs(q.Y) - half.Y, math.abs(q.Z) - half.Z)
									if out < -DEEP and p.sampleU[k] < uIn then uIn = p.sampleU[k] end -- the rod's middle is in the body here
								end
							end
							if uIn == math.huge then return nil end -- the rod isn't in this body
							local from, worst = uIn + 0.5 * rod.radius + 0.1, 0
							for _, p in ipairs(rod.parts) do
								for k, corner in ipairs(p.nowCorners or p.corners) do
									if p.cornerU[k] > from then
										local q = cf:PointToObjectSpace(M:PointToWorldSpace(corner))
										local out = math.max(math.abs(q.X) - half.X, math.abs(q.Y) - half.Y, math.abs(q.Z) - half.Z)
										if out > worst then worst = out end
									end
								end
							end
							if worst > POKE then return ((uIn + CUT_INSIDE) - rod.base) / rod.length, worst end
							return nil
						end
						local headCut, headOut = pokes(head)
						if headCut then
							headLimit = math.min(headLimit, headCut)
							note(owner.Name .. ">" .. other.Name .. ":headpoke", string.format("head of %s: rod part outside it by %.2f, cut to %d%%", other.Name, headOut, headCut * 100))
						end
						local torsoCut, torsoOut = pokes(torso)
						if torsoCut then
							torsoLimit = math.min(torsoLimit, torsoCut)
							note(owner.Name .. ">" .. other.Name .. ":torsopoke", string.format("torso of %s: rod part outside it by %.2f, cut to %d%%", other.Name, torsoOut, torsoCut * 100))
						end
						local tIn, tOut, _, _, hExit, _, hAxis, hSide, hEntry = meet(head, inset)
						if tIn and tIn > 0.01 and tOut < 1 and (tOut - tIn) * length >= MIN_CHORD then
							headLimit = math.min(headLimit, tOut - INSIDE / length)
							note(owner.Name .. ">" .. other.Name .. ":head", string.format("head of %s: crop to %d%% (in by %s%d at %.1f,%.1f,%.1f; out at %.1f,%.1f,%.1f)", other.Name, (tOut - INSIDE / length) * 100, ("xyz"):sub(hAxis, hAxis), hSide, hEntry.X, hEntry.Y, hEntry.Z, hExit.X, hExit.Y, hExit.Z))
						end
						-- Head: a rod that goes into it (or ends at it, pointing at it) is a mouth: it bends down the throat (and is not cropped).
						if not blocked then
							local want, entryPoint, chordPoint = 0, nil, nil
							if tIn and tIn > 0.01 and (math.min(tOut, 1) - tIn) * length >= MIN_CHORD then
								want = math.clamp((math.min(tOut, 1) - tIn) * length / BEND_FULL, 0, 1)
								entryPoint, chordPoint = hEntry, B:Lerp(T, (tIn + math.min(tOut, 1)) / 2)
							elseif tIn == nil or tIn > 0.01 then
								local halfHead = head.Size / 2
								local q = head.CFrame:PointToObjectSpace(T)
								local out = math.max(math.abs(q.X) - halfHead.X, math.abs(q.Y) - halfHead.Y, math.abs(q.Z) - halfHead.Z)
								if out < NEAR and (head.Position - B):Dot(T - B) > 0 then
									want = math.clamp(1.4 - math.max(out, 0) / (NEAR * 0.5), 0, 1)
									entryPoint = Vector3.new(math.clamp(q.X, -halfHead.X, halfHead.X), math.clamp(q.Y, -halfHead.Y, halfHead.Y), math.clamp(q.Z, -halfHead.Z, halfHead.Z))
									chordPoint = head.CFrame:PointToWorldSpace(entryPoint)
								end
							end
							if want > throatWant then
								throatWant, throatHead, throatEntry, throatChord, throatChar = want, head, entryPoint, chordPoint, other
								note(owner.Name .. ">" .. other.Name .. ":throat", string.format("head of %s: the rod goes in (%d%%), bending it down the throat", other.Name, want * 100))
							end
						end
						-- Torso: out the back or a side is cropped. Out the front below the chest (the stomach), or ending close
						-- behind it, the stomach bulges (a rod coming out of the chest is only cropped).
						local tIn2, tOut2, axis, side, exitPoint, tipLocal, tAxis, tSide, tEntry = meet(torso, inset)
						if tIn2 and tIn2 > 0.01 and (math.min(tOut2, 1) - tIn2) * length >= TORSO_MIN_CHORD then
							local half = torso.Size / 2
							local reaching, kind = 0, "inside"
							local at = tipLocal
							if not blocked then
								local bend = math.clamp((math.min(tOut2, 1) - tIn2) * length / BEND_FULL, 0, 1)
								if bend > bendWant then bendWant, bendTorso, bendEntry, bendChord, bendChar = bend, torso, tEntry, B:Lerp(T, (tIn2 + math.min(tOut2, 1)) / 2), other end
							end
							if tOut2 < 1 then
								torsoLimit = math.min(torsoLimit, tOut2 - INSIDE / length)
								at, kind = exitPoint, string.format("out %s%d", ("xyz"):sub(axis, axis), side)
								if axis == 3 and side < 0 and exitPoint.Y <= STOMACH_TOP * half.Y then reaching = 1 end -- would come out of the stomach
							else
								-- Ends inside: the closer the tip is to the front face (within 0.6 studs), the more it pushes.
								local depth = tipLocal.Z + half.Z -- 0 at the front face, the torso's depth at the back
								if tipLocal.Y <= STOMACH_TOP * half.Y then reaching = math.clamp(1 - depth / 0.6, 0, 1) end
							end
							if reaching > 0 then
								local current = bulgeWanted[other]
								if not current or reaching > current.amount then
									bulgeWanted[other] = { amount = reaching, x = math.clamp(at.X, -half.X * 0.8, half.X * 0.8), y = math.clamp(at.Y, -half.Y * 0.9, STOMACH_TOP * half.Y), girth = math.max(rod.length * 0.18, 0.5) }
								end
							end
							note(owner.Name .. ">" .. other.Name .. ":torso", string.format("torso of %s: %s, crop %d%%, bulge %.2f (in by %s%d at %.1f,%.1f,%.1f; at %.1f,%.1f,%.1f)", other.Name, kind, math.min(tOut2, 1) < 1 and (tOut2 - INSIDE / length) * 100 or 100, reaching, ("xyz"):sub(tAxis, tAxis), tSide, tEntry.X, tEntry.Y, tEntry.Z, at.X, at.Y, at.Z))
						elseif tIn2 and tIn2 <= 0.01 and tOut2 < 1 and tOut2 * length >= MIN_CHORD then
							-- The rod's base is already inside the torso (a deep pose: the two bodies overlap) and it comes out
							-- the other side: everything up to where it comes out is inside the body, so cut it there. Until
							-- 2026-12-19 only `pokes` caught this, and only once a part stuck out by more than POKE, so the rod
							-- flickered through the far side as the pose went in and out.
							torsoLimit = math.min(torsoLimit, math.max(tOut2 - INSIDE / length, 0))
							note(owner.Name .. ">" .. other.Name .. ":torsodeep", string.format("torso of %s: base inside, out %s%d, crop %d%%", other.Name, ("xyz"):sub(axis, axis), side, math.max(tOut2 - INSIDE / length, 0) * 100))
						elseif not blocked and (tIn2 == nil or tIn2 > 0.01) then
							-- The rod only touches the torso (its tip ends at the surface, or it runs along it): it lies on the skin.
							-- Bend it into the torso anyway, towards the nearest point of the surface (SPS: the rod goes in, it doesn't lie on top).
							local half = torso.Size / 2
							local q = torso.CFrame:PointToObjectSpace(T)
							local out = math.max(math.abs(q.X) - half.X, math.abs(q.Y) - half.Y, math.abs(q.Z) - half.Z)
							if out < NEAR and (torso.Position - B):Dot(T - B) > 0 then
								local bend = math.clamp(1.4 - math.max(out, 0) / (NEAR * 0.5), 0, 1) -- (full bend within 0.2 studs, none at 0.7)
								if bend > bendWant then
									local onSurface = Vector3.new(math.clamp(q.X, -half.X, half.X), math.clamp(q.Y, -half.Y, half.Y), math.clamp(q.Z, -half.Z, half.Z))
									bendWant, bendTorso, bendEntry, bendChord, bendChar = bend, torso, onSurface, torso.CFrame:PointToWorldSpace(onSurface), other
									note(owner.Name .. ">" .. other.Name .. ":torsotouch", string.format("torso of %s: the rod's tip is %.2f from it, bending it in", other.Name, out))
								end
							end
						end
					end
					if blocked then
						-- Only measured (BodyClipDebug): nothing is cut or bulged while held back.
						wouldCut = math.min(wouldCut, limit, torsoLimit, headLimit)
						limit, bulgeWanted[other], torsoLimit, bendWant, headLimit, throatWant = limitBefore, bulgeBefore, torsoBefore, bendBefore, headBefore, throatBefore
					end
				end
			end
			for _, other in ipairs(characters) do
				if other ~= owner then
					note(owner.Name .. ">" .. other.Name .. ":state", string.format("state: %s", (animating or (settleUntil[owner] or 0) >= now or (settleUntil[other] or 0) >= now) and string.format("held back (animation changed %s, owner settling %s, other settling %s)", tostring(animating), tostring((settleUntil[owner] or 0) >= now), tostring((settleUntil[other] or 0) >= now)) or "watching"))
				end
			end
			-- A rod that goes into a head bends down the throat, one that goes into a torso bends up it; both keep their full length. (With
			-- bending off, or while the bend is hardly there, they are cropped straight as before.)
			local bentLimit
			if cropOn and bendOn and throatWant > 0 then
				bentLimit = updateBend(rod, dt, now, throatWant, "throat", throatChar, throatHead, throatEntry, throatChord)
			elseif cropOn and bendOn and bendWant > 0 then
				bentLimit = updateBend(rod, dt, now, bendWant, "stomach", bendChar, bendTorso, bendEntry, bendChord)
			else
				bentLimit = updateBend(rod, dt, now, 0, nil, nil, nil, nil, nil)
			end
			limit = math.min(limit, bentLimit or math.min(torsoLimit, headLimit))
			if not cropOn then limit = 1 end -- cropping switched off: the rod stays whole
			-- Ease towards the wanted length (quick to cut, quick to come back), but a new cut has to hold for HOLD
			-- seconds first: when an animation starts the bodies overlap for a frame or two, which isn't a contact.
			local target = math.clamp(limit, MIN_KEEP, 1)
			if debugging then
				-- How long a cut takes to show after the bodies touch: held back (settling) first, then hold and ease.
				if math.min(limit, wouldCut) < 0.9 then
					rod.contactAt = rod.contactAt or now
					if limit < 0.9 then rod.openAt = rod.openAt or now end
				elseif rod.scale >= 0.9 then
					rod.contactAt, rod.openAt, rod.shown = nil, nil, nil
				end
				if rod.scale < 0.9 and rod.contactAt and not rod.shown then
					rod.shown = true
					print(string.format("[bodyclip] cut shown %.0f ms after contact: held back %.0f ms, hold and ease %.0f ms", (now - rod.contactAt) * 1000, ((rod.openAt or now) - rod.contactAt) * 1000, (now - (rod.openAt or now)) * 1000))
				end
			end
			if target < rod.scale - 0.04 then
				rod.since = rod.since or os.clock()
				if os.clock() - rod.since < HOLD then target = rod.scale end
			else
				rod.since = nil
			end
			local s = rod.scale + (target - rod.scale) * math.min(1, dt * 45)
			if math.abs(s - target) < 0.01 then s = target end
			if math.abs(s - rod.scale) > 0.001 then
				setCut(rod, s)
			elseif rod.waitingPieces and rod.scale < 0.999 and now >= (rod.pieceCheckAt or 0) then
				rod.pieceCheckAt = now + 0.25 -- (a held cut picks up its pre-cut pieces once they are made)
				setCut(rod, rod.scale)
			end
			if math.abs(target - (rod.noted or 1)) > 0.08 then
				rod.noted = target
				debug(owner.Name, string.format("rod kept at %d%%", target * 100))
			end
		end
		end)
		if not ownerOk then
			if not printedErrors[tostring(ownerErr)] then
				printedErrors[tostring(ownerErr)] = true
				print("[bodyclip] error with " .. owner.Name .. ": " .. tostring(ownerErr))
			end
			-- Put that rod back whole and measure it again, rather than leave it half cut.
			local entry = rods[owner]
			if entry and entry.rod then
				pcall(function() entry.rod.bendAmount = 0 unbend(entry.rod) setCut(entry.rod, 1) end)
				rods[owner] = nil
			end
		end
	end

	if not bulgeOn then bulgeWanted = {} end -- the stomach bulge switched off in Settings
	-- Stomach bulges: grow where wanted, shrink away elsewhere.
	for char in pairs(bulgeWanted) do
		if not bulges[char] then bulges[char] = { part = newBulge(), amount = 0 } end
	end
	for char, bulge in pairs(bulges) do
		local want = bulgeWanted[char]
		if want then bulge.since = bulge.since or os.clock() else bulge.since = nil end
		local target = (want and os.clock() - bulge.since >= HOLD) and want.amount or 0
		bulge.amount += (target - bulge.amount) * math.min(1, dt * 12)
		local last = bulgeWanted[char] or bulge.last
		if bulge.amount > 0.03 and last and char.Parent then
			local torso = char:FindFirstChild("Torso")
			if torso then
				bulge.last = last
				local half = torso.Size / 2
				local push = bulge.amount * MAX_BULGE
				local rx = last.girth * 0.5 + push * 0.6
				local ry, rz = rx, 0.4 + push * 0.8
				-- Centered so it stands `push` out from the front face (-Z).
				local at = torso.CFrame * CFrame.new(last.x, last.y, -half.Z - push + rz * 0.9)
				bulge.part.CFrame = at
				bulge.part.Size = Vector3.new(rx * 2, ry * 2, rz * 2)
				bulge.part.Color = torso.Color
				bulge.part.Transparency = 0
			end
		elseif bulge.part.Transparency ~= 1 then
			bulge.part.Transparency = 1
			bulge.last = nil
		end
	end
end

local spent, frames, reportedAt = 0, 0, os.clock()
RunService.RenderStepped:Connect(function(dt)
	local began = os.clock()
	local ok, err = pcall(step, dt)
	if not ok then
		debug("error:", err)
	end
	-- BodyClipDebug: what this script costs a frame ("[bodyclip] cost 0.12 ms a frame over 300 frames").
	spent += os.clock() - began
	frames += 1
	if frames >= 300 and debugOn() then
		print(string.format("[bodyclip] cost %.2f ms a frame over %d frames", spent / frames * 1000, frames))
		spent, frames = 0, 0
	elseif frames >= 300 then
		spent, frames = 0, 0
	end
end)
print("[bodyclip] started (2026-12-19 pre-cut pieces), GeometryService " .. (GeometryService and "there" or "missing") .. (meshCut and ", cutting meshes with planes" or ""))
