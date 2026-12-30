-- Test only (player-tags): the tags this client drew ("[tags] ..."), then the
-- hide switch: every tag hidden, then shown again.
local Players = game:GetService("Players")
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
local function tagRoots()
	local out = {}
	local holder = gui:FindFirstChild("ReggieTags")
	for _, t in ipairs(holder and holder:GetChildren() or {}) do
		if t:IsA("Frame") and t.Name:sub(1, 10) == "ReggieTag_" then table.insert(out, t) end
	end
	for _, t in ipairs(gui:GetChildren()) do
		if t:IsA("BillboardGui") and t.Name:sub(1, 10) == "ReggieTag_" then table.insert(out, t) end
	end
	return out
end
local function report(label)
	for _, t in ipairs(tagRoots()) do
		local body = t:FindFirstChild("Body") or t
		local name, info = body:FindFirstChild("DisplayName"), body:FindFirstChild("Info")
		local c = info and info.TextColor3
		print(string.format("[tags] %s %s (%s): shown=%s name=%q info=%q (line shown %s) colour=%d,%d,%d", label, t.Name, t.ClassName, tostring(t:IsA("BillboardGui") and t.Enabled or t.Visible),
			name and name.Text or "?", info and info.Text or "?", tostring(info and info.Visible), c and c.R * 255 or -1, c and c.G * 255 or -1, c and c.B * 255 or -1))
	end
	local h = Players.LocalPlayer.Character and Players.LocalPlayer.Character:FindFirstChildOfClass("Humanoid")
	print("[tags] " .. label .. " own humanoid DisplayDistanceType=" .. tostring(h and h.DisplayDistanceType))
end
task.wait(30)
report("start")
local switch = gui:WaitForChild("ReggieTagsButton", 10) and gui.ReggieTagsButton:FindFirstChild("SetShown")
if switch then
	switch:Fire(false); task.wait(1); report("hidden")
	print("[tags] button text: " .. gui.ReggieTagsButton.Toggle.Text)
	switch:Fire(true); task.wait(1); report("shown")
else print("[tags] no switch") end
