-- The admin panel's FPS reports (every game; FPS_REPORT=0 turns it off). Every REPORT_EVERY seconds this client sends what its frames
-- were like to the game server (ReplicatedStorage.ReggieFpsReport, made by tools/server-scripts/fps-report), which prints it for the
-- host to pass on to the site (website/src/fpslog.js). Nothing is shown to the player.
--   fps: frames a second over the period; low: the frame rate of the slowest 5% of frames (1 / the 95th percentile frame time);
--   worst: the longest frame (ms); spikes: frames over 100 ms;
--   frame: the engine's time per frame (ms, Stats.FrameTime); cpu: of it, preparing the picture on the processor (RenderCPUFrameTime);
--   beat: the game's scripts and physics a frame (HeartbeatTimeMs); phys: physics alone (PhysicsStepTimeMs); gpu: the graphics chip
--   (RenderGPUFrameTime: 0 in the web engine, so only sent when filled). What a frame takes beyond cpu and beat is mostly waiting
--   for the graphics chip (the admin panel shows it as "GPU / other");
--   hn / hs / hp / hr / hl / hw / hgap / hreg: the slow frames and what each looked like (see SLOW below);
--   draws / tris: draw calls and triangles of the 3D scene (Stats, when filled); mem: the engine's memory (MB);
--   the device (touch or not, the window's size, the graphics level), the Performance mode switches (the Player's ReggiePerf),
--   players in the server and characters within 100 studs.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local UserInputService = game:GetService("UserInputService")
local Stats = game:GetService("Stats")

local REPORT_EVERY = 30
local FIRST_AFTER = 20 -- (the join's own work is over by then)

local remote = ReplicatedStorage:WaitForChild("ReggieFpsReport", 60)
if not remote then return end
local player = Players.LocalPlayer

local function stat(name: string): number?
	local ok, v = pcall(function() return (Stats :: any)[name] end)
	if ok and type(v) == "number" and v == v then return v end
	return nil
end

local function quality(): number?
	local ok, v = pcall(function()
		return UserSettings():GetService("UserGameSettings").SavedQualityLevel.Value
	end)
	return if ok and type(v) == "number" then v else nil
end

local frames: { number } = {}
-- Slow frames (over SLOW seconds) and what each looked like, to find what makes the game hitch: a game script step (hs), physics (hp),
-- render preparation (hr), a burst of new instances such as a player or a map loading (hl), or none of those (hw: waiting for the graphics
-- chip or the page). The engine's per-frame numbers are those of the frame just drawn. hgap/hreg: the median seconds between slow frames
-- and the % of gaps within 15% of it (high: something regular).
local SLOW = 0.034
local slow = { n = 0, hs = 0, hp = 0, hr = 0, hl = 0, hw = 0 }
local slowAt: { number } = {}
local addedNow, addedBefore = 0, 0
workspace.DescendantAdded:Connect(function() addedNow += 1 end)
RunService.RenderStepped:Connect(function(dt)
	if #frames < 20000 then frames[#frames + 1] = dt end
	if dt > SLOW and dt < 1 then
		slow.n += 1
		local ms = dt * 1000
		local beat = stat("HeartbeatTimeMs") or 0
		local phys = stat("PhysicsStepTimeMs") or 0
		local cpu = (stat("RenderCPUFrameTime") or 0) * 1000
		local key
		if addedNow + addedBefore >= 40 then key = "hl"
		elseif phys >= ms * 0.35 then key = "hp"
		elseif beat >= ms * 0.35 then key = "hs"
		elseif cpu >= ms * 0.35 then key = "hr"
		else key = "hw" end
		slow[key] += 1
		if #slowAt < 400 then slowAt[#slowAt + 1] = os.clock() end
	end
	addedBefore, addedNow = addedNow, 0
end)

-- The engine's own numbers, sampled each second (FrameTime and the Render ones are in seconds, the others in ms).
local SAMPLED = { frame = "FrameTime", cpu = "RenderCPUFrameTime", gpu = "RenderGPUFrameTime", beat = "HeartbeatTimeMs", phys = "PhysicsStepTimeMs", draws = "SceneDrawcallCount", tris = "SceneTriangleCount" }
local IN_SECONDS = { frame = true, cpu = true, gpu = true }
local sums: { [string]: number } = {}
local counts: { [string]: number } = {}
local function resetSamples()
	sums, counts = {}, {}
end
task.spawn(function()
	while true do
		task.wait(1)
		for key, name in pairs(SAMPLED) do
			local v = stat(name)
			if v and v > 0 then
				sums[key] = (sums[key] or 0) + (if IN_SECONDS[key] then v * 1000 else v)
				counts[key] = (counts[key] or 0) + 1
			end
		end
	end
end)
local function mean(key: string): number?
	local n = counts[key]
	return if n and n > 0 then sums[key] / n else nil
end

-- ---- stuck report ----------------------------------------------------------------------------------------------------------------------
-- Players got stuck in place, and stayed stuck after a reset. When you push to move (keys or the thumbstick: Humanoid.MoveDirection) but
-- your character stays within 1.5 studs for STUCK_AFTER seconds (alive, not in a seat), this sends what holds it to the server, which
-- prints it in the host log as "[stuck] ...": anchored parts, joints to parts outside the character, the Humanoid's state and speed,
-- forces in the character, the ground below. At most one report a minute.
-- While freecam is on (GOATED's own Freecam, P: it anchors the character and sets its WalkSpeed to 0 on purpose; ReplicatedStorage's
-- ReggieFreecamOn, tools/places/chat-freecam-afk-patches.json) the character staying put is no report.
-- The server answers a report with what it has for the character ("unstick"): when it has the character free (not anchored, a real
-- WalkSpeed) and freecam is off, the anchor and the zero speed that only this client had are put right here. Every [stuck] report so far
-- (2026-12-16: anchored root and WalkSpeed 0 on the client, free on the server) was that: the player stayed frozen until they rejoined.
local STUCK_AFTER = 4
local function freecamOn(): boolean return ReplicatedStorage:GetAttribute("ReggieFreecamOn") == true end
remote.OnClientEvent:Connect(function(r)
	if typeof(r) ~= "table" or r.kind ~= "unstick" or freecamOn() then return end
	local char = player.Character
	local hum = char and char:FindFirstChildOfClass("Humanoid")
	local root = char and char:FindFirstChild("HumanoidRootPart")
	if not (hum and root and root:IsA("BasePart")) or r.root ~= root then return end
	local fixed = {}
	if root.Anchored then root.Anchored = false table.insert(fixed, "anchor") end
	if hum.WalkSpeed <= 0 and typeof(r.walk) == "number" and r.walk > 0 then hum.WalkSpeed = math.min(r.walk, 100) table.insert(fixed, "walk") end
	if hum.JumpPower <= 0 and typeof(r.jump) == "number" and r.jump > 0 then hum.JumpPower = math.min(r.jump, 200) table.insert(fixed, "jump") end
	if not hum.AutoRotate and #fixed > 0 then hum.AutoRotate = true end
	if #fixed > 0 then pcall(function() remote:FireServer({ kind = "unstuck", fixed = table.concat(fixed, ",") }) end) end
end)
task.spawn(function()
	local pushing, from, lastSent = 0, nil :: Vector3?, -1000
	local function names(list: { Instance }, max: number): string
		local out = {}
		for i, v in ipairs(list) do
			if i > max then table.insert(out, "+" .. (#list - max)) break end
			table.insert(out, v:GetFullName())
		end
		return table.concat(out, ", ")
	end
	local function gather(char: Model, hum: Humanoid, root: BasePart)
		local anchored, outside, movers = {}, {}, {}
		for _, d in ipairs(char:GetDescendants()) do
			if d:IsA("BasePart") and d.Anchored then table.insert(anchored, d) end
			if d:IsA("JointInstance") or d:IsA("WeldConstraint") or d:IsA("RigidConstraint") then
				local p0, p1 = (d :: any).Part0, (d :: any).Part1
				if (p0 and not p0:IsDescendantOf(char)) or (p1 and not p1:IsDescendantOf(char)) then table.insert(outside, d) end
			end
			if d:IsA("BodyMover") or d:IsA("AlignPosition") or d:IsA("AlignOrientation") or d:IsA("LinearVelocity") or d:IsA("VectorForce") then
				table.insert(movers, d)
			end
		end
		-- (joints kept outside the character that hold one of its parts: a seat's weld, a game script's weld)
		pcall(function()
			for _, j in ipairs(root:GetJoints()) do
				if not j:IsDescendantOf(char) then table.insert(outside, j) end
			end
		end)
		local assemblyRoot = nil
		pcall(function() assemblyRoot = root.AssemblyRootPart end)
		local params = RaycastParams.new()
		params.FilterType = Enum.RaycastFilterType.Exclude
		params.FilterDescendantsInstances = { char }
		local hit = workspace:Raycast(root.Position, Vector3.new(0, -50, 0), params)
		local anchorButton = nil
		pcall(function()
			local b = player.PlayerGui:FindFirstChild("AnchorButton", true)
			anchorButton = b and b.Text
		end)
		local camera = workspace.CurrentCamera
		return {
			kind = "stuck",
			char = char,
			root = root,
			pos = root.Position,
			anchored = names(anchored, 6),
			outside = names(outside, 6),
			movers = names(movers, 6),
			assembly = assemblyRoot and assemblyRoot:GetFullName() or "?",
			state = hum:GetState().Name,
			walk = hum.WalkSpeed,
			platform = hum.PlatformStand,
			sit = hum.Sit,
			hip = hum.HipHeight,
			health = hum.Health,
			vel = root.AssemblyLinearVelocity.Magnitude,
			ground = hit and (hit.Instance:GetFullName() .. " " .. string.format("%.1f", root.Position.Y - hit.Position.Y)) or "none within 50",
			camera = camera and camera.CameraSubject and camera.CameraSubject:GetFullName() or "none",
			parent = char.Parent and char.Parent:GetFullName() or "nil",
			anchorButton = anchorButton,
			freecam = freecamOn(),
			touch = UserInputService.TouchEnabled and not UserInputService.KeyboardEnabled,
		}
	end
	while true do
		task.wait(0.5)
		local char = player.Character
		local hum = char and char:FindFirstChildOfClass("Humanoid")
		local root = char and char:FindFirstChild("HumanoidRootPart")
		if char and hum and root and root:IsA("BasePart") and hum.Health > 0 and not hum.SeatPart and hum.MoveDirection.Magnitude > 0.5 and not freecamOn() then
			if not from or (root.Position - from).Magnitude > 1.5 then
				from, pushing = root.Position, 0
			else
				pushing += 0.5
				if pushing >= STUCK_AFTER and os.clock() - lastSent > 60 then
					lastSent = os.clock()
					from = nil
					local ok, report = pcall(gather, char, hum, root)
					if ok then pcall(function() remote:FireServer(report) end) end
				end
			end
		else
			from = nil
		end
	end
end)

task.wait(FIRST_AFTER)
frames = {}
resetSamples()
local started = os.clock()
while true do
	task.wait(REPORT_EVERY)
	local list = frames
	frames = {}
	local elapsed = os.clock() - started
	started = os.clock()
	local n = #list
	if n > 0 and elapsed > 0 then
		table.sort(list)
		local spikes = 0
		for i = n, 1, -1 do
			if list[i] > 0.1 then spikes += 1 else break end
		end
		local p95 = list[math.max(1, math.ceil(n * 0.95))]
		local camera = workspace.CurrentCamera
		local near = 0
		local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")
		for _, other in ipairs(Players:GetPlayers()) do
			local r = other ~= player and other.Character and other.Character:FindFirstChild("HumanoidRootPart")
			if r and root and (r.Position - root.Position).Magnitude < 100 then near += 1 end
		end
		local mem
		pcall(function() mem = Stats:GetTotalMemoryUsageMb() end)
		local report = {
			fps = n / elapsed,
			low = 1 / math.max(p95, 0.001),
			worst = list[n] * 1000,
			spikes = spikes,
			frame = mean("frame"),
			cpu = mean("cpu"),
			gpu = mean("gpu"),
			beat = mean("beat"),
			phys = mean("phys"),
			draws = mean("draws"),
			tris = mean("tris"),
			mem = mem,
			touch = UserInputService.TouchEnabled and not UserInputService.KeyboardEnabled,
			vw = camera and camera.ViewportSize.X or nil,
			vh = camera and camera.ViewportSize.Y or nil,
			quality = quality(),
			perf = player:GetAttribute("ReggiePerf"),
			auto = player:GetAttribute("ReggieAuto"),
			players = #Players:GetPlayers(),
			near = near,
			secs = elapsed,
		}
		report.hn, report.hs, report.hp, report.hr, report.hl, report.hw = slow.n, slow.hs, slow.hp, slow.hr, slow.hl, slow.hw
		if #slowAt > 3 then
			local gaps = {}
			for i = 2, #slowAt do gaps[#gaps + 1] = slowAt[i] - slowAt[i - 1] end
			table.sort(gaps)
			local gap = gaps[(#gaps + 1) // 2]
			local near = 0
			for _, g in ipairs(gaps) do if math.abs(g - gap) <= gap * 0.15 then near += 1 end end
			report.hgap, report.hreg = gap, 100 * near / #gaps
		end
		slow = { n = 0, hs = 0, hp = 0, hr = 0, hl = 0, hw = 0 }
		slowAt = {}
		resetSamples()
		pcall(function() remote:FireServer(report) end)
	end
end
