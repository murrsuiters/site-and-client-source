-- Animates the OTHER players' characters on this client with the stock R6
-- animations. Real servers replicate each player's playing AnimationTracks;
-- this server relays physics and joint angles only, and Animator poses do
-- not travel as joint angles. So every client picks the animation for a
-- remote character from how it moves (relayed root position): idle, walk
-- (speed-scaled), jump, fall, climb, plus the tool-hold pose when it holds
-- a Tool. Played locally on that character's Animator; nothing replicates.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer

local IDS = {
	idle = "rbxassetid://180435571",
	walk = "rbxassetid://180426354",
	jump = "rbxassetid://14464997074",
	fall = "rbxassetid://14464364913",
	climb = "rbxassetid://14464300575",
	toolnone = "rbxassetid://182393478",
}
local rigs = {}

local function setup(character)
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	local root = character:FindFirstChild("HumanoidRootPart")
	if not humanoid or not root then return end
	local animator = humanoid:FindFirstChildOfClass("Animator")
	if not animator then
		animator = Instance.new("Animator")
		animator.Parent = humanoid
	end
	local tracks = {}
	for name, id in pairs(IDS) do
		local animation = Instance.new("Animation")
		animation.AnimationId = id
		local ok, track = pcall(function() return animator:LoadAnimation(animation) end)
		if ok and track then
			track.Looped = name ~= "jump"
			if name == "toolnone" then track.Priority = Enum.AnimationPriority.Action end
			tracks[name] = track
		end
	end
	rigs[character] = { tracks = tracks, root = root, last = root.Position, speed = 0, vy = 0, airborne = 0 }
end

local function play(rig, name, speed)
	if rig.current ~= name then
		local old = rig.current and rig.tracks[rig.current]
		if old then old:Stop(0.2) end
		local track = rig.tracks[name]
		if track then track:Play(0.2) end
		rig.current = name
	end
	local track = rig.tracks[name]
	if track and speed then track:AdjustSpeed(speed) end
end

RunService.Heartbeat:Connect(function(dt)
	for _, player in ipairs(Players:GetPlayers()) do
		local character = player ~= me and player.Character
		if character and not rigs[character] then setup(character) end
	end
	for character, rig in pairs(rigs) do
		if not character.Parent or not rig.root.Parent then
			for _, track in pairs(rig.tracks) do track:Stop(0) end
			rigs[character] = nil
		else
			local position = rig.root.Position
			local delta = (position - rig.last) / math.max(dt, 1 / 240)
			rig.last = position
			-- Smooth: relayed positions arrive in steps, not every frame.
			local horizontal = Vector3.new(delta.X, 0, delta.Z).Magnitude
			rig.speed = rig.speed + (horizontal - rig.speed) * math.min(1, dt * 8)
			rig.vy = rig.vy + (delta.Y - rig.vy) * math.min(1, dt * 8)
			if rig.vy > 4 then
				play(rig, rig.speed < 2 and math.abs(rig.vy) < 9 and rig.current == "climb" and "climb" or "jump")
			elseif rig.vy < -6 then
				play(rig, "fall")
			elseif rig.speed > 1 then
				play(rig, "walk", math.clamp(rig.speed / 14.5, 0.3, 2))
			else
				play(rig, "idle")
			end
			local holding = character:FindFirstChildOfClass("Tool") ~= nil
			local tool = rig.tracks.toolnone
			if tool then
				if holding and not tool.IsPlaying then tool:Play(0.1) elseif not holding and tool.IsPlaying then tool:Stop(0.1) end
			end
		end
	end
end)
