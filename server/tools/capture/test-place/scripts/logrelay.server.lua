-- Relays "[test]" output through a RemoteEvent so it shows up as plain text
-- in the capture (the web client doesn't print game output to the browser
-- console). Server lines go to every client (receive stream); client lines
-- arrive here from LogRelayClient (send stream) and aren't printed again.
local LogService = game:GetService("LogService")
local relay = Instance.new("RemoteEvent")
relay.Name = "TestLogRelay"
relay.Parent = game:GetService("ReplicatedStorage")

local function forward(message)
	if string.find(message, "[test]", 1, true) and not string.find(message, "[test] relay", 1, true) then
		relay:FireAllClients("S " .. message)
	end
end
for _, entry in ipairs(LogService:GetLogHistory()) do forward(entry.message) end
LogService.MessageOut:Connect(forward)
relay.OnServerEvent:Connect(function() end)
