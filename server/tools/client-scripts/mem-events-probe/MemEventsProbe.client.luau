-- Test only: the client's memory (Stats) every 4 s with the time of day, the number of instances, and (once, 75 s after joining) the chat box
-- gets the keyboard focus for 6 s, as a tap on it does. "[memev] hh:mm:ss total=MB | tags | instances".
local Players = game:GetService("Players")
local Stats = game:GetService("Stats")
local me = Players.LocalPlayer
local started = os.clock()
local focused = false
task.spawn(function()
	while true do
		local parts = {}
		for _, tag in ipairs(Enum.DeveloperMemoryTag:GetEnumItems()) do
			local ok, mb = pcall(Stats.GetMemoryUsageMbForTag, Stats, tag)
			if ok and mb and mb >= 40 then table.insert(parts, string.format("%s=%.0f", tag.Name, mb)) end
		end
		local ok, total = pcall(Stats.GetTotalMemoryUsageMb, Stats)
		print(string.format("[memev] %s total=%s | %s | instances=%d", os.date("!%H:%M:%S"), ok and string.format("%.0f", total) or "?", table.concat(parts, " "), #workspace:GetDescendants()))
		task.wait(4)
	end
end)
task.spawn(function()
	task.wait(75)
	local gui = me:WaitForChild("PlayerGui")
	local box
	for _, d in ipairs(gui:GetDescendants()) do if d:IsA("TextBox") and d.Visible then box = d break end end
	print("[memev] " .. os.date("!%H:%M:%S") .. " focusing " .. (box and box:GetFullName() or "no text box"))
	if box then pcall(function() box:CaptureFocus() end) task.wait(6) pcall(function() box:ReleaseFocus() end) print("[memev] " .. os.date("!%H:%M:%S") .. " released") end
end)
