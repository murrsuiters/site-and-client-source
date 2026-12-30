-- The lag report in the admin panel's FPS reports (every game; LAG_REPORT=0 turns it off). By itself, FIRST_AFTER seconds after joining
-- and then every EVERY seconds, the client records RECORD seconds and sends the report to the game server (ReplicatedStorage.
-- ReggieFpsReport, kind "lag": tools/server-scripts/fps-report prints it for the host to pass on), where the site keeps the newest one
-- of each player in place of the one before (website/src/fpslog.js). Nothing is shown to the player. The report has:
--   * the frames: frame rate, the slowest frames with the time each came, how far apart the freezes were and whether the engine's
--     memory dropped at a freeze (the memory being cleaned up), and the engine's own split (scripts and physics, render, physics);
--   * what the game's scripts cost on this player's machine (ScriptProfilerService, when the engine has it): by script and by function;
--   * who is animating: every character with its animations playing (GOATED: the animation's name and keyframes, from the
--     handler the server puts in workspace.GoatAnimFol, and the animation player copies in this player's PlayerGui);
--   * how many players and characters there are, and how many near.
-- It only looks at characters and the animation folder, never the whole map, so taking the report doesn't cost a frame itself.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Stats = game:GetService("Stats")

local RECORD = 12
local EVERY = 180
local FIRST_AFTER = 60
local MAX_TEXT = 14000
local player = Players.LocalPlayer

local function stat(name: string): number?
	local ok, v = pcall(function() return (Stats :: any)[name] end)
	if ok and type(v) == "number" and v == v then return v end
	return nil
end
local function memory(): number?
	local ok, v = pcall(function() return Stats:GetTotalMemoryUsageMb() end)
	return if ok and type(v) == "number" then v else nil
end
local function f1(x: number?): string return if x then string.format("%.1f", x) else "?" end

-- GOATED: the animation each handler plays, noted when the handler arrives (this player's animation script moves the sequence away
-- soon after). handler -> { name, keyframes, at }
local seen = setmetatable({}, { __mode = "k" })
local function note(handler: Instance)
	local seq = handler:FindFirstChildOfClass("KeyframeSequence")
	if seq and not seen[handler] then
		local n = 0
		for _, c in ipairs(seq:GetChildren()) do if c:IsA("Keyframe") then n += 1 end end
		seen[handler] = { name = seq.Name, keyframes = n, at = os.clock() }
	end
end
task.spawn(function()
	local folder = workspace:WaitForChild("GoatAnimFol", 120)
	if not folder then return end
	for _, h in ipairs(folder:GetChildren()) do note(h) end
	folder.ChildAdded:Connect(function(h)
		note(h)
		h.ChildAdded:Connect(function() note(h) end)
	end)
end)

local function animating(lines: { string })
	table.insert(lines, "== Who is animating ==")
	local folder = workspace:FindFirstChild("GoatAnimFol")
	if folder then
		local handlers = folder:GetChildren()
		table.insert(lines, string.format("GOATED animation handlers (workspace.GoatAnimFol): %d", #handlers))
		local rows = {}
		for _, h in ipairs(handlers) do
			local target = h:FindFirstChild("Target")
			local speed = h:FindFirstChild("Speed")
			local who = target and target.Value and target.Value.Name or h.Name
			local info = seen[h]
			table.insert(rows, { k = info and info.keyframes or -1, text = string.format("  %-24s %-28s %5s keyframes  speed %s%s", who,
				info and info.name or "(name not seen)", info and tostring(info.keyframes) or "?",
				speed and tostring(speed.Value) or "?", info and string.format("  (started %ds ago)", math.floor(os.clock() - info.at)) or "") })
		end
		table.sort(rows, function(a, b) return a.k > b.k end)
		for _, r in ipairs(rows) do table.insert(lines, r.text) end
	end
	local gui = player:FindFirstChildOfClass("PlayerGui")
	if gui then
		local copies, rigs = 0, {}
		for _, s in ipairs(gui:GetChildren()) do
			if s.Name == "LocalAnimPlayerV2" then
				copies += 1
				local rig = s:FindFirstChild("Rig")
				local name = rig and rig.Value and rig.Value.Name or "?"
				rigs[name] = (rigs[name] or 0) + 1
			end
		end
		table.insert(lines, string.format("Animation player scripts running here (PlayerGui.LocalAnimPlayerV2): %d", copies))
		for name, n in pairs(rigs) do table.insert(lines, string.format("  %-24s %d%s", name, n, n > 1 and "   <- more than one for the same character" or "")) end
	end
	table.insert(lines, "Animation tracks playing (Animator) per character:")
	local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")
	-- (characters only: the players' and any other model with a Humanoid at the top of workspace, such as bots)
	local animators = {}
	for _, m in ipairs(workspace:GetChildren()) do
		local hum = m:IsA("Model") and m:FindFirstChildOfClass("Humanoid")
		local a = hum and hum:FindFirstChildOfClass("Animator")
		if a then table.insert(animators, a) end
	end
	for _, d in ipairs(animators) do
		do
			local model = d:FindFirstAncestorOfClass("Model")
			local ok, tracks = pcall(function() return d:GetPlayingAnimationTracks() end)
			if ok and #tracks > 0 and model then
				local names = {}
				for _, t in ipairs(tracks) do
					local a = t.Animation
					table.insert(names, string.format("%s (%.1fs)", a and (a.Name ~= "Animation" and a.Name or a.AnimationId) or "?", t.Length))
				end
				local mr = model:FindFirstChild("HumanoidRootPart")
				local dist = (root and mr and mr:IsA("BasePart")) and string.format("%4d studs", math.floor((mr.Position - root.Position).Magnitude)) or "         "
				table.insert(lines, string.format("  %-24s %s  %d: %s", model.Name, dist, #tracks, table.concat(names, ", ")))
			end
		end
	end
end

local function counts(lines: { string })
	table.insert(lines, "== Players ==")
	local characters, near = 0, 0
	local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")
	for _, m in ipairs(workspace:GetChildren()) do
		if m:IsA("Model") and m:FindFirstChildOfClass("Humanoid") then
			characters += 1
			local r = m:FindFirstChild("HumanoidRootPart")
			if root and r and r:IsA("BasePart") and m ~= player.Character and (r.Position - root.Position).Magnitude < 100 then near += 1 end
		end
	end
	table.insert(lines, string.format("players %d; characters and bots %d; other characters within 100 studs %d", #Players:GetPlayers(), characters, near))
end

-- ScriptProfilerService: the time spent in each function while recording; by script (the function's Source) and by function.
local function profileStart(): (any, boolean)
	local ok, service = pcall(function() return game:GetService("ScriptProfilerService") end)
	if not ok or not service then return nil, false end
	local started = pcall(function() (service :: any):ClientStart(1000) end)
	return service, started
end
local function profileStop(service: any, lines: { string })
	table.insert(lines, "== What the scripts cost (ScriptProfilerService) ==")
	if not service then table.insert(lines, "not in this engine") return end
	local json
	local done = false
	local conn = service.OnNewData:Connect(function(_, data) json = data; done = true end)
	pcall(function() service:ClientStop() end)
	pcall(function() service:ClientRequestData() end)
	local t0 = os.clock()
	while not done and os.clock() - t0 < 6 do task.wait(0.1) end
	conn:Disconnect()
	if not json then table.insert(lines, "no data came back") return end
	local ok, data = pcall(function() return service:DeserializeJSON(json) end)
	if not ok or type(data) ~= "table" then table.insert(lines, "could not read the data: " .. tostring(data)) return end
	local functions, nodes = data.Functions or {}, data.Nodes or {}
	-- self time of each node (its time minus its children's), given to its function
	local selfOf = {}
	for _, node in ipairs(nodes) do
		local own = node.TotalDuration or 0
		for _, child in ipairs(node.NodeIds or {}) do
			local c = nodes[child]
			if c then own -= (c.TotalDuration or 0) end
		end
		local fid = node.FunctionIds and node.FunctionIds[1]
		if fid then selfOf[fid] = (selfOf[fid] or 0) + math.max(own, 0) end
	end
	local bySource, total = {}, 0
	local rows = {}
	for id, fn in ipairs(functions) do
		local own = selfOf[id] or 0
		total += own
		local source = fn.Source or "?"
		bySource[source] = (bySource[source] or 0) + own
		table.insert(rows, { own = own, text = string.format("%s:%s %s", source, tostring(fn.Line or "?"), fn.Name ~= "" and fn.Name or "(anonymous)") })
	end
	if total <= 0 then table.insert(lines, "nothing measured") return end
	local span = (data.SessionEndTime and data.SessionStartTime) and (data.SessionEndTime - data.SessionStartTime) or nil
	table.insert(lines, string.format("measured script time: %s (raw units of the profiler)%s", tostring(math.floor(total)), span and (", session length " .. tostring(span)) or ""))
	local list = {}
	for source, t in pairs(bySource) do table.insert(list, { source, t }) end
	table.sort(list, function(a, b) return a[2] > b[2] end)
	table.insert(lines, "By script (share of all script time):")
	for i = 1, math.min(25, #list) do table.insert(lines, string.format("  %5.1f%%  %s", 100 * list[i][2] / total, list[i][1])) end
	table.sort(rows, function(a, b) return a.own > b.own end)
	table.insert(lines, "By function:")
	for i = 1, math.min(25, #rows) do table.insert(lines, string.format("  %5.1f%%  %s", 100 * rows[i].own / total, rows[i].text)) end
end

local function record(): string
	local service, profiling = profileStart()
	local frames = {}
	local spikes = {}
	local beat, render, phys, n = 0, 0, 0, 0
	local t0 = os.clock()
	local last = t0
	local lastMem = memory()
	local conn = RunService.RenderStepped:Connect(function()
		local now = os.clock()
		local dt = now - last
		last = now
		table.insert(frames, dt)
		local mem = memory()
		local hb, rc = stat("HeartbeatTimeMs"), stat("RenderCPUFrameTime")
		if hb then beat += hb end
		if rc then render += rc end
		local ph = stat("PhysicsStepTimeMs")
		if ph then phys += ph end
		n += 1
		if dt > 0.1 then
			table.insert(spikes, { at = now - t0, ms = dt * 1000, hb = hb, rc = rc, mem = mem, before = lastMem })
		end
		lastMem = mem
	end)
	task.wait(RECORD)
	conn:Disconnect()

	local lines = {}
	table.insert(lines, "Reggie's Client lag report")
	table.insert(lines, string.format("player %s (%d); place %d; server %s; %s", player.Name, player.UserId, game.PlaceId, game.JobId, os.date("!%Y-%m-%d %H:%M:%S UTC")))
	local ok, quality = pcall(function() return UserSettings():GetService("UserGameSettings").SavedQualityLevel.Value end)
	table.insert(lines, string.format("graphics level %s; touch %s; Performance mode %s; window %s",
		ok and tostring(quality) or "?", tostring(UserInputService.TouchEnabled), tostring(player:GetAttribute("ReggiePerf") or false),
		workspace.CurrentCamera and tostring(workspace.CurrentCamera.ViewportSize) or "?"))
	table.insert(lines, "")
	table.insert(lines, "== Frames ==")
	local sorted = table.clone(frames)
	table.sort(sorted)
	local count = #frames
	if count > 0 then
		local sum = 0
		for _, d in ipairs(frames) do sum += d end
		local p95 = sorted[math.max(1, math.floor(count * 0.95))]
		table.insert(lines, string.format("%d frames in %ds: %.1f fps; slowest 5%% at %.1f fps; longest frame %d ms; frames over 100 ms: %d",
			count, RECORD, count / sum, 1 / p95, math.floor(sorted[count] * 1000), #spikes))
		table.insert(lines, string.format("engine, a frame on average: scripts and physics %s ms (physics alone %s ms); preparing the picture %s ms; memory %s MB",
			f1(n > 0 and beat / n or nil), f1(n > 0 and phys / n or nil), f1(n > 0 and render / n or nil), f1(memory())))
	end
	if #spikes > 0 then
		table.insert(lines, "Freezes (frames over 100 ms): at (s into the recording), how long, the engine's scripts+physics and render time that frame, memory before -> after")
		local gaps = {}
		for i, s in ipairs(spikes) do
			if i > 1 then table.insert(gaps, s.at - spikes[i - 1].at) end
			local drop = (s.before and s.mem and s.before - s.mem > 20) and "   <- memory dropped: a clean-up" or ""
			table.insert(lines, string.format("  %6.2f s  %5d ms  scripts+physics %s ms  render %s ms  memory %s -> %s MB%s", s.at, math.floor(s.ms), f1(s.hb), f1(s.rc), f1(s.before), f1(s.mem), drop))
			if i >= 40 then table.insert(lines, "  ...") break end
		end
		if #gaps > 1 then
			table.sort(gaps)
			table.insert(lines, string.format("time between freezes: median %.2f s (shortest %.2f s, longest %.2f s)", gaps[math.ceil(#gaps / 2)], gaps[1], gaps[#gaps]))
		end
	end
	table.insert(lines, "")
	if profiling then profileStop(service, lines) else table.insert(lines, "== What the scripts cost ==\nScriptProfilerService is not in this engine") end
	table.insert(lines, "")
	pcall(animating, lines)
	table.insert(lines, "")
	pcall(counts, lines)

	local text = table.concat(lines, "\n")
	if #text > MAX_TEXT then text = string.sub(text, 1, MAX_TEXT) .. "\n(cut)" end
	return text
end

local remote = ReplicatedStorage:WaitForChild("ReggieFpsReport", 60)
if not remote then return end
task.wait(FIRST_AFTER)
while true do
	local ok, text = pcall(record)
	if ok and type(text) == "string" then
		pcall(function() remote:FireServer({ kind = "lag", text = text }) end)
	end
	task.wait(EVERY - RECORD)
end
