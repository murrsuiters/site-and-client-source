local r=script.Parent.Parent:WaitForChild("HumanoidRootPart")
return function()local p=r.Position return CFrame.new(p+Vector3.new(0,10,18),p)end
