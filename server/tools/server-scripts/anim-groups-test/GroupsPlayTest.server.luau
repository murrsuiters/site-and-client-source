-- Test only (tools/server-scripts/anim-groups, three players, tools/client-scripts/anim-groups-probe): syncs the first player ("the host") with
-- the second and the third as the sync buttons would (the host asked, the others accepted), then prints what each plays and sits on every
-- 6 s ("[groupstest]"). The host's client plays the animations through the game's own remote.
local Players = game:GetService("Players")
local say = function(...) print("[groupstest]", ...) end
while #Players:GetPlayers() < 3 do task.wait(1) end
local host, b, c = Players:GetPlayers()[1], Players:GetPlayers()[2], Players:GetPlayers()[3]
for _, p in ipairs({ host, b, c }) do repeat task.wait(1) until p.Character and p.Character:FindFirstChild("Humanoid") and p:FindFirstChild("PlayerGui") end
task.wait(20)
local function syncs(p)
	local f = p.PlayerGui:FindFirstChild("Syncs")
	if not f then f = Instance.new("Folder") f.Name = "Syncs" f.Parent = p.PlayerGui end
	return f
end
local function token(parent, name, requester)
	local t = Instance.new("ObjectValue")
	t.Name = name
	t:SetAttribute("IsRequester", requester)
	t.Parent = parent
end
for _, other in ipairs({ b, c }) do
	token(syncs(host), other.Name, false) -- (the host's list: the other player, who accepted)
	token(syncs(other), host.Name, true) -- (theirs: the host, who asked)
end
say("synced", host.Name, "with", b.Name, "and", c.Name)
local function state(p)
	local anim = workspace:FindFirstChild("GoatAnimFol") and workspace.GoatAnimFol:FindFirstChild(p.Name)
	local ks = anim and anim:FindFirstChildOfClass("KeyframeSequence")
	local hum = p.Character and p.Character:FindFirstChildOfClass("Humanoid")
	local seatPart = hum and hum.SeatPart
	return string.format("%s plays %s, seat %s%s", p.Name, ks and ks.Name or "-", seatPart and seatPart.Name or "-", seatPart and (" in " .. seatPart.Parent.Name) or "")
end
for i = 1, 60 do
	say(string.format("t+%ds", i * 6), state(host) .. " | " .. state(b) .. " | " .. state(c))
	task.wait(6)
end
say("done")
