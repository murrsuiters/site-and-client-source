--LOCALANIMPLAYERv2 (reggie rewrite: Roblox's own animator for other characters, a fast Lua player for your own)
-- One copy runs on every client for every animated character (AnimationHandlerWorkspace clones it into each PlayerGui).
--
-- Other characters and bots: the KeyframeSequence is registered once per client (KeyframeSequenceProvider, cached in
-- _G.ReggieAnimCache) and played as an AnimationTrack at Action4 priority on that character's Animator. The engine
-- poses the joints in native code; nothing runs in Lua per joint per frame. The track is local to this client: these
-- characters are not ours, so it is not sent anywhere.
--
-- Your own character, and any animation whose pose tree does not match the rig's Motor6Ds (the engine matches poses
-- by parent and child part; the old player matched them by name only): the Lua player, with each joint's poses sorted
-- once and walked with a cursor. A track on your own character would be sent to the others with a rbxtemp id that
-- only this client knows (on theirs the same number is some other animation).
local Snapping = false
local Interpolate = true
local RunService = game:GetService("RunService")
local v0 = game:GetService("Players").LocalPlayer

-- 1. Setup Container
repeat RunService.Stepped:Wait() until script.Parent == v0.PlayerGui
local container = Instance.new("StringValue")
script.Parent = container

local v2 = script.Animation.Value
if not v2 then return end

script.Animation.Value.Parent = Instance.new("StringValue")
script.Animation.Value = Instance.new("StringValue")

local v5 = v0.Character
local v6 = script.Rig.Value
local v7 = script.Origin.Value

-- 2. Force Stop Previous Scripts
while v7:FindFirstChild("AnimationPlayer") do
	local old = v7.AnimationPlayer
	old.Name = "OLD_ANIM"
	old.Parent = nil
end
RunService.Stepped:Wait()

if not v6 then
	if v7 and v7:FindFirstChild("StopAnimationControl") then
		v7.StopAnimationControl.ConfirmDestruction:FireServer()
	end
	return
end

local v8 = (v6 == v5)
local v9 = {
	[1]={ob=v5:WaitForChild("Humanoid").Animator, origin=v5:WaitForChild("Humanoid")},
	[2]={ob=v5:WaitForChild("Animate"), origin=v5}
}

function animator(v24)
	if v8 then
		if v9[2].ob then v9[2].ob.Disabled = not v24 end
		if not v24 then
			for _, track in pairs(v9[1].origin:GetPlayingAnimationTracks()) do track:Stop() end
		end
	end
end

local v10 = require(script:WaitForChild("EasingStyles"))

function repairedCFrame(v25)
	local v26, v27, v28, v29, v30, v31, v32, v33, v34, v35, v36, v37 = v25:components()
	local v38, v39, v40 = (v34 * v35) - (v32 * v37), (v29 * v37) - (v31 * v35), (v31 * v32) - (v29 * v34)
	local v41, v42, v43 = (v32 * v40) - (v39 * v35), (v38 * v35) - (v40 * v29), (v29 * v39) - (v38 * v32)
	local v44, v45, v46 = ((v29 ^ 2) + (v32 ^ 2) + (v35 ^ 2)) ^ 0.5, ((v38 ^ 2) + (v39 ^ 2) + (v40 ^ 2)) ^ 0.5, ((v41 ^ 2) + (v42 ^ 2) + (v43 ^ 2)) ^ 0.5
	return CFrame.new(v26, v27, v28, v29 / v44, v38 / v45, v41 / v46, v32 / v44, v39 / v45, v42 / v46, v35 / v44, v40 / v45, v43 / v46)
end

local partList = {}
local partListByName = {}
local keyframeList = {}
local loopAnimation = v2.Loop
local animationLength = 0
local rigLinks = {} -- "Part0>Part1" of every Motor6D in the rig

function loadRig(v51)
	local motors = {}
	local function findMotors(v93)
		if v93:IsA("Motor6D") or v93:IsA("Motor") then table.insert(motors, v93) end
		for _, child in pairs(v93:GetChildren()) do findMotors(child) end
	end
	findMotors(v51.Parent)
	for _, m in ipairs(motors) do
		if m:IsA("Motor6D") and m.Part0 and m.Part1 then rigLinks[m.Part0.Name .. ">" .. m.Part1.Name] = true end
	end

	local processed = {}
	local function build(item)
		processed[item.Name] = true
		local data = {Item = item, Name = item.Name, Motor6D = nil, OriginC1 = CFrame.new()}
		partList[item] = data
		partListByName[item.Name] = data

		for _, m in pairs(motors) do
			local child = (m.Part0 == item and m.Part1) or (m.Part1 == item and m.Part0)
			if child and not processed[child.Name] and child.Name ~= "ProxyPart" then
				local cData = build(child)
				cData.Motor6D = m
				-- POSE FIX: Reset the motor to neutral before capturing OriginC1
				m.CurrentAngle = 0
				m.DesiredAngle = 0
				cData.OriginC1 = repairedCFrame(m.C1)
				m.C1 = cData.OriginC1
			end
		end
		return data
	end
	build(v51)
end

-- ---- the Lua player (your own character; animations the engine can't match to the rig) ----

function loadKeyframes(kfSeq)
	animationLength = 0
	for _, kf in pairs(kfSeq:GetChildren()) do
		if kf:IsA("Keyframe") then
			if kf.Time > animationLength then animationLength = kf.Time end
			local data = keyframeList[kf.Time] or {Time = kf.Time, Poses = {}}
			keyframeList[kf.Time] = data
			local function parse(p)
				for _, pose in pairs(p:GetChildren()) do
					if pose:IsA("Pose") then
						local joint = partListByName[pose.Name]
						if joint and pose.Weight > 0 then
							data.Poses[joint.Item] = {
								Time = kf.Time,
								CFrame = joint.OriginC1 * pose.CFrame:inverse() * joint.OriginC1:inverse(),
								EasingStyle = pose.EasingStyle,
								EasingDirection = pose.EasingDirection
							}
						end
						parse(pose)
					end
				end
			end
			parse(kf)
		end
	end
	loopAnimation = kfSeq.Loop
end

-- Each joint's poses sorted by time once; a cursor walks them. (The old lookup copied and sorted every keyframe twice
-- for every joint on every frame.)
function prepPoses()
	for item, data in pairs(partList) do
		local list = {}
		for _, kf in pairs(keyframeList) do
			local p = kf.Poses[item]
			if p then list[#list + 1] = p end
		end
		table.sort(list, function(a, b) return a.Time < b.Time end)
		for _, p in ipairs(list) do
			p.Style = p.EasingStyle.Name
			p.Dir = p.EasingDirection.Name
			p.Inv = p.CFrame:inverse()
			p.Held = repairedCFrame(p.CFrame * data.OriginC1)
		end
		data.Poses = list
		data.Cursor = 1
	end
end

-- The joint's C1 at time t, and a key that stays the same while the joint holds still (nil while it moves).
function getMotorC1(v64, t)
	if t > animationLength then t = animationLength end
	local list = v64.Poses
	local n = list and #list or 0
	if n == 0 then return v64.OriginC1, "origin" end
	local i = v64.Cursor or 1
	if i > n or list[i].Time > t then i = 1 end
	while i < n and list[i + 1].Time <= t do i = i + 1 end
	v64.Cursor = i
	local prev = list[i]
	if prev.Time > t then return v64.OriginC1, "origin" end
	local nxt = list[i + 1]
	if Interpolate and nxt and (prev.CFrame ~= nxt.CFrame) and (t ~= prev.Time) then
		local alpha = (t - prev.Time) / (nxt.Time - prev.Time)
		alpha = v10.GetEasing(prev.Style, prev.Dir, 1 - alpha)
		local lerp = prev.Inv:lerp(nxt.Inv, alpha):inverse()
		return repairedCFrame(lerp * v64.OriginC1), nil
	end
	return prev.Held, prev
end

-- ---- Roblox's animator (other characters and bots) ----

local KSP = game:GetService("KeyframeSequenceProvider")
local cache = _G.ReggieAnimCache
if type(cache) ~= "table" then cache = {}; _G.ReggieAnimCache = cache end

-- What the engine needs to play this sequence: its rbxtemp id (registered once per client), the parent>child pose
-- links (each must be a Motor6D of the rig), and its length.
local function nativeEntry(seq)
	local key = seq.Name .. "|" .. #seq:GetChildren() .. "|" .. #seq:GetDescendants() .. "|" .. tostring(seq.Loop)
	local entry = cache[key]
	if entry then return entry end
	entry = {ok = false, links = {}, length = 0}
	cache[key] = entry
	local flat = false
	for _, kf in ipairs(seq:GetChildren()) do
		if kf:IsA("Keyframe") then
			if kf.Time > entry.length then entry.length = kf.Time end
			for _, top in ipairs(kf:GetChildren()) do
				if top:IsA("Pose") then
					if top.Name ~= "HumanoidRootPart" then flat = true end
					local function walk(p)
						for _, c in ipairs(p:GetChildren()) do
							if c:IsA("Pose") then
								entry.links[p.Name .. ">" .. c.Name] = true
								walk(c)
							end
						end
					end
					walk(top)
				end
			end
		end
	end
	if flat then return entry end
	local okReg, id = pcall(function() return KSP:RegisterKeyframeSequence(seq) end)
	if okReg and type(id) == "string" and id ~= "" then
		entry.id = id
		entry.ok = true
	end
	return entry
end

local track, trackAnim = nil, nil
local function playNative()
	if v8 then return false end
	local hum = v6:FindFirstChildOfClass("Humanoid")
	if not hum then return false end
	local entry = nativeEntry(v2)
	if not entry.ok then return false end
	for link in pairs(entry.links) do
		if not rigLinks[link] then return false end
	end
	local ok = pcall(function()
		local an = hum:FindFirstChildOfClass("Animator")
		if not an then
			an = Instance.new("Animator")
			an.Parent = hum
		end
		-- a track this script's earlier copy left playing on this character
		for _, t in ipairs(an:GetPlayingAnimationTracks()) do
			if t.Animation and t.Animation.Name == "ReggieAnim" then t:Stop(0) end
		end
		trackAnim = Instance.new("Animation")
		trackAnim.Name = "ReggieAnim"
		trackAnim.AnimationId = entry.id
		track = an:LoadAnimation(trackAnim)
		local okPri = pcall(function() track.Priority = Enum.AnimationPriority.Action4 end)
		if not okPri then track.Priority = Enum.AnimationPriority.Action end
		track.Looped = v2.Loop
		track:Play(0, 1, v7.Speed.Value)
	end)
	if not ok then
		if track then pcall(function() track:Stop(0); track:Destroy() end) end
		track = nil
		return false
	end
	animationLength = entry.length
	loopAnimation = v2.Loop
	return true
end

-- 3. Execution
loadRig(v6:WaitForChild("HumanoidRootPart"))

local v12 = 0
local v14 = v7.Speed
local v15, v16 = false, false
local v19 = nil

animator(false)

local function playSound()
	if (v6:FindFirstChild("HumanoidRootPart") and v2:FindFirstChild("SoundUse")) then
		local v209 = {};
		for v210, v211 in pairs(v6.HumanoidRootPart.Sex:GetChildren()) do
			if (v211.Name == v2.SoundUse.Value) then
				v209[#v209 + 1] = v211;
			end
		end
		if (#v209 > 0) then
			local v213 = v209[math.random(1, #v209)];
			local c1 = game.ReplicatedStorage.SexSound;
			c1:FireServer(v213.Name, v6)
			v17 = v213;
			v16 = false;
		end
	end
end

if playNative() then
	local lastPos = 0
	v14.Changed:Connect(function()
		if track then pcall(function() track:AdjustSpeed(v14.Value) end) end
	end)
	v19 = RunService.Stepped:Connect(function()
		if not track then return end
		local pos = track.TimePosition
		if loopAnimation then
			if pos + 1e-3 < lastPos then v16 = true end
		elseif (not track.IsPlaying) or pos >= animationLength - 1e-3 then
			v15 = true
		end
		lastPos = pos
		v12 = pos
		if v16 and v12 >= (animationLength / 2) then playSound() end
	end)
else
	loadKeyframes(v2)
	prepPoses()
	-- joints that hold still are not written again (each write moves the part and its welds), except every 0.3 s in
	-- case something else reset them; characters far from the camera are posed 20 or 10 times a second.
	local lastT, sinceRefresh, pending, interval, distAt = -1, 0, 0, 0, 0
	v19 = RunService.Stepped:Connect(function(_, dt)
		if v8 and v9[2].ob and not v9[2].ob.Disabled then v9[2].ob.Disabled = true end

		v12 = v12 + (dt * v14.Value)

		pending = pending + dt
		sinceRefresh = sinceRefresh + dt
		if not v8 then
			distAt = distAt - dt
			if distAt <= 0 then
				distAt = 0.5
				local root = v6:FindFirstChild("HumanoidRootPart")
				local cam = workspace.CurrentCamera
				local dist = (root and cam) and (root.Position - cam.CFrame.Position).Magnitude or 0
				interval = (dist > 250 and 0.1) or (dist > 120 and 0.05) or 0
			end
		end
		local refresh = sinceRefresh >= 0.3
		if pending >= interval and (v12 ~= lastT or refresh) then
			pending = 0
			lastT = v12
			if refresh then sinceRefresh = 0 end
			for _, data in pairs(partList) do
				local motor = data.Motor6D
				if motor then
					local cf, key = getMotorC1(data, v12)
					if key == nil or key ~= data.LastKey or refresh then motor.C1 = cf end
					data.LastKey = key
				end
			end
		end

		if v12 >= animationLength then
			if not loopAnimation then v15 = true else v12 = 0; v16 = true end
		elseif v12 >= (animationLength / 2) and v16 then
			playSound()
		end
	end)
end

v7.StopAnimation.OnClientEvent:Connect(function() v15 = true end)
v7.ChangeSpeed.OnClientEvent:Connect(function(s) v14.Value = math.clamp(tonumber(s) or 1, 0, 8) end)

-- 4. Clean Termination
repeat RunService.Stepped:Wait() until v15 or not v7 or not v7.Parent

if v19 then v19:Disconnect() end
if track then
	pcall(function() track:Stop(0); track:Destroy() end)
	track = nil
end
if trackAnim then trackAnim:Destroy() end

-- MANDATORY: Reset character to neutral so the NEXT script starts with a clean rig
for _, data in pairs(partList) do
	if data.Motor6D then
		data.Motor6D.CurrentAngle = 0
		data.Motor6D.DesiredAngle = 0
		data.Motor6D.C1 = data.OriginC1
	end
end

if v8 then animator(true) end
if v7 and v7:FindFirstChild("StopAnimationControl") then
	v7.StopAnimationControl.ConfirmDestruction:FireServer()
end

if script.Parent then script.Parent:Destroy() else script:Destroy() end
