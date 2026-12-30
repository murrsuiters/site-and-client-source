-- Test only (chat "<" fix, no AFK tag, no chat bubbles in freecam): sends ":<," to the game's chat, reads the bubble over the speaker's head,
-- asks for the AFK tag, then switches the game's freecam depth-of-field effect on and off. Lines start with "[chatfix]".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local Lighting = game:GetService("Lighting")
local me = Players.LocalPlayer
local say = function(...) print("[chatfix]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
if me.Name ~= "local" then task.wait(120) return end
task.wait(30)
local head = me.Character:WaitForChild("Head")
local chat = RS:WaitForChild("ChatEvent")
chat:FireServer({ Text = "hi :<, <b>x</b> & done", Type = "All" })
task.wait(3)
local bubble = head:FindFirstChild("ChatBubble")
local label = bubble and bubble:FindFirstChild("Background") and bubble.Background:FindFirstChild("Text")
say("bubble text:", label and label.Text or "none", "| shown as:", label and label.ContentText or "-")
local lastLine
for _, d in ipairs(me.PlayerGui:GetDescendants()) do
	if d:IsA("TextLabel") or d:IsA("TextButton") then
		if d.RichText and d.Text:find("hi ", 1, true) then lastLine = d end
	end
end
say("chat line text:", lastLine and lastLine.Text or "none", "| shown as:", lastLine and lastLine.ContentText or "-")
-- AFK
local load = RS:FindFirstChild("LoadEvent", true)
say("LoadEvent:", load and load:GetFullName() or "missing")
if load then
	load:FireServer(true)
	task.wait(3)
	say("AFK tag on the head after asking for it:", tostring(head:FindFirstChild("AFK") ~= nil))
end
-- freecam: the game's own, started with P
print("[uitest] click play 648 676")
task.wait(4)
chat:FireServer({ Text = "before freecam", Type = "All" })
task.wait(1.5)
local function count()
	local on, total = 0, 0
	for _, c in ipairs(head:GetChildren()) do if c.Name == "ChatBubble" then total += 1 if c.Enabled then on += 1 end end end
	return on .. " of " .. total .. " bubbles shown"
end
say("before freecam:", count(), "| attribute:", tostring(RS:GetAttribute("ReggieFreecamOn")))
print("[uitest] key KeyP")
task.wait(2)
say("freecam on (P):", count(), "| attribute:", tostring(RS:GetAttribute("ReggieFreecamOn")), "| camera:", tostring(workspace.CurrentCamera.CameraType))
chat:FireServer({ Text = "while in freecam", Type = "All" })
task.wait(1.5)
say("a bubble made during freecam:", count())
print("[uitest] key KeyP")
task.wait(2)
say("freecam off (P):", count(), "| attribute:", tostring(RS:GetAttribute("ReggieFreecamOn")), "| camera:", tostring(workspace.CurrentCamera.CameraType))
say("done")
