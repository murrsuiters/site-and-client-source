-- Test only: the bubble chat settings as the client sees them.
local TCS = game:GetService("TextChatService")
task.wait(6)
local c = TCS:FindFirstChildOfClass("BubbleChatConfiguration")
if not c then print("[bubble] no BubbleChatConfiguration") return end
for _, k in ipairs({ "Enabled", "TextSize", "TextColor3", "BackgroundColor3", "BackgroundTransparency", "FontFace", "BubbleDuration", "MaxDistance", "AdorneeName", "TailVisible" }) do
	local ok, v = pcall(function() return c[k] end)
	print("[bubble] " .. k .. " = " .. tostring(v))
end
