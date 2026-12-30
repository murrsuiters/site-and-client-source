local u=game:GetService("UserInputService")
return function(k)return u:IsKeyDown(Enum.KeyCode[k])and 1 or 0 end
