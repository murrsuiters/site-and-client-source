-- Test only (GOATED(ECH)'s map seats): stands the character on two of the
-- game's plain seats (Workspace.Seats.Seat: near-invisible Seat parts on the
-- furniture, which a script makes fully invisible while someone sits) and
-- prints, from the client, whether it sits and what the seat looks like.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
print("[mapseat] running")
local character = me.Character or me.CharacterAdded:Wait()
local folder = workspace:WaitForChild("Seats", 60)
if not folder then print("[mapseat] no Seats folder") return end
task.wait(15)
local picked = {}
for _, s in ipairs(folder:GetChildren()) do
	if s:IsA("Seat") and s.Name == "Seat" and #picked < 2 and (#picked == 0 or (s.Position - picked[1].Position).Magnitude > 20) then
		table.insert(picked, s)
	end
end
for i, seat in ipairs(picked) do
	character = me.Character
	local root = character:WaitForChild("HumanoidRootPart")
	local h = character:FindFirstChildOfClass("Humanoid")
	print(string.format("[mapseat] seat %d at %s size %s transparency %.2f cancollide %s disabled %s", i, tostring(seat.Position), tostring(seat.Size), seat.Transparency, tostring(seat.CanCollide), tostring(seat.Disabled)))
	root.CFrame = seat.CFrame + Vector3.new(0, 3, 0)
	for t = 1, 8 do
		task.wait(0.5)
		print(string.format("[mapseat] seat %d t=%.1f dist %.2f Sit %s SeatPart %s occupant %s transparency %.2f weld %s", i, t * 0.5,
			(root.Position - seat.Position).Magnitude, tostring(h.Sit), tostring(h.SeatPart and h.SeatPart.Name),
			tostring(seat.Occupant and seat.Occupant.Parent and seat.Occupant.Parent.Name), seat.Transparency, seat:FindFirstChild("SeatWeld") and "yes" or "no"))
	end
	h.Jump = true
	task.wait(4)
end
print("[mapseat] done")
