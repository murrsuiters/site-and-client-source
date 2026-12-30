-- Test only: frame times on this client every 10 s (average, 95th percentile and worst frame, frames over 100 ms = spikes),
-- and how many instances the client holds (Workspace, Players' characters), to compare builds and settings.
local RunService = game:GetService("RunService")
local Players = game:GetService("Players")
task.wait(25)
print("[cliptest] config fps") -- (the driver presses the intro's Play)
local frames = {}
RunService.RenderStepped:Connect(function(dt) frames[#frames + 1] = dt end)
while true do
	task.wait(10)
	local list = frames
	frames = {}
	table.sort(list)
	local n = #list
	if n > 0 then
		local sum, spikes = 0, 0
		for _, dt in ipairs(list) do sum += dt; if dt > 0.1 then spikes += 1 end end
		local chars = 0
		for _, p in ipairs(Players:GetPlayers()) do if p.Character then chars += #p.Character:GetDescendants() end end
		print(string.format("[fpsprobe] %d frames, fps %.1f, avg %.0f ms, p95 %.0f ms, worst %.0f ms, spikes(>100ms) %d | workspace %d, characters %d",
			n, n / 10, sum / n * 1000, list[math.max(1, math.floor(n * 0.95))] * 1000, list[n] * 1000, spikes, #workspace:GetDescendants(), chars))
	end
end
