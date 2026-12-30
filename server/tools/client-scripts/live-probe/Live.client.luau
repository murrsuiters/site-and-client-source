local p=game:GetService("Players").LocalPlayer
local s=p:WaitForChild("leaderstats",20)
print("[live] leaderstats",s and #s:GetChildren(),s and s:FindFirstChildOfClass("IntValue"))
workspace.ChildAdded:Connect(function(c)print("[live] added",c:GetFullName())end)
workspace.ChildRemoved:Connect(function(c)print("[live] removed",c.Name)end)
