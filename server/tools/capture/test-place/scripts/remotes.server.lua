-- 2.7: RemoteEvent and RemoteFunction round trips with known payloads.
local rs = game:GetService("ReplicatedStorage")
local Players = game:GetService("Players")
local event = Instance.new("RemoteEvent")
event.Name = "TestEvent"
event.Parent = rs
local func = Instance.new("RemoteFunction")
func.Name = "TestFunction"
func.Parent = rs
local unreliable = Instance.new("UnreliableRemoteEvent")
unreliable.Name = "TestUnreliable"
unreliable.Parent = rs
local clientFunc = Instance.new("RemoteFunction")
clientFunc.Name = "AskClient"
clientFunc.Parent = rs
event.OnServerEvent:Connect(function(player, number, text, vector, list, nested, instance)
	print("[test] server got TestEvent from", player.Name, number, text, vector, #list, nested and nested.inner and nested.inner.value, instance and instance:GetFullName())
	event:FireClient(player, number * 2, text .. "!", vector * 2, { 7, 8, 9 }, { inner = { value = "deep" } }, workspace.Baseplate)
	event:FireAllClients("all", 1, true)
end)
unreliable.OnServerEvent:Connect(function(player, n) print("[test] server got TestUnreliable", n) end)
func.OnServerInvoke = function(player, a, b)
	print("[test] server TestFunction", a, b)
	return a + b, "sum"
end
Players.PlayerAdded:Connect(function(player)
	task.wait(8)
	local ok, result = pcall(function() return clientFunc:InvokeClient(player, 5) end)
	print("[test] server AskClient returned", ok, result)
end)
print("[test] server ready", game.PlaceId, game.JobId)
