-- Runs the whole capture sequence by itself (README "Capturing"), printing
-- each step, then "[test] autorun done" (the userscript saves the capture
-- when it sees that line).
local Players = game:GetService("Players")
local player = Players.LocalPlayer

local function step(text)
	print(string.format("[test] autorun %s at %.3f", text, workspace.DistributedGameTime))
end

local function humanoid()
	local character = player.Character or player.CharacterAdded:Wait()
	return character:WaitForChild("Humanoid"), character
end

local function walkTo(position, label)
	local h = humanoid()
	step("walk to " .. label)
	h:MoveTo(position)
	local finished = false
	local connection = h.MoveToFinished:Connect(function() finished = true end)
	local started = os.clock()
	while not finished and os.clock() - started < 10 do task.wait(0.1) end
	connection:Disconnect()
end

humanoid()
step("start")
task.wait(25) -- remotes, API test, one DataModel round (incl. Destroy)

-- 2.1 tool: equip, activate 3 times, unequip
local h, character = humanoid()
local tool = player:WaitForChild("Backpack"):WaitForChild("TestTool", 10)
if tool then
	step("equip TestTool")
	h:EquipTool(tool)
	task.wait(1)
	for i = 1, 3 do
		step("activate " .. i)
		tool:Activate()
		task.wait(0.7)
	end
	h:UnequipTools()
	step("unequipped")
end
task.wait(2)

-- server writes: velocity pad, then teleport pad
walkTo(Vector3.new(30, 0, 0), "VelocityPad")
task.wait(5)
walkTo(Vector3.new(-30, 0, 0), "TeleportPad")
task.wait(5)

-- 2.8 lifecycle: kill pad, wait for the respawn, then the reload pad
local oldCharacter = player.Character
walkTo(Vector3.new(0, 0, 30), "KillPad")
local deadline = os.clock() + 15
while player.Character == oldCharacter and os.clock() < deadline do task.wait(0.2) end
step("respawned " .. tostring(player.Character ~= oldCharacter))
task.wait(2)
walkTo(Vector3.new(0, 0, -30), "ReloadPad")
task.wait(5)

-- server physics: watch the mover
step("watch Mover")
task.wait(10)

-- 3.6 chat: send a message on RBXGeneral; print what comes back (the
-- capture holds both directions of TextChatService's replication)
local TextChatService = game:GetService("TextChatService")
TextChatService.MessageReceived:Connect(function(message)
	step(string.format("chat received %s | status %s | id %s | prefix %s | channel %s", tostring(message.Text),
		tostring(message.Status), tostring(message.MessageId), tostring(message.PrefixText),
		tostring(message.TextChannel and message.TextChannel.Name)))
end)
local channels = TextChatService:FindFirstChild("TextChannels")
local general = channels and channels:FindFirstChild("RBXGeneral")
step("chat version " .. tostring(TextChatService.ChatVersion) .. " general " .. tostring(general ~= nil))
if general then
	local ok, err = pcall(function() general:SendAsync("[test] chat hello") end)
	step("chat sent " .. tostring(ok) .. " " .. tostring(err))
	task.wait(4)
end
step("done")
