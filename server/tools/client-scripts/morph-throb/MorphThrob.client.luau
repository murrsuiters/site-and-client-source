-- GOATED(ECH): makes the pieces that players set to "throb" in Edit pieces (tools/client-scripts/morph-edit) pulse. The game server only
-- says it, as attributes on the piece's model (ReggieSize, ReggieThrobAmount = how much bigger it gets at most, ReggieThrobSpeed = beats
-- a second, and the unedited sizes on its parts and joints, ReggieBase<Size|C0|C1>, which tools/server-scripts/morph-edit keeps); every
-- player's own game animates it locally, so nothing is sent while it throbs. The piece swells from its edited size and goes back to it.
-- A rod body-clip is cropping is left alone, and body-clip asks shared.ReggieThrob.rest(model) before it measures a rod.
-- It moves like a real throb, not a steady pulse: beats come irregularly (about Throb speed a second, sometimes a quick second beat right
-- after), each one a fast swell and a slower settle, and a rod also twitches upward from its base on every beat (the higher Throb strength,
-- the bigger the jerk) while it swells only a little.
-- Cost: resizing a part is the expensive part (the engine rebuilds its geometry), so a piece is written only when the throb changed it by
-- a visible step, at most 30 times a second up close, 15 from NEAR studs, not at all off screen or from FAR studs (it rests there), and
-- between beats (the throb under REST_E) it sits at its edited size without being written every frame.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local PIECES = { "Rod", "Orbs", "UpperL", "UpperR", "LowerL", "LowerR", "UpperStatic", "UpperStaticA", "UpperStaticB", "LowerStatic", "LowerStaticA", "LowerStaticB", "RearStatic", "TorsoAcc", "Cage", "HeadAcc", "ArmL", "ArmR", "LegL", "LegR" }

-- model -> { parts = { { part, size } }, joints = { { joint, c0, c1 } }, s = size factor, moving = true while it is not at rest }
local active = setmetatable({}, { __mode = "k" })

local function collect(model)
	local info = { parts = {}, joints = {}, s = model:GetAttribute("ReggieSize") or 1, built = os.clock(), beats = {}, nextBeat = 0 }
	for _, d in ipairs(model:GetDescendants()) do
		if d:IsA("BasePart") then
			local base = d:GetAttribute("ReggieBaseSize")
			if base then table.insert(info.parts, { d, base }) end
		elseif d:IsA("Weld") or d:IsA("Motor6D") then
			local c0, c1 = d:GetAttribute("ReggieBaseC0"), d:GetAttribute("ReggieBaseC1")
			if c0 and c1 then table.insert(info.joints, { d, c0, c1 }) end
		end
	end
	-- A rod twitches up: the joint that holds it to the body (a Motor6D / Weld between one of its parts and a part outside it) is turned a
	-- little at every beat, so the whole rod bobs up from where it meets the body. The tip: its part farthest from that joint.
	if model.Name == "Rod" then
		local character = model.Parent
		for _, d in ipairs(character and character:GetDescendants() or {}) do
			if (d:IsA("Motor6D") or d:IsA("Weld")) and d.Part0 and d.Part1 then
				local in0, in1 = d.Part0:IsDescendantOf(model), d.Part1:IsDescendantOf(model)
				if in1 and not in0 then info.bodyJoint, info.side = d, 1 break end
				if in0 and not in1 then info.bodyJoint, info.side = d, 0 break end
			end
		end
		if info.bodyJoint then
			local at = (info.side == 1 and info.bodyJoint.Part1 or info.bodyJoint.Part0).Position
			local far, dFar = nil, -1
			for _, p in ipairs(info.parts) do
				local dist = (p[1].Position - at).Magnitude
				if dist > dFar then far, dFar = p[1], dist end
			end
			info.tip = far
		end
	end
	return info
end

-- The model at its edited size times k, and (a rod) lifted by `lift` radians at the joint that holds it to the body. That joint's own value
-- (the server's, with any move from Edit pieces) is kept: when it is not what this script last wrote, the server changed it and it is taken
-- as the new resting value.
local function set(info, k, lift)
	local f = info.s * k
	for _, p in ipairs(info.parts) do
		if p[1].Parent then p[1].Size = p[2] * f end
	end
	for _, j in ipairs(info.joints) do
		local joint = j[1]
		if joint.Parent and joint ~= info.bodyJoint then
			joint.C0 = CFrame.new(j[2].Position * f) * j[2].Rotation
			joint.C1 = CFrame.new(j[3].Position * f) * j[3].Rotation
		end
	end
	local joint = info.bodyJoint
	if joint and joint.Parent then
		local key = info.side == 1 and "C0" or "C1"
		local now = joint[key]
		if info.wrote == nil or now ~= info.wrote then info.rest = now end
		local value = info.rest
		if lift and lift ~= 0 and info.tip and info.tip.Parent then
			local other = info.side == 1 and joint.Part0 or joint.Part1
			local frame = other.CFrame * info.rest
			local shaft = frame:PointToObjectSpace(info.tip.Position)
			local up = frame:VectorToObjectSpace(Vector3.yAxis)
			local axis = shaft:Cross(up)
			if axis.Magnitude > 1e-4 then value = info.rest * CFrame.fromAxisAngle(axis.Unit, lift) end
		end
		joint[key] = value
		info.wrote = value
	end
end

-- How strong the throb is at `now` (0 .. 1): irregular beats, each a fast swell (0.07 s) and a slower settle, sometimes a second, smaller
-- beat right after the first, like a heartbeat.
local RISE, SETTLE = 0.07, 0.22
local function envelope(info, now, speed)
	if now >= info.nextBeat then
		local gap = (1 / math.max(speed, 0.1)) * (0.75 + math.random() * 0.5)
		table.insert(info.beats, { at = now, a = 0.85 + math.random() * 0.15 })
		if math.random() < 0.35 then table.insert(info.beats, { at = now + 0.16, a = 0.45 + math.random() * 0.2 }) end
		info.nextBeat = now + gap
	end
	local e = 0
	local keep = {}
	for _, b in ipairs(info.beats) do
		local dt = now - b.at
		if dt < 0 then
			table.insert(keep, b)
		elseif dt < RISE + SETTLE * 6 then
			e += b.a * (dt < RISE and dt / RISE or math.exp(-(dt - RISE) / SETTLE))
			table.insert(keep, b)
		end
	end
	info.beats = keep
	return math.min(e, 1)
end

local function rest(model)
	local info = active[model]
	if info and info.moving then
		info.moving = false
		info.lastK, info.lastLift = 1, 0
		set(info, 1, 0)
	end
end
shared.ReggieThrob = { rest = rest }

-- Pieces more than FAR studs from the camera don't throb (they rest at their edited size): 80, and 45 on phones and in Performance mode
-- (the Player's ReggiePerf attribute, tools/client-scripts/perf-detail). From NEAR studs they are written 15 times a second, else 30.
local FAR, FAR_PERF, NEAR = 80, 45, 25
local REST_E = 0.03 -- a throb this small is drawn as rest
local STEP_K, STEP_LIFT = 0.006, math.rad(0.4) -- smaller changes than these aren't written
local function distance(model)
	local camera = workspace.CurrentCamera
	local ok, pivot = pcall(function() return model:GetPivot() end)
	if not camera or not ok then return 0, true end
	local _, onScreen = camera:WorldToViewportPoint(pivot.Position)
	return (pivot.Position - camera.CFrame.Position).Magnitude, onScreen
end

local lastScan = 0
local function scan()
	for _, player in ipairs(Players:GetPlayers()) do
		local character = player.Character
		if character then
			for _, name in ipairs(PIECES) do
				local model = character:FindFirstChild(name)
				if model and model:IsA("Model") then
					local amount = model:GetAttribute("ReggieThrobAmount")
					local info = active[model]
					if amount and amount > 0 then
						if not info or info.s ~= (model:GetAttribute("ReggieSize") or 1) or os.clock() - info.built > 5 then
							local old = info
							info = collect(model)
							-- (the body joint's resting value and what was last written carry over: read again now, it could be mid-twitch)
							if old and old.bodyJoint and old.bodyJoint == info.bodyJoint then
								info.rest, info.wrote, info.beats, info.nextBeat = old.rest, old.wrote, old.beats, old.nextBeat
							end
							if old then info.moving, info.lastK, info.lastLift = old.moving, old.lastK, old.lastLift end
							active[model] = info
						end
						local far = Players.LocalPlayer:GetAttribute("ReggiePerf") and FAR_PERF or FAR
						local d, onScreen = distance(model)
						info.far = d > far
						info.hidden = not onScreen and d > 8 -- (off screen: left as it is, not written)
						info.every = d > NEAR and 1 / 15 or 1 / 30
					elseif info and info.moving then
						-- the throb was switched off: back to the edited size
						rest(model)
						active[model] = nil
					elseif info then
						active[model] = nil
					end
				end
			end
		end
	end
end

RunService.RenderStepped:Connect(function()
	local now = os.clock()
	if now - lastScan > 0.4 then
		lastScan = now
		scan()
	end
	for model, info in pairs(active) do
		if not model.Parent then
			active[model] = nil
		elseif model:GetAttribute("ReggieCropped") then
			rest(model) -- (body-clip has the rod: back at rest, the joint unturned, once)
		elseif info.far then
			rest(model)
		elseif not info.hidden and now - (info.lastWrite or 0) >= (info.every or 1 / 30) then
			local amount = model:GetAttribute("ReggieThrobAmount") or 0
			local speed = model:GetAttribute("ReggieThrobSpeed") or 1
			if amount > 0 then
				local e = envelope(info, now, speed)
				if e < REST_E then
					rest(model) -- (between beats: at its edited size, written once)
				else
					local k, lift
					if info.bodyJoint then
						-- a rod: a small swell and an upward jerk from where it meets the body (Throb strength 30 % = about 14 degrees at the top)
						k, lift = 1 + amount * 0.25 * e, math.rad(amount / 0.3 * 14) * e
					else
						k, lift = 1 + amount * e, 0
					end
					if not info.moving or math.abs(k - (info.lastK or 1)) >= STEP_K or math.abs(lift - (info.lastLift or 0)) >= STEP_LIFT then
						info.moving = true
						info.lastK, info.lastLift, info.lastWrite = k, lift, now
						set(info, k, lift)
					end
				end
			end
		end
	end
end)
