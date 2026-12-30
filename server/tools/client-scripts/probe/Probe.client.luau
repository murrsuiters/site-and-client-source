local f=require(script.Arm)
local r=script.Parent:WaitForChild("HumanoidRootPart")
while true do task.wait(.5)f(r.Position)end
