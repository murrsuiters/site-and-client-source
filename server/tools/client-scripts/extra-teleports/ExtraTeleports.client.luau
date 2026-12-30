-- GOATED(ECH): the maps taken from Storm Goat (tools/server-scripts/rooms makes them and lists them in the attribute
-- ReplicatedStorage.ReggieExtraMaps, names joined with "|") get a button each in the game's own Teleports panel
-- (PlayerGui.Settings.Frame.List), made from the Cafe button and firing the same TeleportEvent with the map's name. The panel is
-- rebuilt after every respawn (ResetOnSpawn), so it is checked again every few seconds.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
local teleportEvent = RS:WaitForChild("TeleportEvent", 60)
if not teleportEvent then return end

local function names()
	local value = RS:GetAttribute("ReggieExtraMaps")
	local out = {}
	if type(value) == "string" then
		for name in string.gmatch(value, "[^|]+") do table.insert(out, name) end
	end
	return out
end

local function build()
	local settings = gui:FindFirstChild("Settings")
	local frame = settings and settings:FindFirstChild("Frame")
	local list = frame and frame:FindFirstChild("List")
	if not list then return end
	local model = list:FindFirstChild("Cafe") or list:FindFirstChildWhichIsA("TextButton")
	if not model then return end
	for _, name in ipairs(names()) do
		if not list:FindFirstChild(name) then
			local button = model:Clone()
			button.Name = name
			button.Text = name
			button.MouseButton1Click:Connect(function()
				teleportEvent:FireServer(name)
			end)
			button.Parent = list
		end
	end
end

while true do
	pcall(build)
	task.wait(3)
end
