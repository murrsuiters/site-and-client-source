-- Touch screens: a TextBox with Active = false doesn't keep a touch, so Roblox's touch controls under it (the thumbstick area,
-- PlayerGui.TouchGui) take the tap and the box never gets the focus. GOATED(ECH)'s chat box ("Press '/ ' to chat.",
-- ChatGui.ChatContainer.ChatInput, Active off, over the thumbstick area) did nothing on phones while its other boxes worked; a
-- mouse click on a computer focuses it either way. Every TextBox of the player's GUI is made Active on a touch screen. Checked
-- every 2 seconds (GUIs come and go, respawns).
local Players = game:GetService("Players")
local UserInputService = game:GetService("UserInputService")
if not UserInputService.TouchEnabled or UserInputService.KeyboardEnabled then
	return
end
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")

local function check()
	for _, box in ipairs(gui:GetDescendants()) do
		if box:IsA("TextBox") and not box.Active then
			box.Active = true
			print("[touch-textboxes] " .. box:GetFullName() .. " made Active (a tap on it reaches it)")
		end
	end
end

while true do
	pcall(check)
	task.wait(2)
end
