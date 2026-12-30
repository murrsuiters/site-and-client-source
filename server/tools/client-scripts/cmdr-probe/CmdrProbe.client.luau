-- Test only (tools/client-scripts/cmdr-client, tools/server-scripts/cmdr): asks the server to run Cmdr commands as this player
-- and prints the answers, then (for the admin) opens the console window with a command typed in and asks for a screenshot.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[cmdrtest]", ...) end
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
task.wait(15)
say(me.Name, "CmdrAdmin attribute:", tostring(me:GetAttribute("CmdrAdmin")))
local root = RS:WaitForChild("CmdrClient", 30)
say("CmdrClient in ReplicatedStorage:", root and "yes" or "NO")
if not root then return end
local fn = root:WaitForChild("CmdrFunction", 20)
local function run(text)
	local ok, answer = pcall(function() return fn:InvokeServer(text, { Data = nil, IsHuman = false }) end)
	say("run", ("%q"):format(text), "->", ok and tostring(answer) or ("ERROR " .. tostring(answer)))
end
run("echo hello from cmdr")
run("version")
run("uptime")
if me:GetAttribute("CmdrAdmin") then
	local ok, Cmdr = pcall(function() return require(root) end)
	say("client module", ok and "loaded" or tostring(Cmdr))
	if ok then
		task.wait(2)
		Cmdr:Show()
		task.wait(1)
		local win = gui:FindFirstChild("Cmdr") and gui.Cmdr:FindFirstChild("Frame")
		say("window visible", win and tostring(win.Visible) or "no gui")
		local entry = win and win:FindFirstChild("Entry", true)
		local box = entry and entry:FindFirstChildWhichIsA("TextBox", true)
		say("entry textbox", box and box.ClassName or "none")
		if box then box.Text = "kill " .. me.Name:sub(1, 2) end
		task.wait(1.5)
		print("[uitest] shot cmdr-window")
		task.wait(3)
		-- an Admin command on this player only
		run("kill " .. me.Name)
	end
end
say("done")
