-- Players (and their animation bots) more than HIDE studs from this player are hidden on this client only: their parts and
-- decals get LocalTransparencyModifier 1, their name tags, particles, lights and trails are switched off. They come back
-- within SHOW studs. Only drawing is saved (their animations still run), which is most of what a far crowd costs. (2026-12-19)
local Players = game:GetService("Players")

local HIDE = 250 -- studs
local SHOW = 235 -- (a little closer, so someone standing at the edge doesn't flicker)
local CHECK = 0.5 -- seconds between looks

local me = Players.LocalPlayer
local hidden = setmetatable({}, { __mode = "k" }) -- model -> { conn = DescendantAdded connection, off = { instance -> true } }

local SWITCHED = { "BillboardGui", "SurfaceGui", "ParticleEmitter", "Beam", "Trail", "Light", "Fire", "Smoke", "Sparkles", "Highlight" }
local function switchable(d)
	for _, c in ipairs(SWITCHED) do if d:IsA(c) then return true end end
	return false
end

local function hideOne(state, d)
	if d:IsA("BasePart") then
		d.LocalTransparencyModifier = 1
	elseif d:IsA("Decal") then
		pcall(function() d.LocalTransparencyModifier = 1 end)
	elseif switchable(d) then
		local ok, on = pcall(function() return d.Enabled end)
		if ok and on then
			d.Enabled = false
			state.off[d] = true
		end
	end
end

local function hide(model)
	local state = { off = setmetatable({}, { __mode = "k" }) }
	hidden[model] = state
	for _, d in ipairs(model:GetDescendants()) do hideOne(state, d) end
	state.conn = model.DescendantAdded:Connect(function(d) hideOne(state, d) end)
end

local function show(model)
	local state = hidden[model]
	hidden[model] = nil
	if not state then return end
	state.conn:Disconnect()
	for _, d in ipairs(model:GetDescendants()) do
		if d:IsA("BasePart") then
			d.LocalTransparencyModifier = 0
		elseif d:IsA("Decal") then
			pcall(function() d.LocalTransparencyModifier = 0 end)
		elseif state.off[d] and d.Enabled == false then
			d.Enabled = true -- (only what this script switched off, and only if nothing else switched it on meanwhile)
		end
	end
end

local function rootOf(model)
	local p = model:FindFirstChild("HumanoidRootPart") or model:FindFirstChild("Torso") or model:FindFirstChild("UpperTorso") or model.PrimaryPart
	return p and p:IsA("BasePart") and p or nil
end

-- The characters and bots to look at: models with a Humanoid in Workspace and in Workspace.GoatAnimFol (the animations' bots).
local function candidates()
	local list = {}
	local function add(m)
		if m:IsA("Model") and m ~= me.Character and m:FindFirstChildOfClass("Humanoid") then table.insert(list, m) end
	end
	for _, m in ipairs(workspace:GetChildren()) do add(m) end
	local anims = workspace:FindFirstChild("GoatAnimFol")
	if anims then
		for _, d in ipairs(anims:GetDescendants()) do
			if d:IsA("Model") then add(d) end
		end
	end
	return list
end

-- body-clip's pre-cut rod pieces (Workspace.ReggieCutPieces) are welded to a character's rod but live outside it.
local function piecesFollow()
	local folder = workspace:FindFirstChild("ReggieCutPieces")
	if not folder then return end
	for _, piece in ipairs(folder:GetChildren()) do
		local weld = piece:FindFirstChildOfClass("Weld")
		local owner = weld and weld.Part0
		local far = false
		if owner then
			for model in pairs(hidden) do
				if owner:IsDescendantOf(model) then far = true break end
			end
		end
		if piece:IsA("BasePart") then piece.LocalTransparencyModifier = far and 1 or 0 end
	end
end

while true do
	task.wait(CHECK)
	local ok, err = pcall(function()
		local myRoot = me.Character and rootOf(me.Character)
		local camera = workspace.CurrentCamera
		local from = myRoot and myRoot.Position or (camera and camera.CFrame.Position)
		if not from then return end
		local seen = {}
		for _, m in ipairs(candidates()) do
			seen[m] = true
			local root = rootOf(m)
			if root then
				local d = (root.Position - from).Magnitude
				if hidden[m] then
					if d < SHOW then show(m) end
				elseif d > HIDE then
					hide(m)
				end
			end
		end
		for m in pairs(hidden) do
			if not seen[m] then show(m) end -- (gone, or moved somewhere this script doesn't look: put back as it was)
		end
		piecesFollow()
	end)
	if not ok then warn("[far-players]", err) end
end
