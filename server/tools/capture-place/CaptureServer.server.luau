--[[
	CaptureServer: put this Script in ServerScriptService.

	Drives one example of every kind of server -> client replication our private
	server still has to reproduce, one step at a time, 1.5 s apart. Before each
	step it writes a unique marker such as "STEP_07_CFRAME" into
	ReplicatedStorage.CaptureTest.Step, so every step can be located in a
	WebTransport capture (tools/capture/decode-capture.mjs searches for them).

	Values are deliberately distinctive (7.5, 12345, "HELLO_STRING_VALUE", ...)
	so their bytes are easy to find.
]]

local Players = game:GetService("Players")
local Lighting = game:GetService("Lighting")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerStorage = game:GetService("ServerStorage")
local CollectionService = game:GetService("CollectionService")

local STEP_DELAY = 1.5

-- Setup ---------------------------------------------------------------------
local folder = Instance.new("Folder")
folder.Name = "CaptureTest"

local step = Instance.new("StringValue")
step.Name = "Step"
step.Value = "STEP_00_SETUP"
step.Parent = folder

local ping = Instance.new("RemoteEvent")
ping.Name = "Ping"
ping.Parent = folder

local call = Instance.new("RemoteFunction")
call.Name = "Call"
call.Parent = folder

local fast = Instance.new("UnreliableRemoteEvent")
fast.Name = "Fast"
fast.Parent = folder

folder.Parent = ReplicatedStorage

local probe = Instance.new("Part")
probe.Name = "ProbePart"
probe.Anchored = true
probe.Size = Vector3.new(4, 1, 2)
probe.Position = Vector3.new(0, 10, -10)
probe.Parent = workspace

local owned = Instance.new("Part")
owned.Name = "OwnedPart"
owned.Size = Vector3.new(2, 2, 2)
owned.Position = Vector3.new(6, 15, -10)
owned.Parent = workspace

-- Client -> server traffic is logged so the capture can be matched to it.
ping.OnServerEvent:Connect(function(player, ...)
	print("[CaptureServer] Ping from", player.Name, ...)
end)
fast.OnServerEvent:Connect(function(player, ...)
	print("[CaptureServer] Fast from", player.Name, ...)
end)
call.OnServerInvoke = function(player, value)
	print("[CaptureServer] Call from", player.Name, value)
	return "SERVER_REPLY_" .. tostring(value)
end

-- Steps -----------------------------------------------------------------------
local function mark(name)
	step.Value = name
	print("[CaptureServer]", name, os.clock())
	task.wait(STEP_DELAY)
end

local function run(player)
	local character = player.Character or player.CharacterAdded:Wait()
	local humanoid = character:WaitForChild("Humanoid")
	-- Give the client time to finish loading and run its LocalScript.
	task.wait(5)

	mark("STEP_01_BRIGHTNESS_FLOAT")
	Lighting.Brightness = 7.5

	mark("STEP_02_CLOCKTIME")
	Lighting.ClockTime = 6.25

	mark("STEP_03_TRANSPARENCY_FLOAT")
	probe.Transparency = 0.5

	mark("STEP_04_CANCOLLIDE_BOOL")
	probe.CanCollide = false

	mark("STEP_05_NAME_STRING")
	probe.Name = "Renamed_ABC"

	mark("STEP_06_SIZE_VECTOR3")
	probe.Size = Vector3.new(3, 5, 7)

	mark("STEP_07_CFRAME")
	probe.CFrame = CFrame.new(1, 2, 3) * CFrame.Angles(0, math.rad(90), 0)

	mark("STEP_08_COLOR3")
	probe.Color = Color3.fromRGB(255, 128, 0)

	mark("STEP_09_BRICKCOLOR")
	probe.BrickColor = BrickColor.new("Bright blue")

	mark("STEP_10_MATERIAL_ENUM")
	probe.Material = Enum.Material.Neon

	mark("STEP_11_NEW_INTVALUE")
	local intValue = Instance.new("IntValue")
	intValue.Name = "NewInt"
	intValue.Value = 12345
	intValue.Parent = folder

	mark("STEP_12_INT_CHANGE")
	intValue.Value = 54321

	mark("STEP_13_NEW_VALUE_TYPES")
	local values = {
		{ "NumberValue", 3.25 },
		{ "StringValue", "HELLO_STRING_VALUE" },
		{ "BoolValue", true },
		{ "Vector3Value", Vector3.new(11, 22, 33) },
		{ "CFrameValue", CFrame.new(4, 5, 6) },
		{ "Color3Value", Color3.fromRGB(10, 20, 30) },
		{ "ObjectValue", probe },
	}
	for _, entry in values do
		local v = Instance.new(entry[1])
		v.Name = "New" .. entry[1]
		v.Value = entry[2]
		v.Parent = folder
	end

	mark("STEP_14_NEW_MODEL_BATCH")
	local model = Instance.new("Model")
	model.Name = "NewModel"
	for i = 1, 3 do
		local part = Instance.new("Part")
		part.Name = "ModelPart" .. i
		part.Anchored = true
		part.Position = Vector3.new(i * 3, 5, -20)
		part.Parent = model
	end
	model.Parent = workspace

	mark("STEP_15_REPARENT")
	probe.Parent = model

	mark("STEP_16_DESTROY")
	model:FindFirstChild("ModelPart1"):Destroy()

	mark("STEP_17_ATTRIBUTES")
	probe:SetAttribute("Num", 42)
	probe:SetAttribute("Str", "ATTR_STRING")
	probe:SetAttribute("Vec", Vector3.new(7, 8, 9))

	mark("STEP_18_COLLECTION_TAG")
	CollectionService:AddTag(probe, "CaptureTag")

	mark("STEP_19_FIRECLIENT_ARGS")
	ping:FireClient(player, 1, "two", true, 3.5, Vector3.new(1, 2, 3), probe, { a = 1, b = { 2, 3 } })

	mark("STEP_20_FIREALLCLIENTS")
	ping:FireAllClients("ALL_CLIENTS")

	mark("STEP_21_UNRELIABLE")
	fast:FireClient(player, "UNRELIABLE_PAYLOAD", 99)

	mark("STEP_22_INVOKECLIENT")
	local ok, result = pcall(function()
		return call:InvokeClient(player, "SERVER_ASKS")
	end)
	print("[CaptureServer] InvokeClient", ok, result)

	mark("STEP_23_NETWORK_OWNER_PLAYER")
	owned:SetNetworkOwner(player)
	task.wait(2)

	mark("STEP_24_NETWORK_OWNER_SERVER")
	owned:SetNetworkOwner(nil)

	mark("STEP_25_NETWORK_OWNER_AUTO")
	owned:SetNetworkOwnershipAuto()

	mark("STEP_26_CONTENT_DECAL")
	local decal = Instance.new("Decal")
	decal.Texture = "rbxasset://textures/face.png"
	decal.Parent = owned

	mark("STEP_27_PLAYERGUI_UDIM2")
	local gui = Instance.new("ScreenGui")
	gui.Name = "CaptureGui"
	gui.ResetOnSpawn = false
	local frame = Instance.new("Frame")
	frame.Size = UDim2.new(0.25, 10, 0, 50)
	frame.Position = UDim2.new(0, 20, 0, 20)
	frame.Parent = gui
	local label = Instance.new("TextLabel")
	label.Text = "GUI_LABEL_TEXT"
	label.Size = UDim2.fromScale(1, 1)
	label.Parent = frame
	gui.Parent = player:WaitForChild("PlayerGui")

	mark("STEP_28_LIVE_LOCALSCRIPT")
	-- A large LocalScript delivered after the join (live script delivery).
	local template = ServerStorage:FindFirstChild("LateLocalScript")
	if template then
		template:Clone().Parent = player:WaitForChild("PlayerGui")
	else
		warn("[CaptureServer] ServerStorage.LateLocalScript is missing")
	end

	mark("STEP_29_TOOL_BACKPACK")
	local tool = Instance.new("Tool")
	tool.Name = "CaptureTool"
	local handle = Instance.new("Part")
	handle.Name = "Handle"
	handle.Size = Vector3.new(1, 1, 3)
	handle.Parent = tool
	tool.Parent = player:WaitForChild("Backpack")

	mark("STEP_30_HUMANOID")
	humanoid.WalkSpeed = 30
	humanoid.Health = 50

	mark("STEP_31_WORKSPACE_GRAVITY")
	workspace.Gravity = 100

	mark("STEP_32_SOUND")
	local sound = Instance.new("Sound")
	sound.SoundId = "rbxassetid://12222216"
	sound.Volume = 0.25
	sound.Parent = workspace
	sound:Play()

	mark("STEP_33_RESPAWN")
	player:LoadCharacter()
	task.wait(4)

	mark("STEP_99_DONE")
	print("[CaptureServer] all steps finished; leave the game now")
end

local started = false
local function onPlayer(player)
	if started then return end
	started = true
	task.spawn(run, player)
end
Players.PlayerAdded:Connect(onPlayer)
for _, player in Players:GetPlayers() do
	onPlayer(player)
end
