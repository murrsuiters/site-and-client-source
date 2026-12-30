-- Test only (tools/server-scripts/chatlog): sends a public message, a team-less "team" message, and a whisper through the chat server's
-- ChatEvent, as the chat window does.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local function shown(d)
	while d and d ~= gui do
		if d:IsA("GuiObject") and not d.Visible then return false end
		if d:IsA("ScreenGui") and not d.Enabled then return false end
		d = d.Parent
	end
	return true
end
task.wait(15)
for _ = 1, 30 do
	local found
	for _, d in ipairs(gui:GetDescendants()) do
		if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then found = d break end
	end
	if not found then break end
	print("[uitest] click play 648 676")
	task.wait(4)
end
task.wait(20)
local chat = RS:WaitForChild("ChatEvent", 30)
chat:FireServer({ Text = "hello everyone from " .. me.Name, Type = "All" })
task.wait(1)
local other
for _, p in ipairs(Players:GetPlayers()) do if p ~= me then other = p end end
if other then chat:FireServer({ Text = "psst, a whisper \"quoted\"\nsecond line", Type = "Private", To = other.Name }) end
task.wait(1)
chat:FireServer({ Text = "x", Type = "Bogus" })
print("[chatprobe] sent")
