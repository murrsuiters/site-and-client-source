-- Test only (Touched): step into the spawn teleporter's beam. The server's
-- TouchScript answers by adding BodyGyro "Spin" and BodyVelocity "Rise" to the torso.
local character = script.Parent
local root = character:WaitForChild("HumanoidRootPart")
local torso = character:WaitForChild("Torso")
torso.ChildAdded:Connect(function(child) print("[tele] torso got", child.ClassName, child.Name, "Y", root.Position.Y) end)
character.ChildAdded:Connect(function(child) print("[tele] character got", child.ClassName, child.Name) end)
task.wait(3)
root.CFrame = CFrame.new(35.7, 7, 39.7)
print("[tele] in beam, Y", root.Position.Y)
for i = 1, 6 do
	task.wait(0.25)
	print("[tele] Y", root.Position.Y)
end
