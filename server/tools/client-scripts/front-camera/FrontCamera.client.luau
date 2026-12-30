-- Screenshot helper: after the character loads, holds the camera in front of
-- it (avatar checks). CHARACTER_SCRIPTS=front-camera.
local character = script.Parent
local root = character:WaitForChild("HumanoidRootPart")
local head = character:WaitForChild("Head")
task.wait(1)
local camera = workspace.CurrentCamera
camera.CameraType = Enum.CameraType.Scriptable
game:GetService("RunService").RenderStepped:Connect(function()
	local look = root.CFrame.LookVector
	local target = head.Position - Vector3.new(0, 1.2, 0)
	camera.CFrame = CFrame.lookAt(target + look * 7 + Vector3.new(0, 0.8, 0), target)
end)
