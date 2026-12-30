-- Test only: what the engine's Stats service says about occlusion culling (gfx/swocc) and the frame rate, every 10 s.
local Stats = game:GetService("Stats")
local RunService = game:GetService("RunService")
task.wait(25)
print("[cliptest] config swocc")
local function find()
	local out = {}
	local ok, list = pcall(function() return Stats:GetDescendants() end)
	if ok then
		for _, d in ipairs(list) do
			local n = d.Name:lower()
			if n:find("occ") or n:find("cull") or n:find("draw") or n:find("triangle") or n:find("render") and d.Parent and d.Parent.Name:lower():find("render") then
				local v = "?"
				for _, get in ipairs({ function() return d:GetValue() end, function() return d:GetValueString() end, function() return d.Value end }) do
					local okv, r = pcall(get)
					if okv and r ~= nil then v = r break end
				end
				table.insert(out, d.Name .. "=" .. tostring(v))
			end
		end
	end
	return out, ok and #list or -1
end
local frames = 0
RunService.RenderStepped:Connect(function() frames += 1 end)
while true do
	task.wait(10)
	local items, total = find()
	print(string.format("[swocc] fps %.1f | %d stats items; matching: %s", frames / 10, total, table.concat(items, ", "):sub(1, 900)))
	frames = 0
end
