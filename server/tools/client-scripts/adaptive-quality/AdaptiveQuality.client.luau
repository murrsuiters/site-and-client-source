-- Adaptive quality (every game; ADAPTIVE_QUALITY=0 turns it off): this client watches its own frame rate and, when it stays low, takes
-- the cheapest things away one step at a time; when the frame rate has been good for a while it gives the last one back.
--   - a smaller picture: the page's render scale (client/web/boot.js reads the line "[reggie-scale] 0.85" this script prints; the engine's own
--     resize in WasmPlayer.js follows window.__reggieScale);
--   - shadows off (Lighting.GlobalShadows), post effects off (bloom, sun rays, depth of field), point/spot/surface lights off, and the
--     physics of players far away or behind the camera off (their parts anchored on this client).
-- Which first depends on what holds the frame up: mostly waiting for the graphics chip (frame time beyond render prep and the game step):
-- the picture size first; mostly the processor: shadows and lights first. Everything is local to this client and undone in reverse order.
-- The applied steps are the Player attribute ReggieAuto ("scale85,post"), which the FPS reports carry.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local Lighting = game:GetService("Lighting")
local Stats = game:GetService("Stats")
local UserInputService = game:GetService("UserInputService")

local player = Players.LocalPlayer
local touch = UserInputService.TouchEnabled and not UserInputService.KeyboardEnabled

local WARM_UP = 45 -- seconds after the first frame (the join's own work is over)
local WINDOW = 5
local LOW_FPS, GOOD_FPS = 27, 55
local DOWN_AFTER = 2 -- low windows in a row
local UP_AFTER = 4 -- good windows in a row
local DOWN_COOLDOWN, UP_COOLDOWN = 12, 40
local BLOCK_FOR = 300 -- a step that was given back and had to be taken again waits this long

local function stat(name: string): number
	local ok, v = pcall(function() return (Stats :: any)[name] end)
	return if ok and type(v) == "number" and v == v then v else 0
end

local function setScale(f: number)
	print(string.format("[reggie-scale] %.2f", f))
end

-- ---- the steps ----------------------------------------------------------------------------------------------------------------------
type Step = { name: string, kind: string, apply: () -> (), undo: () -> () }
local steps: { [string]: Step } = {}

local function scaleStep(name: string, f: number)
	steps[name] = { name = name, kind = "gpu", apply = function() setScale(f) end, undo = function() end }
end
scaleStep("scale85", 0.85)
scaleStep("scale70", 0.70)
scaleStep("scale60", 0.60)
scaleStep("scale50", 0.50)

local shadowsWere = true
steps.shadows = { name = "shadows", kind = "both",
	apply = function() shadowsWere = Lighting.GlobalShadows Lighting.GlobalShadows = false end,
	undo = function() Lighting.GlobalShadows = shadowsWere end }

local POST = { "BloomEffect", "SunRaysEffect", "DepthOfFieldEffect" }
local postWere: { [Instance]: boolean } = {}
local function eachPost(f: (Instance) -> ())
	for _, root in ipairs({ Lighting, workspace.CurrentCamera }) do
		if root then
			for _, d in ipairs(root:GetDescendants()) do
				for _, c in ipairs(POST) do if d:IsA(c) then f(d) break end end
			end
		end
	end
end
steps.post = { name = "post", kind = "gpu",
	apply = function() eachPost(function(e) local x: any = e postWere[e] = x.Enabled x.Enabled = false end) end,
	undo = function() for e, was in pairs(postWere) do if e.Parent then (e :: any).Enabled = was end end table.clear(postWere) end }

local LIGHTS = { "PointLight", "SpotLight", "SurfaceLight" }
local lightsWere: { [Instance]: boolean } = {}
local lightsOn = false
local lightConn: RBXScriptConnection? = nil
local function isLight(d: Instance): boolean
	for _, c in ipairs(LIGHTS) do if d:IsA(c) then return true end end
	return false
end
steps.lights = { name = "lights", kind = "both",
	apply = function()
		lightsOn = true
		for _, d in ipairs(workspace:GetDescendants()) do
			if isLight(d) then local x: any = d lightsWere[d] = x.Enabled x.Enabled = false end
		end
		lightConn = workspace.DescendantAdded:Connect(function(d)
			if lightsOn and isLight(d) then local x: any = d lightsWere[d] = x.Enabled x.Enabled = false end
		end)
	end,
	undo = function()
		lightsOn = false
		if lightConn then lightConn:Disconnect() lightConn = nil end
		for l, was in pairs(lightsWere) do if l.Parent then (l :: any).Enabled = was end end
		table.clear(lightsWere)
	end }

-- Other players far from the camera or behind it: their parts are anchored on this client, so the physics step skips them (measured: about
-- 40% less physics time for an avatar with morphs). Back to normal when they come near or in front again. A part the game anchored
-- itself is left alone. (Animations of an anchored avatar don't show, which is why only far or unseen ones.)
local FAR_PHYS = 70
local frozen: { [BasePart]: boolean } = {}
local frozenOn = false
local function sweepOthers()
	local camera = workspace.CurrentCamera
	if not camera then return end
	local eye, look = camera.CFrame.Position, camera.CFrame.LookVector
	for _, other in ipairs(Players:GetPlayers()) do
		local char = other.Character
		local root = other ~= player and char and char:FindFirstChild("HumanoidRootPart")
		if root and root:IsA("BasePart") then
			local offset = root.Position - eye
			local far = offset.Magnitude > FAR_PHYS or (offset.Magnitude > 12 and offset.Unit:Dot(look) < -0.2)
			for _, d in ipairs(char:GetDescendants()) do
				if d:IsA("BasePart") then
					if far and not d.Anchored and frozenOn then
						frozen[d] = true
						d.Anchored = true
					elseif not far and frozen[d] then
						frozen[d] = nil
						d.Anchored = false
					end
				end
			end
		end
	end
	for part in pairs(frozen) do
		if part.Parent == nil then frozen[part] = nil end
	end
end
steps.farphys = { name = "farphys", kind = "cpu",
	apply = function()
		frozenOn = true
		task.spawn(function()
			while frozenOn do
				sweepOthers()
				task.wait(0.5)
			end
		end)
	end,
	undo = function()
		frozenOn = false
		for part in pairs(frozen) do if part.Parent then part.Anchored = false end end
		table.clear(frozen)
	end }

-- (no picture-size steps: the engine makes its UI as big as the picture is small, so a smaller picture made every menu, the chat and the name tags
-- grow; players saw "the UI gets too big" while typing in chat, when the keyboard's frame drops started the step. The scale steps stay defined,
-- unused.)
local GPU_FIRST = { "post", "shadows", "lights", "farphys" }
local CPU_FIRST = { "shadows", "farphys", "lights", "post" }

local applied: { string } = {}
local appliedSet: { [string]: boolean } = {}
local blocked: { [string]: number } = {}
local lastUndone: { name: string, at: number }? = nil

local function publish()
	player:SetAttribute("ReggieAuto", table.concat(applied, ","))
end

-- the biggest picture-size step already applied is the one in force (they replace each other)
local function currentScale(): string?
	local best
	for _, n in ipairs({ "scale50", "scale60", "scale70", "scale85" }) do if appliedSet[n] then best = n break end end
	return best
end

local function nextStep(gpuBound: boolean): string?
	for _, name in ipairs(if gpuBound then GPU_FIRST else CPU_FIRST) do
		if not appliedSet[name] and (blocked[name] or 0) < os.clock() and (name ~= "scale50" or touch) then
			-- (the picture-size steps go in order: 85, 70, 60, 50)
			return name
		end
	end
	return nil
end

local function applyStep(name: string)
	local ok, err = pcall(steps[name].apply)
	if not ok then print("[adaptive] could not apply " .. name .. ": " .. tostring(err)) return end
	table.insert(applied, name)
	appliedSet[name] = true
	publish()
end

local function undoLast()
	local name = table.remove(applied)
	if not name then return end
	appliedSet[name] = nil
	pcall(steps[name].undo)
	-- (the picture goes back to the step before it, or to full size)
	if string.sub(name, 1, 5) == "scale" then
		local now = currentScale()
		setScale(now and (({ scale85 = 0.85, scale70 = 0.70, scale60 = 0.60, scale50 = 0.50 })[now]) or 1)
	end
	lastUndone = { name = name, at = os.clock() }
	publish()
end

-- ---- the loop -----------------------------------------------------------------------------------------------------------------------
local frames, maxDt = 0, 0
RunService.RenderStepped:Connect(function(dt)
	frames += 1
	if dt > maxDt then maxDt = dt end
end)

task.wait(WARM_UP)
frames, maxDt = 0, 0
local low, good = 0, 0
local lastChange = os.clock()
local sums = { frame = 0, cpu = 0, beat = 0, n = 0 }
local windowStart = os.clock()
while true do
	task.wait(1)
	sums.frame += stat("FrameTime") * 1000
	sums.cpu += stat("RenderCPUFrameTime") * 1000
	sums.beat += stat("HeartbeatTimeMs")
	sums.n += 1
	local elapsed = os.clock() - windowStart
	if elapsed >= WINDOW then
		local fps = frames / elapsed
		local hiddenGap = maxDt > 1 -- the tab was in the background: not a measurement
		local frameMs = sums.n > 0 and sums.frame / sums.n or 0
		local busy = sums.n > 0 and (sums.cpu + sums.beat) / sums.n or 0
		local gpuBound = frameMs > 0 and (frameMs - busy) / frameMs > 0.5
		frames, maxDt, windowStart = 0, 0, os.clock()
		sums = { frame = 0, cpu = 0, beat = 0, n = 0 }
		if hiddenGap then
			low, good = 0, 0
		elseif fps < LOW_FPS then
			low += 1 good = 0
		elseif fps >= GOOD_FPS then
			good += 1 low = 0
		else
			low, good = 0, 0
		end
		local now = os.clock()
		if low >= DOWN_AFTER and now - lastChange >= DOWN_COOLDOWN then
			local name = nextStep(gpuBound)
			if name then
				if lastUndone and lastUndone.name == name and now - lastUndone.at < 45 then blocked[name] = now + BLOCK_FOR end
				if (blocked[name] or 0) < now then
					applyStep(name)
					print(string.format("[adaptive] %.0f fps (%s bound): %s on -> %s", fps, gpuBound and "graphics" or "processor", name, table.concat(applied, ",")))
				end
			end
			low, lastChange = 0, now
		elseif good >= UP_AFTER and #applied > 0 and now - lastChange >= UP_COOLDOWN then
			print(string.format("[adaptive] %.0f fps: %s back", fps, applied[#applied]))
			undoLast()
			good, lastChange = 0, now
		end
	end
end
