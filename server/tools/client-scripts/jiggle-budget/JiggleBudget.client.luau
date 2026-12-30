-- Jiggle budget (every game; JIGGLE_BUDGET=0 turns it off): the jiggle physics (SmartBone, GOATED's physballs/physbutt/chest morphs)
-- costs this client a lot. Each jiggly part has its own script that simulates its bones up to 60 times a second within 45 studs of the
-- camera, and every time its bones move the whole mesh is skinned again. A room full of morphs takes a large share of each frame.
--
-- SmartBone reads its settings from attributes on each jiggly part (tagged "SmartBone") and follows changes to them, so this script
-- sets them locally (other players and the server see nothing) according to the frame rate:
--   level  update rate  slowing from  range      when
--   0      60/s         15 studs      45 studs   57 fps and up (SmartBone's own defaults)
--   1      30/s         12            40         the start
--   2      20/s         10            32         under 45 fps
--   3      12/s          6            24         under 30 fps
-- A level goes down after two low 3-second windows in a row and back up after four good ones. Each jiggle updates at its rate only
-- when its frame comes; beyond the "slowing from" distance it updates less, and beyond the range not at all (the bones rest).
-- A part's own lower settings are kept. Performance mode (ReggiePerf "lite") starts at level 3 and stays at 2 or lower.
-- The level is the local Player attribute ReggieJiggle; changes are printed as "[jiggle] 38 fps: level 2".
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local player = Players.LocalPlayer

local LEVELS = {
	[0] = { rate = 60, throttle = 15, range = 45, down = 50, up = math.huge },
	[1] = { rate = 30, throttle = 12, range = 40, down = 45, up = 57 },
	[2] = { rate = 20, throttle = 10, range = 32, down = 30, up = 52 },
	[3] = { rate = 12, throttle = 6, range = 24, down = -1, up = 40 },
}
local DEFAULTS = { UpdateRate = 60, ThrottleDistance = 15, ActivationDistance = 45 }
local WINDOW = 3
local DOWN_AFTER, UP_AFTER = 2, 4

local function isLite(): boolean
	local opts = player:GetAttribute("ReggiePerf")
	return type(opts) == "string" and string.find(opts, "lite", 1, true) ~= nil
end
local lite = isLite()
local best = if lite then 2 else 0
local level = if lite then 3 else 1

-- each part's own values, from before this script changed them
local own: { [BasePart]: { [string]: number } } = {}

local function apply(part: Instance)
	if not part:IsA("BasePart") then return end
	local mine = own[part]
	if not mine then
		mine = {}
		for name, default in pairs(DEFAULTS) do
			local v = part:GetAttribute(name)
			mine[name] = if type(v) == "number" then v else default
		end
		own[part] = mine
	end
	local l = LEVELS[level]
	-- (UpdateRate stays 1 or more: SmartBone clamps between 1 and it)
	part:SetAttribute("UpdateRate", math.max(1, math.min(mine.UpdateRate, l.rate)))
	part:SetAttribute("ThrottleDistance", math.min(mine.ThrottleDistance, l.throttle))
	part:SetAttribute("ActivationDistance", math.min(mine.ActivationDistance, l.range))
end

local function applyAll()
	for part in pairs(own) do
		if part.Parent then apply(part) else own[part] = nil end
	end
	player:SetAttribute("ReggieJiggle", level)
end

for _, part in ipairs(CollectionService:GetTagged("SmartBone")) do apply(part) end
CollectionService:GetInstanceAddedSignal("SmartBone"):Connect(apply)
CollectionService:GetInstanceRemovedSignal("SmartBone"):Connect(function(part)
	local mine = own[part :: BasePart]
	if not mine then return end
	own[part :: BasePart] = nil
	-- its own values back, in case the tag comes back (a morph taken off and put on again)
	for name, v in pairs(mine) do part:SetAttribute(name, v) end
end)
player:SetAttribute("ReggieJiggle", level)

local frames, maxDt = 0, 0
RunService.RenderStepped:Connect(function(dt)
	frames += 1
	if dt > maxDt then maxDt = dt end
end)

task.wait(10) -- the join's own work
frames, maxDt = 0, 0
local low, good = 0, 0
local windowStart = os.clock()
while true do
	task.wait(WINDOW)
	if not lite and isLite() then -- (the server can set it a little after the join)
		lite, best = true, 2
		if level < 3 then level = 3 applyAll() end
	end
	local elapsed = os.clock() - windowStart
	local fps = frames / elapsed
	local hidden = maxDt > 1 -- the window was in the background: not a measurement
	frames, maxDt, windowStart = 0, 0, os.clock()
	if next(own) == nil or hidden then
		low, good = 0, 0
	elseif fps < LEVELS[level].down then
		low += 1 good = 0
	elseif fps >= LEVELS[level].up then
		good += 1 low = 0
	else
		low, good = 0, 0
	end
	if low >= DOWN_AFTER and level < 3 then
		level += 1
		low = 0
		print(string.format("[jiggle] %.0f fps: level %d", fps, level))
		applyAll()
	elseif good >= UP_AFTER and level > best then
		level -= 1
		good = 0
		print(string.format("[jiggle] %.0f fps: level %d", fps, level))
		applyAll()
	end
end
