-- Test only (Seat:Sit from a server script): where the client has its character relative to the seat.
local player = game:GetService("Players").LocalPlayer
local seat
for _ = 1, 120 do
	local m = workspace:FindFirstChild("SeatTest")
	seat = m and m:FindFirstChild("TestSeat")
	if seat then break end
	task.wait(0.5)
end
if not seat then print("[seatprobe] no seat") return end
for i = 1, 12 do
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if root and humanoid then
		print(string.format("[seatprobe] t=%.1f distance %.1f Sit %s SeatPart %s state %s", i * 0.5, (root.Position - seat.Position).Magnitude, tostring(humanoid.Sit), tostring(humanoid.SeatPart and humanoid.SeatPart.Name), tostring(humanoid:GetState())))
	end
	task.wait(0.5)
end
