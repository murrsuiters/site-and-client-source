-- Test only: sends a run of Rod edits (up, further up, back to 1.0 with no move) to see whether the piece comes back exactly.
local RS = game:GetService("ReplicatedStorage")
task.wait(60)
local remote = RS:WaitForChild("ReggieMorphEdit", 60)
local steps = { { 1.5, 0, 0, 0 }, { 1.5, 0.5, 0.5, 0.5 }, { 1.8, 0.5, 0.5, 0.5 }, { 1.2, 0.2, 0, 0 }, { 1, 0, 0, 0 } }
for i, s in ipairs(steps) do
	print(string.format("[seqtest] step %d: size %.2f move %.2f %.2f %.2f", i, s[1], s[2], s[3], s[4]))
	remote:FireServer("set", "Rod", s[1], s[2], s[3], s[4])
	task.wait(6)
end
