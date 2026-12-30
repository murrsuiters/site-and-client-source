local p=game:GetService("Players").LocalPlayer
local b=p:WaitForChild("Backpack")
task.wait(8)
local n={}
for _,t in b:GetChildren() do n[#n+1]=t.Name end
print("[starter] backpack",#n,table.concat(n,","))
