-- Test only: does parallel Luau run on this client? The script copies itself
-- into an Actor; the copy counts Heartbeat:ConnectParallel calls next to
-- plain Heartbeat ones ("[actor] ..." lines every 5 s).
local RunService = game:GetService("RunService")
if not script:GetActor() then
	task.wait(10)
	local actor = Instance.new("Actor")
	actor.Name = "ProbeActor"
	local copy = script:Clone()
	copy.Parent = actor
	actor.Parent = script.Parent
	copy.Enabled = true
	print("[actor] made an Actor in " .. actor:GetFullName())
	return
end
print("[actor] running inside " .. script:GetActor():GetFullName())
local parallel, serial, errors = 0, 0, 0
local ok, err = pcall(function()
	RunService.Heartbeat:ConnectParallel(function()
		parallel += 1
		if parallel % 60 == 1 then
			local fine = pcall(function() task.synchronize(); task.desynchronize() end)
			if not fine then errors += 1 end
		end
	end)
end)
print("[actor] ConnectParallel " .. (ok and "connected" or ("failed: " .. tostring(err))))
RunService.Heartbeat:Connect(function() serial += 1 end)
for _ = 1, 24 do
	task.wait(5)
	print(string.format("[actor] parallel %d serial %d sync errors %d", parallel, serial, errors))
end
