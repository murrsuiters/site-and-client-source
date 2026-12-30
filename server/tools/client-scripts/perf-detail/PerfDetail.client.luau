-- Phones and computers in Performance mode (the lite connection): less to draw. The game server gives this client's Player the
-- attribute ReggiePerf ("lite" and the site's Settings switches: "lite,lowdetail,plain,nolights", native/game-server game.rs); without
-- it this script does nothing. On this client only:
--   - lowdetail: small decorations are hidden (LocalTransparencyModifier 1): anchored parts that don't collide, 8 studs or smaller,
--     outside characters and tools, with nothing to click, sit on or read on them;
--   - plain: map parts are drawn as SmoothPlastic (no sand, wood, grass or brick textures, same colours; Glass, Neon and ForceField
--     keep their look) and the maps' decals and textures are hidden;
--   - always: particles, beams, trails, fire, smoke and sparkles more than FAR studs from the camera are switched off (back on
--     within FAR - 10), what the game's own scripts set being kept for when they come near again;
--   - always (distance culling): small anchored map parts (CULL_SIZE studs or smaller) farther from the camera than the culling
--     distance are hidden, shown again within it less 10 studs. The distance follows the frame rate: it starts at 70 studs, comes
--     in by 10 (down to 40) every 2 s under 30 fps and goes out by 10 (up to 100) every 2 s over 50 fps;
--   - nolights is tools/client-scripts/light-budget's.
-- The work is done a few hundred instances a frame, so turning it on causes no hitch of its own.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local player = Players.LocalPlayer
local opts = player:GetAttribute("ReggiePerf")
for _ = 1, 60 do
	if opts then break end
	task.wait(0.25)
	opts = player:GetAttribute("ReggiePerf")
end
if type(opts) ~= "string" then return end
local has = {}
for o in string.gmatch(opts, "[a-z]+") do has[o] = true end

local DECOR_SIZE = 8
local CULL_SIZE = 4
local CULL_MIN, CULL_START, CULL_MAX = 40, 70, 100
local CULL_PER_FRAME = 400
local FAR = 60
local PER_FRAME = 300
local KEEP_MATERIALS = {
	[Enum.Material.Glass] = true,
	[Enum.Material.Neon] = true,
	[Enum.Material.ForceField] = true,
	[Enum.Material.SmoothPlastic] = true,
	[Enum.Material.Plastic] = true,
}
local EFFECTS = { "ParticleEmitter", "Beam", "Trail", "Fire", "Smoke", "Sparkles" }
local INTERACTIVE = { "ClickDetector", "ProximityPrompt", "SurfaceGui", "BillboardGui", "Seat", "VehicleSeat", "Tool" }

local function inCharacterOrTool(x: Instance): boolean
	local a = x.Parent
	while a and a ~= workspace do
		if a:IsA("Tool") or a:IsA("Accessory") then return true end
		if a:IsA("Model") and a:FindFirstChildOfClass("Humanoid") then return true end
		a = a.Parent
	end
	return false
end

local function isDecor(p: BasePart): boolean
	if p:IsA("Terrain") or p:IsA("Seat") or p:IsA("VehicleSeat") or p:IsA("SpawnLocation") then return false end
	if not p.Anchored or p.CanCollide or p.Transparency >= 1 then return false end
	local s = p.Size
	if math.max(s.X, s.Y, s.Z) > DECOR_SIZE then return false end
	for _, c in ipairs(INTERACTIVE) do
		if p:FindFirstChildWhichIsA(c, true) then return false end
	end
	return not inCharacterOrTool(p)
end

-- Effects far away: the state of each (what the game wants, what this script set).
type Fx = { x: Instance, want: boolean, set: boolean? }
local effects: { [Instance]: Fx } = setmetatable({}, { __mode = "k" }) :: any

local function trackEffect(x: Instance)
	if effects[x] then return end
	local fx: Fx = { x = x, want = (x :: any).Enabled == true }
	effects[x] = fx
	local e: any = x
	x:GetPropertyChangedSignal("Enabled"):Connect(function()
		local now = e.Enabled
		if fx.set ~= nil and now == fx.set then return end
		fx.want = now
		if fx.set ~= nil and now ~= fx.set then e.Enabled = fx.set end
	end)
end

local function effectPosition(x: Instance): Vector3?
	if x:IsA("Beam") then
		local a = (x :: Beam).Attachment0
		return a and a.WorldPosition
	end
	local p = x.Parent
	if p and p:IsA("BasePart") then return p.Position end
	if p and p:IsA("Attachment") then return p.WorldPosition end
	return nil
end

local queue: { Instance } = {}
local hidden, plain, decals = 0, 0, 0
-- Distance culling: the parts it may hide, and those it has hidden.
local cullable: { BasePart } = {}
local culled: { [BasePart]: boolean } = setmetatable({}, { __mode = "k" }) :: any
local cullDistance = CULL_START

local function isCullable(p: BasePart): boolean
	if p:IsA("Terrain") or not p.Anchored or p.Transparency >= 1 then return false end
	local s = p.Size
	return math.max(s.X, s.Y, s.Z) <= CULL_SIZE and not inCharacterOrTool(p)
end

local function examine(x: Instance)
	if not x:IsDescendantOf(workspace) then return end
	if x:IsA("BasePart") then
		if has.lowdetail and isDecor(x) then
			x.LocalTransparencyModifier = 1
			hidden += 1
			return
		end
		if isCullable(x) then table.insert(cullable, x) end
		if has.plain and not x:IsA("Terrain") and not KEEP_MATERIALS[x.Material] and not inCharacterOrTool(x) then
			if not (x:IsA("MeshPart") and x.TextureID ~= "") then
				x.Material = Enum.Material.SmoothPlastic
				local e: any = x
				pcall(function() e.MaterialVariant = "" end)
				plain += 1
			end
		end
	elseif has.plain and (x:IsA("Decal") or x:IsA("Texture")) then
		if x.Parent and x.Parent:IsA("BasePart") and not inCharacterOrTool(x) then
			local e: any = x
			local ok = pcall(function() e.LocalTransparencyModifier = 1 end)
			if not ok then e.Transparency = 1 end
			decals += 1
		end
	else
		for _, c in ipairs(EFFECTS) do
			if x:IsA(c) then trackEffect(x) break end
		end
	end
end

for _, d in ipairs(workspace:GetDescendants()) do
	table.insert(queue, d)
end
workspace.DescendantAdded:Connect(function(d)
	table.insert(queue, d)
end)

local reported = false
RunService.Heartbeat:Connect(function()
	local n = math.min(PER_FRAME, #queue)
	if n == 0 then
		if not reported then
			reported = true
			print(string.format("[perf-detail] %s: %d decorations hidden, %d parts plain, %d decals hidden, %d small parts under distance culling", opts, hidden, plain, decals, #cullable))
		end
		return
	end
	-- (from the end: the newest first, then the rest of the first walk)
	for _ = 1, n do
		local x = table.remove(queue)
		if x then pcall(examine, x) end
	end
end)

-- Distance culling: CULL_PER_FRAME parts a frame, in turn; the distance follows the frame rate (frames counted over 2 s).
local cullAt = 1
local frames, since = 0, os.clock()
RunService.RenderStepped:Connect(function()
	frames += 1
	local now = os.clock()
	if now - since >= 2 then
		local fps = frames / (now - since)
		frames, since = 0, now
		if fps < 30 then
			cullDistance = math.max(CULL_MIN, cullDistance - 10)
		elseif fps > 50 then
			cullDistance = math.min(CULL_MAX, cullDistance + 10)
		end
	end
	local camera = workspace.CurrentCamera
	local n = #cullable
	if not camera or n == 0 then return end
	local eye = camera.CFrame.Position
	for _ = 1, math.min(CULL_PER_FRAME, n) do
		if cullAt > #cullable then cullAt = 1 end
		local p = cullable[cullAt]
		if p.Parent == nil then
			-- (gone: the last one takes its place)
			cullable[cullAt] = cullable[#cullable]
			cullable[#cullable] = nil
			culled[p] = nil
		else
			local far = (p.Position - eye).Magnitude
			if culled[p] then
				if far < cullDistance - 10 then
					culled[p] = nil
					p.LocalTransparencyModifier = 0
				end
			elseif far > cullDistance then
				culled[p] = true
				p.LocalTransparencyModifier = 1
			end
			cullAt += 1
		end
		if #cullable == 0 then break end
	end
end)

-- Effects: every half second, off beyond FAR, back on within FAR - 10.
local character: Model? = nil
while true do
	task.wait(0.5)
	local camera = workspace.CurrentCamera
	if camera then
		local eye = camera.CFrame.Position
		character = player.Character
		for x, fx in pairs(effects) do
			local e: any = x
			local pos = x:IsDescendantOf(workspace) and not (character and x:IsDescendantOf(character)) and effectPosition(x)
			if pos then
				local d = (pos - eye).Magnitude
				if fx.set == false then
					if d < FAR - 10 then
						fx.set = nil
						if e.Enabled ~= fx.want then e.Enabled = fx.want end
					end
				elseif d > FAR and fx.want then
					fx.set = false
					e.Enabled = false
				end
			elseif fx.set ~= nil then
				fx.set = nil
				pcall(function() e.Enabled = fx.want end)
			end
		end
	end
end
