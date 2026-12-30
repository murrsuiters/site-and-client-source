-- R6 accessory quality: the engine draws an Accessory's handle on an R6 body with a small texture (the blur of back accessories,
-- wings, backpacks). A handle that is not inside an Accessory is a plain part and keeps its full texture, so each accessory's
-- Handle (with its AccessoryWeld) is moved out to the character, and the empty Accessory stays where it was. When the accessory
-- goes (the server removes it) its handle goes with it. ReplicatedStorage attribute AccessoryQuality = false turns it off.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local seen = setmetatable({}, { __mode = "k" })

local function lift(accessory)
	if seen[accessory] or ReplicatedStorage:GetAttribute("AccessoryQuality") == false then return end
	local character = accessory.Parent
	if not (character and character:IsA("Model")) then return end
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	if not (humanoid and humanoid.RigType == Enum.HumanoidRigType.R6) then return end
	local handle = accessory:FindFirstChild("Handle")
	if not (handle and handle:IsA("BasePart") and handle:FindFirstChild("AccessoryWeld")) then return end
	seen[accessory] = true
	local ok = pcall(function()
		handle.Name = "Handle"
		handle.Parent = character
	end)
	if not ok or handle.Parent ~= character then return end
	-- the handle follows its accessory: gone when the accessory leaves the character
	accessory.AncestryChanged:Connect(function()
		if accessory.Parent ~= character and handle.Parent == character then handle:Destroy() end
	end)
end

local function watch(character)
	local function look(child) if child:IsA("Accessory") then task.defer(lift, child) end end
	character.ChildAdded:Connect(look)
	for _, child in ipairs(character:GetChildren()) do look(child) end
end

local function track(player)
	player.CharacterAdded:Connect(watch)
	if player.Character then watch(player.Character) end
end

for _, player in ipairs(Players:GetPlayers()) do track(player) end
Players.PlayerAdded:Connect(track)
