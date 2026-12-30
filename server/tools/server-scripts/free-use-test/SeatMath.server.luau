-- Test only: a copy of the seat template is moved, turned and reset the way tools/server-scripts/rooms "Seat adjust" does it,
-- and the pink seat's place relative to the blue one is printed after each step ([seatmath]).
local ServerStorage = game:GetService("ServerStorage")
local template = ServerStorage:WaitForChild("SeatTemplate", 120)
if not template then print("[seatmath] no template") return end
local seat = template:Clone()
seat.Name = "SyncSeat_math"
seat.Parent = workspace
seat:PivotTo(CFrame.new(100, 200, 300) * CFrame.Angles(0, math.rad(90), 0))
local function show(label)
	local blue, pink = seat.blueseat, seat.pinkseat
	local rel = blue.CFrame:ToObjectSpace(pink.CFrame)
	print(string.format("[seatmath] %-12s blue %s | pink in blue's frame %.3f, %.3f, %.3f | pivot==blue %s", label, tostring(blue.Position), rel.X, rel.Y, rel.Z, tostring((seat:GetPivot().Position - blue.Position).Magnitude < 0.001)))
end
show("start")
local home = seat:GetPivot()
local here = seat:GetPivot()
seat:PivotTo(CFrame.new(here.Position + Vector3.new(0, 0, 0.5)) * here.Rotation) show("move 0.5")
here = seat:GetPivot()
seat:PivotTo(here * CFrame.Angles(0, math.rad(10), 0)) show("turn 10")
here = seat:GetPivot()
seat:PivotTo(CFrame.new(here.Position + Vector3.new(15, 0, 0)) * here.Rotation) show("move 15")
here = seat:GetPivot()
seat:PivotTo(CFrame.new(here.Position + Vector3.new(0, 6, 0)) * here.Rotation) show("up 6")
seat:PivotTo(home) show("reset")
-- The same target over and over (what a seat at its limit gets): the pink seat must not drift.
for i = 1, 14 do
	local here = seat:GetPivot()
	seat:PivotTo(CFrame.new(here.Position) * here.Rotation)
	local rel = seat.blueseat.CFrame:ToObjectSpace(seat.pinkseat.CFrame)
	print(string.format("[seatmath] same target #%d: pink in blue's frame %.6f, %.6f, %.6f", i, rel.X, rel.Y, rel.Z))
end
local r = seat:GetPivot()
print("[seatmath] pivot rotation:", r.RightVector.X, r.RightVector.Y, r.RightVector.Z, "|", r.UpVector.X, r.UpVector.Y, r.UpVector.Z, "|", r.LookVector.X, r.LookVector.Y, r.LookVector.Z)
for i = 1, 14 do
	seat:PivotTo(seat:GetPivot())
	local rel = seat.blueseat.CFrame:ToObjectSpace(seat.pinkseat.CFrame)
	print(string.format("[seatmath] PivotTo(GetPivot()) #%d: pink %.6f, %.6f, %.6f", i, rel.X, rel.Y, rel.Z))
end
