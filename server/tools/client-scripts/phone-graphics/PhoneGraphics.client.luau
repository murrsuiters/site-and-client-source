-- Phones (touch-only devices, and computers in Performance mode): less work per frame. The server already sends them Lighting with Voxel technology and no shadows
-- (native/replication world.rs phone_lighting); this script, on this client only:
--   - turns off the screen effects that cost a full-screen pass each (Bloom, SunRays, DepthOfField, Blur; ColorCorrection and
--     Atmosphere stay: they make the look), in Lighting and the camera, and again whenever a script turns one back on (themes);
--   - lights cast no shadows; particle emitters make a third as many particles;
--   - hides Roblox's own menus a phone player doesn't use (emotes wheel, health bar, self view, captures); the backpack and the
--     player list stay (the game gives tools).
local Players = game:GetService("Players")
local Lighting = game:GetService("Lighting")
local StarterGui = game:GetService("StarterGui")
local UserInputService = game:GetService("UserInputService")

-- A touch-only device, or a computer in Performance mode (the site's Settings): that one has the lite connection, whose Player the server
-- gives the attribute ReggiePerf (native/game-server game.rs) a moment after the join. (Not Lighting.GlobalShadows, which the server also
-- turns off for them: it reads false on every computer until Lighting's own values have arrived, a quarter of a second after the scripts start.)
if UserInputService.KeyboardEnabled or not UserInputService.TouchEnabled then
	local lite = false
	for _ = 1, 60 do
		if game:GetService("Players").LocalPlayer:GetAttribute("ReggiePerf") then lite = true break end
		task.wait(0.25)
	end
	if not lite then return end
end

local PARTICLES = 1 / 3
local OFF_EFFECTS = { "BloomEffect", "SunRaysEffect", "DepthOfFieldEffect", "BlurEffect" }
local handled = setmetatable({}, { __mode = "k" })
local rates = setmetatable({}, { __mode = "k" }) -- emitter -> the rate its scripts gave it

local function isOffEffect(x)
	for _, c in ipairs(OFF_EFFECTS) do
		if x:IsA(c) then return true end
	end
	return false
end

local function trim(x)
	if handled[x] then return end
	if isOffEffect(x) then
		handled[x] = true
		x.Enabled = false
		x:GetPropertyChangedSignal("Enabled"):Connect(function()
			if x.Enabled then x.Enabled = false end
		end)
	elseif x:IsA("Light") then
		handled[x] = true
		x.Shadows = false
		x:GetPropertyChangedSignal("Shadows"):Connect(function()
			if x.Shadows then x.Shadows = false end
		end)
	elseif x:IsA("ParticleEmitter") then
		handled[x] = true
		local mine -- the rate this script set (its own change fires the signal too, maybe later: deferred signals)
		local function apply()
			if mine and math.abs(x.Rate - mine) <= 0.001 * math.max(1, mine) then return end
			rates[x] = x.Rate
			mine = x.Rate * PARTICLES
			x.Rate = mine
		end
		apply()
		x:GetPropertyChangedSignal("Rate"):Connect(apply)
	end
end

local function watch(root)
	for _, d in ipairs(root:GetDescendants()) do
		trim(d)
	end
	root.DescendantAdded:Connect(trim)
end

watch(Lighting)
watch(workspace)

-- Roblox's own menus (again after the game's intro turns them all back on).
local HIDE = { Enum.CoreGuiType.EmotesMenu, Enum.CoreGuiType.Health }
for _, name in ipairs({ "SelfView", "Captures" }) do
	local ok, item = pcall(function() return Enum.CoreGuiType[name] end)
	if ok and item then table.insert(HIDE, item) end
end
local function hide()
	for _, kind in ipairs(HIDE) do
		pcall(function()
			if StarterGui:GetCoreGuiEnabled(kind) then StarterGui:SetCoreGuiEnabled(kind, false) end
		end)
	end
end
hide()
pcall(function()
	StarterGui.CoreGuiChangedSignal:Connect(function(kind, enabled)
		if enabled then task.defer(hide) end
	end)
end)
task.spawn(function()
	for _ = 1, 24 do
		task.wait(5)
		hide()
	end
end)
