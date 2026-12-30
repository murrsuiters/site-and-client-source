-- Test only: 30 s after the join asks the test driver to press the intro's Play button, then reports where this client sees the
-- worn accessories (handle position against the head, and the weld's C1).
local Players = game:GetService("Players")
task.wait(30)
print("[cliptest] config play")
task.wait(45)
local c = Players.LocalPlayer.Character
local head = c and c:FindFirstChild("Head")
for _, a in ipairs(c and c:GetChildren() or {}) do
	if a:IsA("Accessory") and head then
		local h = a:FindFirstChild("Handle")
		local w = h and h:FindFirstChild("AccessoryWeld")
		if h then
			local rel = head.CFrame:PointToObjectSpace(h.Position)
			print(string.format("[playprobe] %s rel=(%.2f,%.2f,%.2f) C1y=%s", a.Name, rel.X, rel.Y, rel.Z, w and string.format("%.2f", w.C1.Position.Y) or "noweld"))
		end
	end
end
