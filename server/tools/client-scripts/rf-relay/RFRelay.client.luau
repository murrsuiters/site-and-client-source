-- ReplicatedFirst relay, client half (tools/server-scripts/rf-relay explains why): once every item the server held in
-- ReplicatedStorage.ReggieRF has fully arrived, each goes back into this client's ReplicatedFirst, in the place's
-- order, where its LocalScripts start like they would at join.
local ReplicatedFirst = game:GetService("ReplicatedFirst")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local holder = ReplicatedStorage:WaitForChild("ReggieRF", 120)
if not holder then return end

local function complete()
	local count = holder:GetAttribute("Count") or 0
	local items = holder:GetChildren()
	if #items < count then return false end
	for _, item in ipairs(items) do
		if #item:GetDescendants() < (item:GetAttribute("ReggieRFDescendants") or 0) then return false end
	end
	return true
end

local started = os.clock()
while not complete() and os.clock() - started < 120 do task.wait(0.1) end
if not complete() then warn("[rf-relay] ReplicatedStorage.ReggieRF did not fully arrive; moving what is there") end

local items = holder:GetChildren()
table.sort(items, function(a, b) return (a:GetAttribute("ReggieRFOrder") or 0) < (b:GetAttribute("ReggieRFOrder") or 0) end)
-- Its LocalScripts held off while it moves and started after: one that starts during the move can't move its own
-- GUI (OHIO's Intro: "Something unexpectedly tried to set the parent of Intro to PlayerGui").
for _, item in ipairs(items) do
	local held = {}
	for _, s in ipairs(item:GetDescendants()) do
		if s:IsA("LocalScript") and s.Enabled then s.Enabled = false; table.insert(held, s) end
	end
	if item:IsA("LocalScript") and item.Enabled then item.Enabled = false; table.insert(held, 1, item) end
	item.Parent = ReplicatedFirst
	task.defer(function()
		for _, s in ipairs(held) do s.Enabled = true end
	end)
end
print(string.format("[rf-relay] %d items back in ReplicatedFirst after %.1f s", #items, os.clock() - started))
