-- Chat probe (task 3.6): sends a message through TextChatService's
-- RBXGeneral channel and prints every message this client receives.
-- "[chat] ..." lines for tools/test-chat.mjs.
local Players = game:GetService("Players")
local TextChatService = game:GetService("TextChatService")
local me = Players.LocalPlayer
task.wait(2)
print("[chat] version " .. tostring(TextChatService.ChatVersion))
TextChatService.MessageReceived:Connect(function(message)
	local from = message.TextSource and Players:GetPlayerByUserId(message.TextSource.UserId)
	print("[chat] received from " .. tostring(from and from.Name) .. ": " .. tostring(message.Text))
	print("[chat] fields id=" .. tostring(message.MessageId) .. " prefix=" .. tostring(message.PrefixText)
		.. " meta=" .. tostring(message.Metadata) .. " status=" .. tostring(message.Status)
		.. " channel=" .. tostring(message.TextChannel and message.TextChannel.Name) .. " time=" .. tostring(message.Timestamp))
end)
local channels = TextChatService:WaitForChild("TextChannels", 20)
local general = channels and channels:WaitForChild("RBXGeneral", 10)
print("[chat] general " .. tostring(general ~= nil))
task.wait(12)
if general then
	local source = general:FindFirstChild(me.Name)
	print("[chat] my source " .. tostring(source and source.ClassName))
	-- One message every 3 s, so a screenshot always finds a fresh one.
	for i = 1, 20 do
		local ok, err = pcall(function() general:SendAsync("hello " .. i .. " from " .. me.Name) end)
		print("[chat] sent " .. tostring(ok) .. " " .. tostring(err))
		task.wait(3)
	end
end
