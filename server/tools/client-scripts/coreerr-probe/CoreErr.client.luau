-- Test only: are errors thrown inside CoreScripts visible in the output?
local StarterGui = game:GetService("StarterGui")
local LogService = game:GetService("LogService")
LogService.MessageOut:Connect(function(m, t) if not m:find("^%[coreerr%]") then print("[coreerr] heard " .. tostring(t) .. " " .. m:sub(1, 200)) end end)
task.wait(8)
for name, value in pairs({ ChatMakeSystemMessage = 5, SendNotification = 5, PromptSendFriendRequest = 5, AvatarContextMenuTarget = 5, ChatWindowPosition = "x", DevConsoleVisible = "x" }) do
	local ok, err = pcall(function() StarterGui:SetCore(name, value) end)
	print("[coreerr] SetCore " .. name .. " -> " .. tostring(ok) .. " " .. tostring(err):sub(1, 120))
	task.wait(1)
end
print("[coreerr] done")
