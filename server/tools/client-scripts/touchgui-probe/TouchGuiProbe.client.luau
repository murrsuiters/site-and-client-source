-- Test only (phone emulation, client/tools/mobile-demo): says every 2 seconds whether Roblox's touch controls (thumbstick, jump button) are there,
-- what the last input type is and whether the game menu is open.
local Players = game:GetService("Players")
local UIS = game:GetService("UserInputService")
local GuiService = game:GetService("GuiService")
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
local last = ""
while true do
	local tg = gui:FindFirstChild("TouchGui")
	local frame = tg and tg:FindFirstChild("TouchControlFrame")
	local jump = frame and frame:FindFirstChild("JumpButton")
	local stick = frame and (frame:FindFirstChild("DynamicThumbstickFrame") or frame:FindFirstChild("ThumbstickFrame"))
	local line = string.format("TouchGui=%s enabled=%s frame=%s jump=%s stick=%s lastInput=%s preferred=%s menuOpen=%s touchEnabled=%s",
		tostring(tg ~= nil), tostring(tg and tg.Enabled), tostring(frame and frame.Visible), tostring(jump and jump.Visible), tostring(stick and stick.Visible),
		tostring(UIS:GetLastInputType()), tostring(UIS.PreferredInput), tostring(GuiService.MenuIsOpen), tostring(UIS.TouchEnabled))
	if line ~= last then print("[touchgui]", line) last = line end
	task.wait(1)
end
