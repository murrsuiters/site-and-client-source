--[[
	LateLocalScript: put this LocalScript in ServerStorage (not anywhere else).

	CaptureServer clones it into the player's PlayerGui at step 28, so the
	capture shows how a large LocalScript is delivered after the join. It is
	padded with ordinary code so its bytecode is well over 280 bytes.
]]

local started = os.clock()
print("[LateLocalScript] LATE_SCRIPT_MARKER running", started)

local words = { "alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel" }
local counts = {}
for round = 1, 5 do
	for index, word in words do
		local key = word .. "_" .. (index % 3)
		counts[key] = (counts[key] or 0) + round
	end
end

local keys = {}
for key in counts do
	table.insert(keys, key)
end
table.sort(keys)

local lines = {}
for _, key in keys do
	table.insert(lines, key .. "=" .. counts[key])
end
print("[LateLocalScript] counts", table.concat(lines, " "))

local gui = script.Parent
if gui and gui:IsA("PlayerGui") then
	local screen = gui:FindFirstChild("CaptureGui")
	print("[LateLocalScript] CaptureGui present:", screen ~= nil)
end

print("[LateLocalScript] done after", os.clock() - started)
