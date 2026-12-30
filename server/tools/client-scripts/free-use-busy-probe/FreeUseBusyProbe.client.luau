-- Test only (Free use, one at a time: tools/server-scripts/rooms). Player2 has Free use on. First Player2 is made to look
-- like it is in a sync with someone else (a "Ghost" token, tools/server-scripts/free-use-test): "local" asks it for a sync and
-- must NOT get one at once: no tokens, no game question on Player2's screen, and "local" is told it is in line. Then the Ghost goes
-- and "local" does NOT ask again: the line accepts it by itself (tokens, a banner, Player2's notification). Every line starts with
-- "[busytest]".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[busytest]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
local function tokens()
	local out = {}
	for _, t in ipairs(gui:FindFirstChild("Syncs") and gui.Syncs:GetChildren() or {}) do table.insert(out, t.Name) end
	return #out == 0 and "none" or table.concat(out, ",")
end
local function stack()
	local ui = gui:FindFirstChild("SyncRequestUI")
	local names = {}
	for _, c in ipairs(ui and ui.Frame:GetChildren() or {}) do if c:IsA("GuiObject") then table.insert(names, c.Name) end end
	return #names == 0 and "nothing" or table.concat(names, ",")
end
local function banner()
	local note = gui:FindFirstChild("ReggieFreeUseNote")
	local label = note and note:FindFirstChildOfClass("TextLabel")
	return label and label.Visible and label.Text or "none"
end
task.wait(25)
print("[uitest] click play 648 676")
task.wait(3)
local other
for _ = 1, 120 do
	for _, p in ipairs(Players:GetPlayers()) do if p ~= me then other = p end end
	if other and other.Character then break end
	task.wait(1)
end
local test = RS:WaitForChild("ReggieFreeUseTest", 60)
local sync = RS:WaitForChild("SyncEvents")
if me.Name == "local" then
	task.wait(75) -- (Player2's client is slower to load)
	say("asking Player2 while it is busy")
	sync.SendRequest:FireServer(other)
	task.wait(2)
	say("asker: tokens", tokens(), "| banner:", banner())
	print("[uitest] shot busy-asker")
	task.wait(45) -- (until Player2's Ghost is gone)
	say("no second request: asker tokens", tokens(), "| banner:", banner(), "(the line accepted it)")
	print("[uitest] shot line-accepted")
	task.wait(10)
else
	task.wait(8)
	test:FireServer(true) -- the Ghost token
	task.wait(1)
	say("Player2 busy: tokens", tokens())
	task.wait(70)
	say("after the busy request: tokens", tokens(), "| notification stack:", stack(), "(no question, no notice)")
	test:FireServer(false)
	task.wait(5)
	say("Ghost gone: tokens", tokens())
	task.wait(8)
	say("after the line moved: tokens", tokens(), "| notification stack:", stack())
	task.wait(10)
end
say("done")
