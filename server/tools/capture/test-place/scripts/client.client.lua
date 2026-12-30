-- Client side: remotes (2.7) and ground-truth positions every second.
local Players = game:GetService("Players")
local rs = game:GetService("ReplicatedStorage")
local player = Players.LocalPlayer
local event = rs:WaitForChild("TestEvent")
local func = rs:WaitForChild("TestFunction")
local unreliable = rs:WaitForChild("TestUnreliable")
local clientFunc = rs:WaitForChild("AskClient")
event.OnClientEvent:Connect(function(...)
	local args = { ... }
	local parts = {}
	for i, v in ipairs(args) do parts[i] = typeof(v) == "table" and ("table#" .. #v) or tostring(v) end
	print("[test] client got TestEvent", table.concat(parts, " | "))
end)
clientFunc.OnClientInvoke = function(x) print("[test] client AskClient", x) return x * 10 end
task.wait(3)
event:FireServer(42, "hello", Vector3.new(1, 2, 3), { 1, 2, 3, 4 }, { inner = { value = "nested" } }, workspace.Baseplate)
print("[test] client fired TestEvent 42 hello (1,2,3) {1,2,3,4} nested Baseplate")
for i = 1, 3 do unreliable:FireServer(i) end
local sum, label = func:InvokeServer(20, 22)
print("[test] client TestFunction returned", sum, label)
local mover = workspace:WaitForChild("Mover")
while true do
	task.wait(1)
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if root then
		local p, v = root.Position, root.AssemblyLinearVelocity
		print(string.format("[test] me t=%.3f pos=%.3f,%.3f,%.3f vel=%.2f,%.2f,%.2f", workspace.DistributedGameTime, p.X, p.Y, p.Z, v.X, v.Y, v.Z))
	end
	for _, other in ipairs(Players:GetPlayers()) do
		if other ~= player and other.Character and other.Character:FindFirstChild("HumanoidRootPart") then
			local p = other.Character.HumanoidRootPart.Position
			print(string.format("[test] other %s pos=%.3f,%.3f,%.3f", other.Name, p.X, p.Y, p.Z))
		end
	end
	local m = mover.Position
	print(string.format("[test] mover seen pos=%.3f,%.3f,%.3f", m.X, m.Y, m.Z))
end
