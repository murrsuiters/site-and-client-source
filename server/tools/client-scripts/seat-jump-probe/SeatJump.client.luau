local player = game:GetService("Players").LocalPlayer
local seat
for _ = 1, 160 do seat = workspace:FindFirstChild("TestSeat") if seat then break end task.wait(0.5) end
if not seat then print("[seatprobe] no seat") return end
for i = 1, 40 do
	local c = player.Character
	local root = c and c:FindFirstChild("HumanoidRootPart")
	local h = c and c:FindFirstChildOfClass("Humanoid")
	if root and h then print(string.format("[seatprobe] t=%.1f dist %.2f Sit %s SeatPart %s state %s weld %s", i * 0.5, (root.Position - seat.Position).Magnitude, tostring(h.Sit), tostring(h.SeatPart and h.SeatPart.Name), tostring(h:GetState()), seat:FindFirstChild("SeatWeld") and "yes" or "no")) end
	task.wait(0.5)
end
