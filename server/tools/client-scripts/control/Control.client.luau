local i=require(script.Input)
local j=require(script.Jump)
local h=require(script.Hum)
while true do h:Move(i(),true)j()task.wait()end
