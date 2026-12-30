-- GOATED(ECH)'s cum, drawn by this client (in place of the game's StarterPlayerScripts.CumClient, which is switched off here):
--   * The drops land on other characters too. The game's module looked only for parts that collide, and a character's limbs and morph
--     pieces don't, so every shot went through the person in front and landed on the floor. Each step now also looks for the visible parts of
--     every other character (players and bots) and sticks to the nearer hit, following that body part as it moves.
--   * Precum: the switch "Precum: OFF / ON" at the top of the Animations panel (where the Threesome button was). With it on, a small
--     see-through drop builds up at your tip, hangs, then falls like a tear and spreads into a small puddle where it lands, for everyone to see: each client draws them for every player who has it on
--     (the Player attribute ReggiePrecum, set by tools/server-scripts/precum), so the server sends nothing for them.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local TweenService = game:GetService("TweenService")

local me = Players.LocalPlayer
local remote = ReplicatedStorage:WaitForChild("CumEvent", 120)
local module = ReplicatedStorage:WaitForChild("CumModule", 120)
local template = module and module:WaitForChild("cumshot", 60)
if not (remote and template) then return end

-- The game's own receiver off (this script handles the same event).
task.spawn(function()
	local scripts = me:WaitForChild("PlayerScripts", 60)
	local own = scripts and scripts:WaitForChild("CumClient", 60)
	if own then (own :: any).Disabled = true end
end)

local GRAVITY = 60
local shots = {}

-- Every other character near the shot (players' and bots', anything with a Humanoid among the Workspace's children), their visible parts.
local function bodiesNear(origin: Vector3, ignore: { Instance }): { Instance }
	local skip = {}
	for _, i in ipairs(ignore) do skip[i] = true end
	local parts = {}
	for _, model in ipairs(workspace:GetChildren()) do
		if model:IsA("Model") and not skip[model] and model:FindFirstChildOfClass("Humanoid") then
			local root = model:FindFirstChild("HumanoidRootPart")
			if root and (root :: BasePart).Position and ((root :: BasePart).Position - origin).Magnitude < 60 then
				for _, d in ipairs(model:GetDescendants()) do
					if d:IsA("BasePart") and d.Name ~= "HumanoidRootPart" and d.Transparency < 0.9 then table.insert(parts, d) end
				end
			end
		end
	end
	return parts
end

local function newShot(cframe: CFrame, vel: Vector3, ignore: { Instance }, settings: any, transparency: number?)
	local cum = template:Clone()
	local size, life = 0.05, 20
	local color, material = Color3.fromRGB(255, 255, 255), Enum.Material.Plastic
	if type(settings) == "table" then
		if type(settings.Size) == "number" then size = math.clamp(settings.Size, 0.005, 0.3) end
		if type(settings.Lifetime) == "number" then life = math.clamp(settings.Lifetime, 0.5, 30) end
		if typeof(settings.Color) == "Color3" then color = settings.Color end
		if typeof(settings.Material) == "EnumItem" then material = settings.Material end
	end
	cum:ScaleTo(size)
	local sphere = cum:FindFirstChild("Sphere")
	if not sphere then cum:Destroy() return end
	sphere.CFrame = cframe * CFrame.Angles(math.rad(90), 0, 0)
	sphere.Anchored, sphere.CanCollide, sphere.CanQuery, sphere.CanTouch, sphere.Massless = true, false, false, false, true
	for _, d in ipairs(cum:GetDescendants()) do
		if d:IsA("BasePart") then d.Color = color d.Material = material end
	end
	local points, t0 = {}, 0
	for i = 1, 8 do
		local bone = sphere:FindFirstChild("Bone.00" .. i, true)
		if bone then
			table.insert(points, { bone, 0, t0, bone.WorldPosition, vel, false })
			t0 += i % 2 == 0 and 1 / 60 or 0
			vel *= 0.95
			bone.Position = Vector3.zero
		end
	end
	local main = sphere:FindFirstChild("Bone")
	if main then
		table.insert(points, { main, 0, t0, main.WorldPosition, vel, false })
		main.Position = Vector3.zero
	end
	cum.Parent = workspace
	sphere.Transparency = transparency or 0

	local world = RaycastParams.new()
	world.FilterType = Enum.RaycastFilterType.Exclude
	world.RespectCanCollide = true
	world.FilterDescendantsInstances = ignore
	local bodies = RaycastParams.new()
	bodies.FilterType = Enum.RaycastFilterType.Include
	bodies.RespectCanCollide = false
	bodies.FilterDescendantsInstances = bodiesNear(cframe.Position, ignore)
	table.insert(shots, { cum = cum, main = sphere, life = life, points = points, world = world, bodies = bodies, fadeTo = transparency or 0 })
end

local function cast(from: Vector3, step: Vector3, shot): RaycastResult?
	local a = workspace:Raycast(from, step, shot.world)
	local b = #shot.bodies.FilterDescendantsInstances > 0 and workspace:Raycast(from, step, shot.bodies) or nil
	if a and b then return (a.Distance <= b.Distance) and a or b end
	return a or b
end

RunService.RenderStepped:Connect(function(dt)
	local keep = {}
	for _, v in ipairs(shots) do
		if v.cum and v.cum.Parent then
			v.life -= dt
			if v.life <= 0 and not v.fading then
				v.fading = true
				TweenService:Create(v.main, TweenInfo.new(4), { Transparency = 1 }):Play()
				task.delay(4, function() if v.cum then v.cum:Destroy() end end)
			end
			local last
			for _, y in ipairs(v.points) do
				if y[2] >= y[3] then
					if not y[6] or not y[6].Parent then
						y[6] = nil
						local newVel = y[5] - Vector3.yAxis * GRAVITY * dt
						local step = (newVel + y[5]) * dt / 2
						y[5] = newVel
						local hit = cast(y[1].WorldPosition, step, v)
						if hit then
							if not v.hit then
								v.hit = hit.Instance
								local weld = Instance.new("WeldConstraint")
								weld.Part0 = v.main
								weld.Part1 = hit.Instance
								weld.Parent = v.main
								v.main.Anchored = false
							end
							y[6] = hit.Instance
							y[1].WorldCFrame = CFrame.new(hit.Position, hit.Position + hit.Normal)
						else
							y[1].WorldPosition += step
						end
					end
				else
					y[2] += dt
				end
				if last then
					y[1].Transform = CFrame.fromOrientation(math.pi / 2, 0, 0)
					y[1].WorldCFrame = CFrame.new(last, y[1].WorldPosition) + (y[1].WorldPosition - last)
				elseif y[1].WorldPosition ~= y[4] then
					y[1].Transform = CFrame.fromOrientation(0, math.pi, 0)
					y[1].WorldCFrame = CFrame.new(y[4], y[1].WorldPosition) + (y[1].WorldPosition - y[4])
				end
				if y[6] then
					if not y[7] then y[7] = y[6].CFrame:ToObjectSpace(y[1].WorldCFrame) end
					y[1].WorldCFrame = y[6].CFrame * y[7]
				end
				y[4] = y[1].WorldPosition
				last = y[4]
			end
			table.insert(keep, v)
		end
	end
	shots = keep
end)

remote.OnClientEvent:Connect(function(origin, vel, ignoreSource, settings)
	if typeof(origin) ~= "CFrame" or typeof(vel) ~= "Vector3" then return end
	local ignore = {}
	if typeof(ignoreSource) == "Instance" then
		ignore = { ignoreSource }
	elseif type(ignoreSource) == "table" then
		ignore = ignoreSource.FilterDescendantsInstances or ignoreSource
	end
	-- (the game's shot leaves at 25 studs a second, which threw it 10 studs and more: about half that reach)
	newShot(origin, vel * 0.55, ignore, settings)
end)

-- ---- precum -------------------------------------------------------------------------------------------------------------------------------
-- The tip: the rod's Particle1 part (where the game's own shot starts), its top, pointing along its up direction.
local function tipOf(character: Model): CFrame?
	local rod = character:FindFirstChild("Rod")
	local particle = rod and rod:FindFirstChild("Particle1", true)
	if not (particle and particle:IsA("BasePart")) then return nil end
	local up = particle.CFrame.UpVector
	local at = (particle.CFrame * CFrame.new(0, particle.Size.Y / 2, 0)).Position
	return CFrame.new(at, at + up)
end

-- Each player with it on: a drop builds up at the tip (a small see-through bead that slowly grows and sags under its own weight), wobbles a
-- moment, then lets go and drips down (the same falling, sticking drop as a shot, small and slow); a while later the next one starts.
local drops: { [Player]: any } = {}
local function clearDrop(p: Player)
	local d = drops[p]
	if d and d.part then d.part:Destroy() end
	drops[p] = nil
end
local tear -- (set below)
local function newBead(): Part
	local bead = Instance.new("Part")
	bead.Name = "ReggiePrecumBead"
	bead.Shape = Enum.PartType.Ball
	bead.Material = Enum.Material.Glass
	bead.Color = Color3.fromRGB(245, 245, 250)
	bead.Transparency = 0.4
	bead.Anchored, bead.CanCollide, bead.CanQuery, bead.CanTouch, bead.CastShadow = true, false, false, false, false
	bead.Size = Vector3.new(0.02, 0.02, 0.02)
	bead.Parent = workspace
	return bead
end
-- A falling tear: a round body with a narrower tip above it (two stretched balls), pulled by gravity. Where it lands (the ground, or a
-- body part it then stays stuck to) it spreads into a thin, see-through puddle that lingers and fades.
local TEAR_COLOR = Color3.fromRGB(245, 245, 250)
local puddles = {} -- oldest first; a few at most
local function ball(size: Vector3): Part
	local b = newBead()
	b.Size = size
	return b
end
local function puddle(at: Vector3, normal: Vector3, onto: BasePart?, r: number)
	local disc = Instance.new("Part")
	disc.Name = "ReggiePrecumPuddle"
	disc.Shape = Enum.PartType.Cylinder
	disc.Material = Enum.Material.Glass
	disc.Color = TEAR_COLOR
	disc.Transparency = 0.35
	disc.CanCollide, disc.CanQuery, disc.CanTouch, disc.CastShadow = false, false, false, false
	disc.Anchored = true
	local side = math.abs(normal.Y) < 0.95 and Vector3.yAxis or Vector3.xAxis
	local frame = CFrame.fromMatrix(at + normal * 0.012, normal, normal:Cross(side).Unit)
	disc.Size = Vector3.new(0.02, 0.02, 0.02)
	disc.CFrame = frame
	disc.Parent = workspace
	if onto then
		disc.Anchored = false
		disc.Massless = true
		local weld = Instance.new("WeldConstraint")
		weld.Part0, weld.Part1 = disc, onto
		weld.Parent = disc
	end
	local wide = r * (onto and 3 or 5.5) * (0.85 + math.random() * 0.3)
	TweenService:Create(disc, TweenInfo.new(0.35, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), { Size = Vector3.new(0.02, wide, wide * (0.85 + math.random() * 0.3)) }):Play()
	if not onto then disc.CFrame = frame end
	table.insert(puddles, disc)
	while #puddles > 12 do
		local old = table.remove(puddles, 1)
		if old then old:Destroy() end
	end
	task.delay(10, function()
		if disc.Parent then
			TweenService:Create(disc, TweenInfo.new(4), { Transparency = 1 }):Play()
			task.delay(4, function() disc:Destroy() end)
		end
	end)
end
tear = function(from: Vector3, r: number, character: Model)
	local body = ball(Vector3.new(r * 1.8, r * 2.1, r * 1.8))
	local tipBall = ball(Vector3.new(r * 0.9, r * 1.6, r * 0.9))
	local world = RaycastParams.new()
	world.FilterType = Enum.RaycastFilterType.Exclude
	world.RespectCanCollide = true
	world.FilterDescendantsInstances = { character }
	local bodies = RaycastParams.new()
	bodies.FilterType = Enum.RaycastFilterType.Include
	bodies.RespectCanCollide = false
	bodies.FilterDescendantsInstances = bodiesNear(from, { character })
	local shot = { world = world, bodies = bodies }
	local pos, vel, born = from, Vector3.new(0, -0.5, 0), os.clock()
	local conn
	conn = RunService.RenderStepped:Connect(function(dt)
		vel -= Vector3.yAxis * 35 * dt
		local step = vel * dt
		local hit = cast(pos, step + step.Unit * r, shot)
		if hit or os.clock() - born > 4 then
			conn:Disconnect()
			body:Destroy()
			tipBall:Destroy()
			if hit then
				-- on someone (a part of a model with a Humanoid): stuck to that part; anything else: lying where it landed
				local model = hit.Instance:FindFirstAncestorWhichIsA("Model")
				local onBody = model ~= nil and model:FindFirstChildOfClass("Humanoid") ~= nil
				puddle(hit.Position, hit.Normal, onBody and hit.Instance or nil, r)
			end
			return
		end
		pos += step
		-- longer as it speeds up, the narrow end trailing above
		local stretch = 1 + math.min(-vel.Y / 25, 0.8)
		body.Size = Vector3.new(r * 1.8 / math.sqrt(stretch), r * 2.1 * stretch, r * 1.8 / math.sqrt(stretch))
		body.CFrame = CFrame.new(pos)
		tipBall.Size = Vector3.new(r * 0.9 / math.sqrt(stretch), r * 1.6 * stretch, r * 0.9 / math.sqrt(stretch))
		tipBall.CFrame = CFrame.new(pos + Vector3.yAxis * r * 1.15 * stretch)
	end)
end

RunService.RenderStepped:Connect(function()
	local now = os.clock()
	local camera = workspace.CurrentCamera
	for _, p in ipairs(Players:GetPlayers()) do
		local character = p.Character
		local tip = character and p:GetAttribute("ReggiePrecum") == true and tipOf(character) or nil
		if not tip or not camera or (tip.Position - camera.CFrame.Position).Magnitude > 120 then
			clearDrop(p)
		else
			local d = drops[p]
			if not d then
				d = { start = now + 0.5 + math.random() * 2, grow = 1.6 + math.random() * 1.6, size = 0.07 + math.random() * 0.04 }
				drops[p] = d
			end
			if now >= d.start then
				d.part = d.part or newBead()
				local t = math.clamp((now - d.start) / d.grow, 0, 1)
				local held = now - d.start - d.grow
				local r = d.size * (0.25 + 0.75 * (1 - (1 - t) ^ 2)) -- (fast at first, slower as it fills)
				-- hanging: a little past the tip, sagging down; it stretches as it gets ready to fall
				local stretch = held > 0 and 1 + math.min(held / 0.35, 1) * 0.6 or 1 + 0.15 * t
				local wobble = held > 0 and math.sin(held * 30) * 0.06 or 0
				local center = tip.Position + tip.LookVector * r * 0.4 - Vector3.yAxis * r * (0.5 + 0.5 * stretch)
				d.part.Size = Vector3.new(r * (2 - 0.3 * (stretch - 1) + wobble), r * 2 * stretch, r * (2 - 0.3 * (stretch - 1) - wobble))
				d.part.CFrame = CFrame.new(center)
				if held >= 0.35 then
					-- it lets go: a tear-shaped drop falls and makes a puddle where it lands
					d.part:Destroy()
					drops[p] = { start = now + 1.5 + math.random() * 4.5, grow = 1.6 + math.random() * 1.6, size = 0.07 + math.random() * 0.04 }
					tear(center, r, character)
				end
			end
		end
	end
end)
Players.PlayerRemoving:Connect(clearDrop)

-- The switch, at the top right of the Animations panel, styled like its Anchor button.
task.spawn(function()
	local menu = me:WaitForChild("PlayerGui"):WaitForChild("Menu", 240)
	local panel = menu and menu:WaitForChild("Animation", 60)
	local set = ReplicatedStorage:WaitForChild("ReggiePrecum", 240)
	if not (panel and set) or panel:FindFirstChild("PrecumButton") then return end
	local template = panel:WaitForChild("AnchorButton", 20) or panel:FindFirstChildWhichIsA("TextButton")
	local button
	if template then
		button = template:Clone()
		for _, d in ipairs(button:GetDescendants()) do if d:IsA("LuaSourceContainer") then d:Destroy() end end
	else
		button = Instance.new("TextButton")
		button.BackgroundColor3 = Color3.new(0, 0, 0)
		button.BackgroundTransparency = 0.6
		button.Font = Enum.Font.GothamBold
	end
	button.Name = "PrecumButton"
	button.AnchorPoint = Vector2.zero
	button.Position = UDim2.new(0.715, 0, 0.008, 0)
	button.Size = UDim2.new(0.275, 0, 0.08, 0)
	button.TextScaled = false
	button.TextSize = 10
	button.TextTruncate = Enum.TextTruncate.None
	button.ZIndex = math.max(button.ZIndex, 5)
	button.Parent = panel
	local function paint()
		local on = me:GetAttribute("ReggiePrecum") == true
		button.Text = on and "Precum: ON" or "Precum: OFF"
		button.TextColor3 = on and Color3.fromRGB(255, 160, 220) or Color3.fromRGB(230, 230, 230)
	end
	paint()
	me:GetAttributeChangedSignal("ReggiePrecum"):Connect(paint)
	button.Activated:Connect(function() set:FireServer(me:GetAttribute("ReggiePrecum") ~= true) end)
end)
