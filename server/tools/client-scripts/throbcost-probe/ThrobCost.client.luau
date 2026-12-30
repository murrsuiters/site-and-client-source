-- Test only: what morph-throb's per-frame work costs on this client: 40 copies of a MeshPart from the map, welded to
-- the character's torso, resized (and their welds moved) every frame like a throbbing piece, timed with os.clock.
local RunService = game:GetService("RunService")
local Players = game:GetService("Players")
local me = Players.LocalPlayer
task.wait(25)
print("[cliptest] config throbcost")
task.wait(35)
local source
for _, d in ipairs(workspace:GetDescendants()) do
	if d:IsA("MeshPart") and d.Size.Magnitude > 1 and d.Size.Magnitude < 20 then source = d break end
end
local torso = me.Character and (me.Character:FindFirstChild("Torso") or me.Character:FindFirstChild("HumanoidRootPart"))
if not source or not torso then print("[throbcost] no mesh part or torso") return end
local parts = {}
for i = 1, 40 do
	local p = source:Clone()
	for _, c in ipairs(p:GetChildren()) do c:Destroy() end
	p.Anchored = false
	p.CanCollide = false
	p.Massless = true
	p.Parent = me.Character
	local w = Instance.new("Weld")
	w.Part0, w.Part1 = torso, p
	w.C0 = CFrame.new(0, 0, -1 - i * 0.05)
	w.Parent = p
	table.insert(parts, { p, p.Size, w, w.C0 })
end
local function run(label, resize, seconds)
	local cost, frames = 0, 0
	local conn = RunService.RenderStepped:Connect(function()
		local t0 = os.clock()
		if resize then
			local k = 1 + 0.3 * (0.5 + 0.5 * math.sin(os.clock() * 2 * math.pi))
			for _, e in ipairs(parts) do
				e[1].Size = e[2] * k
				e[3].C0 = CFrame.new(e[4].Position * k) * e[4].Rotation
			end
		end
		cost += os.clock() - t0
		frames += 1
	end)
	local start, n0 = os.clock(), 0
	task.wait(seconds)
	conn:Disconnect()
	local wall = os.clock() - start
	print(string.format("[throbcost] %s: %d frames in %.1f s (%.1f fps), resize work %.2f ms a frame (%.3f ms a part)",
		label, frames, wall, frames / wall, cost / math.max(frames, 1) * 1000, cost / math.max(frames, 1) * 1000 / #parts))
end
run("still", false, 15)
run("throbbing 40 parts", true, 15)
run("still again", false, 15)
