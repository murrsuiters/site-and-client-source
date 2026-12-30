-- Test only: sets a throb on the Rod and reports how much its biggest part's size swings, then switches the throb off.
local RS = game:GetService("ReplicatedStorage")
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local function measure(label, secs)
	local lo, hi = math.huge, 0
	local t0 = os.clock()
	while os.clock() - t0 < secs do
		local rod = me.Character and me.Character:FindFirstChild("Rod")
		if rod then
			for _, d in ipairs(rod:GetDescendants()) do
				if d:IsA("BasePart") and d.Transparency < 1 then
					local m = d.Size.Magnitude
					lo, hi = math.min(lo, m), math.max(hi, m)
					break
				end
			end
		end
		task.wait(0.03)
	end
	print(string.format("[throbtest] %s: first visible rod part size %.3f .. %.3f", label, lo, hi))
end
task.wait(60)
local remote = RS:WaitForChild("ReggieMorphEdit", 60)
measure("no throb", 3)
remote:FireServer("set", "Rod", 1, 0, 0, 0, 0.3, 1)
task.wait(1.5)
measure("throb 30% 1/s", 4)
remote:FireServer("set", "Rod", 1.5, 0, 0, 0, 0.1, 2)
task.wait(1.5)
measure("size 1.5, throb 10% 2/s", 4)
remote:FireServer("set", "Rod", 1.5, 0, 0, 0, 0, 1)
task.wait(1.5)
measure("size 1.5, throb off", 3)
remote:FireServer("reset", "Rod")
task.wait(1.5)
measure("reset", 3)
