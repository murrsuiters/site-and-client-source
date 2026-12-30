-- The admin panel's FPS reports: each player's client (tools/client-scripts/fps-report) sends what its frames were like every 30 s;
-- this checks the numbers and prints one line per report, "[fpsreport] {json}", which the host's server pool passes on to the site
-- (gameserver/server-pool.mjs, server.mjs, website/src/fpslog.js). At most one report per player every 20 s is kept.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local HttpService = game:GetService("HttpService")

local remote = ReplicatedStorage:FindFirstChild("ReggieFpsReport")
if not remote then
	remote = Instance.new("RemoteEvent")
	remote.Name = "ReggieFpsReport"
	remote.Parent = ReplicatedStorage
end

local last: { [Player]: number } = {}
local lastLow = -1000
Players.PlayerRemoving:Connect(function(p) last[p] = nil end)
local lastLag: { [Player]: number } = {}
Players.PlayerRemoving:Connect(function(p) lastLag[p] = nil end)

local function num(v: any, lo: number, hi: number, digits: number?): number?
	if type(v) ~= "number" or v ~= v then return nil end
	v = math.clamp(v, lo, hi)
	local m = 10 ^ (digits or 0)
	return math.floor(v * m + 0.5) / m
end

-- A player who can't move (the client's stuck report, tools/client-scripts/fps-report): what their game says holds the character, and
-- what the server has for it, in the host log as "[stuck] ...". At most one a minute for each player.
local lastStuck: { [Player]: number } = {}
Players.PlayerRemoving:Connect(function(p) lastStuck[p] = nil end)
local function text(v: any, max: number): string
	if type(v) == "string" then return string.sub(string.gsub(v, "[%c]", " "), 1, max) end
	if type(v) == "number" then return string.format("%.2f", v) end
	return tostring(v)
end
local function stuck(player: Player, r: { [string]: any })
	local now = os.clock()
	if lastStuck[player] and now - lastStuck[player] < 55 then return end
	lastStuck[player] = now
	local char = player.Character
	local root = char and char:FindFirstChild("HumanoidRootPart")
	local hum = char and char:FindFirstChildOfClass("Humanoid")
	local server = "no character"
	if root and root:IsA("BasePart") then
		local theirs = typeof(r.pos) == "Vector3" and string.format("%.1f studs from the client's", (root.Position - r.pos).Magnitude) or "?"
		server = string.format("root anchored=%s, %s, same character=%s, same root=%s, walk=%s, platform=%s, seat=%s, owner=%s",
			tostring(root.Anchored), theirs, tostring(r.char == char), tostring(r.root == root),
			hum and text(hum.WalkSpeed, 10) or "?", hum and tostring(hum.PlatformStand) or "?", hum and hum.SeatPart and hum.SeatPart:GetFullName() or "none",
			(function()
				local ok, owner = pcall(function() return root:GetNetworkOwner() end)
				return ok and (owner and owner.Name or "server") or "?"
			end)())
	end
	-- The server has the character free (its root not anchored, a real WalkSpeed, no seat) and the report is about this very character:
	-- the client is told so and lets go of what only it held (tools/client-scripts/fps-report: "unstick"; it answers "unstuck").
	local tell = root and root:IsA("BasePart") and hum and r.char == char and r.root == root and not root.Anchored and hum.WalkSpeed > 0 and not hum.SeatPart
	print(string.format("[stuck] %s (%s): client: state=%s walk=%s platform=%s sit=%s hip=%s health=%s vel=%s anchored=[%s] joints out=[%s] movers=[%s] assembly=%s ground=%s camera=%s parent=%s anchorButton=%s | server: %s",
		player.Name, r.touch == true and "touch" or "desktop", text(r.state, 30), text(r.walk, 10), text(r.platform, 6), text(r.sit, 6), text(r.hip, 10),
		text(r.health, 10), text(r.vel, 10), text(r.anchored, 400), text(r.outside, 400), text(r.movers, 300), text(r.assembly, 120),
		text(r.ground, 120), text(r.camera, 120), text(r.parent, 80), text(r.anchorButton, 20), server)
		.. (r.freecam == true and " | freecam on" or "") .. (tell and " | told the client to let go" or ""))
	if tell then remote:FireClient(player, { kind = "unstick", root = root, walk = hum.WalkSpeed, jump = hum.JumpPower }) end
end

remote.OnServerEvent:Connect(function(player, r)
	if typeof(r) ~= "table" then return end
	if r.kind == "stuck" then
		pcall(stuck, player, r)
		return
	end
	if r.kind == "unstuck" then
		print(string.format("[stuck] %s: let go on their side (%s)", player.Name, text(r.fixed, 40)))
		return
	end
	-- The lag report (tools/client-scripts/lag-report, every 3 minutes): "[lagreport] {json}" for the host to pass on; the site keeps
	-- the newest one of each player. At most one every 2 minutes per player, 16,000 characters.
	if r.kind == "lag" then
		local now = os.clock()
		if lastLag[player] and now - lastLag[player] < 120 then return end
		if type(r.text) ~= "string" then return end
		lastLag[player] = now
		local clean = string.sub(string.gsub(r.text, "[%z\1-\8\11-\31\127]", " "), 1, 16000)
		local ok, line = pcall(HttpService.JSONEncode, HttpService, { uid = player.UserId, name = player.Name, at = os.time() * 1000, text = clean })
		if ok then print("[lagreport] " .. line) end
		return
	end
	local now = os.clock()
	if last[player] and now - last[player] < 20 then return end
	last[player] = now
	local fps = num(r.fps, 0, 1000, 1)
	if not fps then return end
	local entry = {
		at = os.time() * 1000,
		uid = player.UserId,
		fps = fps,
		low = num(r.low, 0, 1000, 1),
		worst = num(r.worst, 0, 600000),
		spikes = num(r.spikes, 0, 100000),
		frame = num(r.frame, 0, 100000, 1),
		cpu = num(r.cpu, 0, 10000, 1),
		gpu = num(r.gpu, 0, 10000, 1),
		beat = num(r.beat, 0, 10000, 1),
		phys = num(r.phys, 0, 10000, 1),
		draws = num(r.draws, 0, 10000000),
		tris = num(r.tris, 0, 1000000000),
		mem = num(r.mem, 0, 100000),
		touch = r.touch == true,
		vw = num(r.vw, 0, 20000),
		vh = num(r.vh, 0, 20000),
		quality = num(r.quality, 0, 21),
		perf = type(r.perf) == "string" and string.sub(r.perf, 1, 60) or "",
		auto = type(r.auto) == "string" and string.sub(string.gsub(r.auto, "[^a-z0-9,]", ""), 1, 60) or "",
		players = num(r.players, 0, 1000),
		near = num(r.near, 0, 1000),
		secs = num(r.secs, 0, 3600),
		hn = num(r.hn, 0, 100000),
		hs = num(r.hs, 0, 100000),
		hp = num(r.hp, 0, 100000),
		hr = num(r.hr, 0, 100000),
		hl = num(r.hl, 0, 100000),
		hw = num(r.hw, 0, 100000),
		hgap = num(r.hgap, 0, 3600, 2),
		hreg = num(r.hreg, 0, 100),
	}
	-- A low frame rate: which morphs everyone wears (the Models in each character), in the host log as "[lowfps] ...", so a morph that
	-- drags the frame rate down can be found. (At most one line a minute for the whole server.)
	if fps < 25 and now - lastLow > 60 then
		lastLow = now
		local parts = {}
		for _, p in ipairs(Players:GetPlayers()) do
			local names = {}
			for _, c in ipairs(p.Character and p.Character:GetChildren() or {}) do
				if c:IsA("Model") then table.insert(names, c.Name) end
			end
			if #names > 0 then table.insert(parts, p.Name .. ": " .. table.concat(names, " | ")) end
		end
		print("[lowfps] " .. player.Name .. " " .. fps .. " fps (" .. tostring(entry.players) .. " players, " .. tostring(entry.near) .. " near, " .. tostring(entry.draws) .. " draws, " .. tostring(entry.tris) .. " tris, " .. (entry.touch and "touch" or "desktop") .. ") worn: " .. string.sub(table.concat(parts, "; "), 1, 1500))
	end
	local ok, line = pcall(HttpService.JSONEncode, HttpService, entry)
	if ok then print("[fpsreport] " .. line) end
end)
