-- Test only: the player's bot (workspace "<name>Bot") and its seat (BotSeat_<name>), seen from above. The test's server script
-- names the animation in ReplicatedStorage.ClipTest; this prints "[cliptest] shot <name>" a few seconds in (the driver takes a
-- screenshot) and puts the camera above the pair.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local config = RS:WaitForChild("ClipTest", 600)
local last, started = nil, os.clock()
RunService.RenderStepped:Connect(function()
	local bot = workspace:FindFirstChild(me.Name .. "Bot")
	local mine = me.Character
	if not (bot and mine and config and config.Value ~= "") then return end
	local a, b = mine:FindFirstChild("Torso"), bot:FindFirstChild("Torso")
	if not (a and b) then return end
	local mid = (a.Position + b.Position) / 2
	local cam = workspace.CurrentCamera
	cam.CameraType = Enum.CameraType.Scriptable
	cam.FieldOfView = 55
	cam.CFrame = CFrame.lookAt(mid + Vector3.new(0, 6, 4.5), mid)
end)
while true do
	task.wait(0.5)
	local value = config and config.Value
	if value ~= last then last = value started = os.clock() print("[cliptest] config " .. tostring(value)) end
	local age = os.clock() - started
	if value and value ~= "" and ((age > 6 and age < 6.6) or (age > 9 and age < 9.6)) then print("[cliptest] shot " .. value .. (age > 7 and "-b" or "-a")) end
end
