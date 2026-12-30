-- Test only: the client's own memory accounting (Stats), by category, a
-- few times after joining. Prints "[memstats] <total> | Tag=MB ...".
local Stats = game:GetService("Stats")
print("[memstats] running")
local function report(label)
	local parts = {}
	for _, tag in ipairs(Enum.DeveloperMemoryTag:GetEnumItems()) do
		local ok, mb = pcall(Stats.GetMemoryUsageMbForTag, Stats, tag)
		if ok and mb and mb >= 1 then table.insert(parts, string.format("%s=%.0f", tag.Name, mb)) end
	end
	local ok, total = pcall(Stats.GetTotalMemoryUsageMb, Stats)
	print(string.format("[memstats] %s total=%s | %s", label, ok and string.format("%.0f", total) or "?", table.concat(parts, " ")))
end
-- What the client holds: instances by class in Workspace and in the other services (once, after 40 s).
task.spawn(function()
	task.wait(40)
	local function count(root, label)
		local byClass, total = {}, 0
		for _, d in ipairs(root:GetDescendants()) do
			byClass[d.ClassName] = (byClass[d.ClassName] or 0) + 1
			total += 1
		end
		local list = {}
		for name, n in pairs(byClass) do table.insert(list, { name, n }) end
		table.sort(list, function(a, b) return a[2] > b[2] end)
		local top = {}
		for i = 1, math.min(10, #list) do table.insert(top, list[i][1] .. "=" .. list[i][2]) end
		print(string.format("[memstats] %s: %d instances | %s", label, total, table.concat(top, " ")))
	end
	count(workspace, "Workspace")
	count(game:GetService("ReplicatedStorage"), "ReplicatedStorage")
	count(game:GetService("Lighting"), "Lighting")
	-- Which top-level children of ReplicatedStorage (and Lighting-like services) hold the instances.
	for _, service in ipairs({ game:GetService("ReplicatedStorage"), game:GetService("ReplicatedFirst"), game:GetService("StarterGui"), game:GetService("StarterPack"), game:GetService("StarterPlayer"), game:GetService("SoundService") }) do
		local rows = {}
		for _, child in ipairs(service:GetChildren()) do
			local n = #child:GetDescendants() + 1
			if n >= 200 then table.insert(rows, { child.Name .. " (" .. child.ClassName .. ")", n }) end
		end
		table.sort(rows, function(a, b) return a[2] > b[2] end)
		local out = {}
		for i = 1, math.min(12, #rows) do table.insert(out, rows[i][1] .. "=" .. rows[i][2]) end
		print("[memstats] children of " .. service.Name .. " with 200+ instances: " .. table.concat(out, " | "))
	end
	local maps = workspace:FindFirstChild("ServerMaps")
	if maps then for _, m in ipairs(maps:GetChildren()) do count(m, "ServerMaps." .. m.Name) end end
end)
for i = 1, 6 do
	task.wait(15)
	report("t+" .. (i * 15))
end
