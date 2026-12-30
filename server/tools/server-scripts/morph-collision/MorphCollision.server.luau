-- GOATED(ECH): morphs never collide, except body types.
--
-- The game's MorphHandler turns CanCollide off on a player's morph parts, but only on the ones directly in a piece's Model (a part
-- inside another part keeps the template's CanCollide, and many templates have it on), and it turns it ON for a bot's morph
-- (BOTCorrectColors). So some rods, balls and other pieces bumped into people and things. Here every part of a morph piece in a
-- character (a player's, a bot's) is kept at CanCollide = false, now and whenever anything turns it back on, except:
--   - the body type: the pieces whose Model is named Body... (BodyTorso, BodyLeftArm, BodyRightArm, BodyLeftLeg, BodyRightLeg),
--     the character's own body (Head, Torso, the limbs, HumanoidRootPart: the parts directly in the character), and accessories.
local Players = game:GetService("Players")

local hooked: { [Instance]: boolean } = setmetatable({}, { __mode = "k" }) :: any
local held: { [Instance]: boolean } = setmetatable({}, { __mode = "k" }) :: any

local function isMorphPart(part: BasePart, character: Model): boolean
	if part.Parent == character then return false end -- the character's own body
	local x = part.Parent
	while x and x ~= character do
		if x:IsA("Accessory") or x:IsA("Tool") then return false end
		if string.sub(x.Name, 1, 4) == "Body" then return false end -- a body type piece
		x = x.Parent
	end
	return x == character
end

local function hold(part: BasePart)
	if held[part] then return end
	held[part] = true
	if part.CanCollide then part.CanCollide = false end
	part:GetPropertyChangedSignal("CanCollide"):Connect(function()
		if part.CanCollide and held[part] then part.CanCollide = false end
	end)
end

-- A morph part that should stay see-through (attribute ReggieTransparency, set on the template by tools/server-scripts/map-fixes:
-- SlimeCock's balls) is kept at it; the morph handler sets every part to 0 when it puts a morph on.
local seeThrough: { [Instance]: boolean } = setmetatable({}, { __mode = "k" }) :: any
local function keepTransparency(part: BasePart)
	local want = part:GetAttribute("ReggieTransparency")
	if type(want) ~= "number" or seeThrough[part] then return end
	seeThrough[part] = true
	local function apply()
		if math.abs(part.Transparency - want) > 0.001 and part.Transparency < 1 then part.Transparency = want end
	end
	part:GetPropertyChangedSignal("Transparency"):Connect(apply)
	task.defer(apply)
end

local function check(d: Instance, character: Model)
	if d:IsA("BasePart") and not held[d] and isMorphPart(d, character) then
		hold(d)
		keepTransparency(d)
	end
end

local function watch(character: Instance)
	if hooked[character] or not character:IsA("Model") then return end
	hooked[character] = true
	for _, d in ipairs(character:GetDescendants()) do check(d, character :: Model) end
	character.DescendantAdded:Connect(function(d)
		-- (a morph arrives as a Model and its parts are put in after it; the morph handler parents its pieces a moment later)
		if d:IsA("BasePart") then
			check(d, character :: Model)
		elseif d:IsA("Model") or d:IsA("Folder") then
			task.defer(function()
				for _, p in ipairs(d:GetDescendants()) do check(p, character :: Model) end
			end)
		end
	end)
end

-- players
local function player(p: Player)
	if p.Character then watch(p.Character) end
	p.CharacterAdded:Connect(watch)
end
Players.PlayerAdded:Connect(player)
for _, p in ipairs(Players:GetPlayers()) do player(p) end

-- bots (the animation partners, "<name>Bot" / "<name>Bot2"), in Workspace or in GoatAnimFol while they animate
local function maybeCharacter(m: Instance)
	if m:IsA("Model") and (m:FindFirstChildOfClass("Humanoid") or string.find(m.Name, "Bot2?$")) then watch(m) end
end
local function folder(f: Instance)
	for _, m in ipairs(f:GetChildren()) do maybeCharacter(m) end
	f.ChildAdded:Connect(function(m)
		task.defer(maybeCharacter, m)
	end)
end
folder(workspace)
task.spawn(function()
	local anims = workspace:WaitForChild("GoatAnimFol", 60)
	if anims then folder(anims) end
end)
print("[morph-collision] morph parts kept from colliding (body types excepted)")
