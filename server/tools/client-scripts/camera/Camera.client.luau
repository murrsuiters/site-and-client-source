local f=require(script.Follow)
local c=require(script.Cam)
while true do c.CFrame=f()task.wait()end
