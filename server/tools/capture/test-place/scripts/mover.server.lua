-- A server-owned, unanchored part moved by the server along a known circle,
-- for decoding server -> client physics (A1 items) against exact positions.
local part = script.Parent
part:SetNetworkOwner(nil)
local start = os.clock()
local nextPrint = 0
game:GetService("RunService").Heartbeat:Connect(function()
	local t = os.clock() - start
	local position = Vector3.new(10 * math.cos(t), 20, -40 + 10 * math.sin(t))
	part.CFrame = CFrame.new(position) * CFrame.Angles(0, t, 0)
	part.AssemblyLinearVelocity = Vector3.new(-10 * math.sin(t), 0, 10 * math.cos(t))
	if t >= nextPrint then
		nextPrint += 1
		print(string.format("[test] mover t=%.3f pos=%.3f,%.3f,%.3f yaw=%.4f", t, position.X, position.Y, position.Z, t))
	end
end)
