--[[
	CaptureClient: put this LocalScript in ReplicatedFirst.

	It is intentionally longer than 280 bytes of bytecode: our server can only
	deliver scripts below that size so far, and a capture of how Roblox sends a
	large script is what we need. It also produces the client -> server traffic
	(remote events, remote functions, owned-part physics) and logs every server
	step with a timestamp, so the capture can be lined up with the console.
]]

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local started = os.clock()
local function log(...)
	print(string.format("[CaptureClient %.2f]", os.clock() - started), ...)
end

log("CAPTURE_CLIENT_START", "ReplicatedFirst LocalScript is running")

local player = Players.LocalPlayer
local folder = ReplicatedStorage:WaitForChild("CaptureTest", 60)
if not folder then
	log("CaptureTest folder never arrived; is CaptureServer in ServerScriptService?")
	return
end

local step = folder:WaitForChild("Step")
local ping = folder:WaitForChild("Ping")
local call = folder:WaitForChild("Call")
local fast = folder:WaitForChild("Fast")

-- Large ModuleScript delivered at join.
local moduleScript = ReplicatedStorage:WaitForChild("CaptureModule", 30)
if moduleScript then
	local ok, module = pcall(require, moduleScript)
	if ok then
		log("CaptureModule loaded", module.describe())
	else
		log("CaptureModule failed", module)
	end
end

-- Log every server step so console and capture line up.
step.Changed:Connect(function(value)
	log("server step", value)
	if value == "STEP_01_BRIGHTNESS_FLOAT" then
		task.wait(0.5)
		log("Lighting.Brightness =", game:GetService("Lighting").Brightness)
	end
end)

ping.OnClientEvent:Connect(function(...)
	local args = table.pack(...)
	local parts = {}
	for i = 1, args.n do
		parts[i] = typeof(args[i]) .. ":" .. tostring(args[i])
	end
	log("Ping received", table.concat(parts, ", "))
end)

fast.OnClientEvent:Connect(function(...)
	log("Fast received", ...)
end)

call.OnClientInvoke = function(value)
	log("InvokeClient received", value)
	return "CLIENT_REPLY_" .. tostring(value)
end

-- Client -> server traffic, once the character exists.
local character = player.Character or player.CharacterAdded:Wait()
log("character", character.Name, character:WaitForChild("HumanoidRootPart").Position)

ping:FireServer("CLIENT_TO_SERVER", 7, false, Vector3.new(4, 5, 6))
fast:FireServer("CLIENT_UNRELIABLE", 8)
local ok, reply = pcall(function()
	return call:InvokeServer("CLIENT_ASKS")
end)
log("InvokeServer", ok, reply)

-- Owned-part physics: when the server hands OwnedPart to this client, push it
-- so the client sends physics updates for a part it owns.
local owned = workspace:WaitForChild("OwnedPart", 30)
if owned then
	local pushed = false
	step.Changed:Connect(function(value)
		if value == "STEP_23_NETWORK_OWNER_PLAYER" and not pushed then
			pushed = true
			task.wait(0.5)
			owned.AssemblyLinearVelocity = Vector3.new(0, 40, 0)
			log("pushed OwnedPart upward")
		end
	end)
end

-- Periodic character position so movement packets can be correlated.
local lastReport = 0
RunService.Heartbeat:Connect(function()
	local now = os.clock()
	if now - lastReport < 2 then
		return
	end
	lastReport = now
	local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")
	if root then
		log("root position", root.Position)
	end
end)

player.CharacterAdded:Connect(function(newCharacter)
	log("respawned", newCharacter.Name)
end)

log("CAPTURE_CLIENT_READY")
