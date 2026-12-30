-- Test only (player-tags screenshots): after the intro, the camera faces this
-- player's character from a few studs away, then backs off to 40 studs.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
task.wait(tonumber(script:GetAttribute("At")) or 62)
local cam = workspace.CurrentCamera
local distance = 9
RunService.RenderStepped:Connect(function()
	local c = Players.LocalPlayer.Character
	local head = c and c:FindFirstChild("Head")
	if not head then return end
	cam.CameraType = Enum.CameraType.Scriptable
	local look = head.CFrame.LookVector
	cam.CFrame = CFrame.lookAt(head.Position + look * distance + Vector3.new(0, 1.5, 0), head.Position + Vector3.new(0, 1, 0))
end)
task.wait(10)
distance = 40
