-- Client half of LogRelay: sends this client's "[test]" lines to the server
-- (so they're in the capture's send stream; the userscript saves when it sees
-- "[test] autorun done" there).
local LogService = game:GetService("LogService")
local relay = game:GetService("ReplicatedStorage"):WaitForChild("TestLogRelay")
local function forward(message)
	if string.find(message, "[test]", 1, true) then relay:FireServer("C " .. message) end
end
for _, entry in ipairs(LogService:GetLogHistory()) do forward(entry.message) end
LogService.MessageOut:Connect(forward)
relay.OnClientEvent:Connect(function() end)
