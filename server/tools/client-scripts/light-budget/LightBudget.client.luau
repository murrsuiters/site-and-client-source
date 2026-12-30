-- Lighting work kept to what the player sees (every game; LIGHT_BUDGET=0 turns it off). Future lighting keeps a shadow map for each
-- light that casts shadows, redrawn whenever something moves in its range, and lights every surface in range of every enabled light.
-- GOATED's maps have 19 to 137 lights each, most of them casting shadows (Room: 136 of 137). On this client only, every half second:
--   - only the SHADOW_LIGHTS lights nearest the camera, within SHADOW_RANGE studs, cast shadows (the ones that make the look where
--     the player is); the others light as before without shadows;
--   - a light more than CULL studs beyond its own range from the camera is switched off (it lights nothing near the player);
--     Performance mode and phones (the lite connection: Lighting comes without GlobalShadows) switch them off sooner.
--   - "No map lights" (the site's Settings, on a phone or in Performance mode: the Player's ReggiePerf attribute has "nolights"):
--     every light outside a character is off.
-- What the game's own scripts set (a light switch, a theme) is kept: it is what the light goes back to when it is near again.
local Lighting = game:GetService("Lighting")
local Players = game:GetService("Players")

local SHADOW_LIGHTS = 16
local SHADOW_RANGE = 250
local CULL = 600
local CULL_LITE = 50
local MARGIN = 15 -- (studs of hysteresis: a light at the edge doesn't flicker on and off)

type State = {
	light: Light,
	wantEnabled: boolean,
	wantShadows: boolean,
	setEnabled: boolean?, -- what this script last set (nil: it isn't overriding)
	setShadows: boolean?,
}

-- (Weak keys: a light that leaves and comes back, such as a far map part a phone's connection parks and returns, keeps what the game
-- wanted rather than what this script had set.)
local states: { [Light]: State } = setmetatable({}, { __mode = "k" }) :: any

local function positionOf(light: Light): Vector3?
	local p = light.Parent
	if p == nil then return nil end
	if p:IsA("BasePart") then return p.Position end
	if p:IsA("Attachment") then return p.WorldPosition end
	return nil
end

local function track(x: Instance)
	if not x:IsA("Light") or states[x] then return end
	local light = x :: Light
	local s: State = { light = light, wantEnabled = light.Enabled, wantShadows = light.Shadows }
	states[light] = s
	-- A change that isn't this script's own is the game's: remembered, and overridden again if it must be.
	light:GetPropertyChangedSignal("Enabled"):Connect(function()
		if s.setEnabled ~= nil and light.Enabled == s.setEnabled then return end
		s.wantEnabled = light.Enabled
		if s.setEnabled ~= nil and light.Enabled ~= s.setEnabled then light.Enabled = s.setEnabled end
	end)
	light:GetPropertyChangedSignal("Shadows"):Connect(function()
		if s.setShadows ~= nil and light.Shadows == s.setShadows then return end
		s.wantShadows = light.Shadows
		if s.setShadows ~= nil and light.Shadows ~= s.setShadows then light.Shadows = s.setShadows end
	end)
end

local function inCharacter(x: Instance): boolean
	local a = x.Parent
	while a and a ~= workspace do
		if a:IsA("Model") and a:FindFirstChildOfClass("Humanoid") then return true end
		a = a.Parent
	end
	return false
end

local function setEnabled(s: State, override: boolean?)
	s.setEnabled = override
	local v = if override ~= nil then override else s.wantEnabled
	if s.light.Enabled ~= v then s.light.Enabled = v end
end

local function setShadows(s: State, override: boolean?)
	s.setShadows = override
	local v = if override ~= nil then override else s.wantShadows
	if s.light.Shadows ~= v then s.light.Shadows = v end
end

for _, d in ipairs(workspace:GetDescendants()) do
	track(d)
end
workspace.DescendantAdded:Connect(track)

local function pass()
	local camera = workspace.CurrentCamera
	if not camera then return end
	local eye = camera.CFrame.Position
	-- The lite connection (Performance mode, phones) has no shadows at all (tools/client-scripts/phone-graphics): shadows are left alone.
	local perf = Players.LocalPlayer:GetAttribute("ReggiePerf")
	local lite = Lighting.GlobalShadows == false or perf ~= nil
	local noLights = type(perf) == "string" and string.find(perf, "nolights", 1, true) ~= nil
	local cull = if lite then CULL_LITE else CULL
	local shadowCandidates = {}
	for light, s in pairs(states) do
		local pos = light:IsDescendantOf(workspace) and positionOf(light)
		if pos then
			local d = (pos - eye).Magnitude
			local range = (light :: any).Range or 16
			-- Off beyond its range + cull (back on once within range + cull - margin).
			local beyond = d - range
			local off = noLights and not inCharacter(light)
			if s.setEnabled == false then
				if not off and beyond < cull - MARGIN then setEnabled(s, nil) end
			elseif (off or beyond > cull) and s.wantEnabled then
				setEnabled(s, false)
			end
			if not lite and s.wantShadows and s.setEnabled == nil and s.wantEnabled then
				table.insert(shadowCandidates, { s = s, d = d })
			elseif s.setShadows ~= nil and (lite or not s.wantShadows) then
				setShadows(s, nil)
			end
		end
	end
	if lite then return end
	table.sort(shadowCandidates, function(a, b) return a.d < b.d end)
	for i, c in ipairs(shadowCandidates) do
		local keep = i <= SHADOW_LIGHTS and c.d <= SHADOW_RANGE + (if c.s.setShadows == nil then MARGIN else 0)
		if keep then
			if c.s.setShadows ~= nil then setShadows(c.s, nil) end
		elseif c.s.setShadows == nil then
			setShadows(c.s, false)
		end
	end
	-- Lights switched off by distance lose their shadow override too (they get it again when they come back on).
	for _, s in pairs(states) do
		if s.setEnabled == false and s.setShadows ~= nil then setShadows(s, nil) end
	end
end

while true do
	local ok, err = pcall(pass)
	if not ok then warn("[light-budget] " .. tostring(err)) end
	task.wait(0.5)
end
