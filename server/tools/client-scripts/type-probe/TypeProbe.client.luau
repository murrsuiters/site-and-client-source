-- Test only: does the keyboard reach a TextBox, spaces included? Types "Alpha Room" into the Rooms panel's name box and
-- "hello world" into the chat's input, printing what each box holds as it goes.
local Players = game:GetService("Players")
local GuiService = game:GetService("GuiService")
local UserInputService = game:GetService("UserInputService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[typetest]", ...) end
local function center(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function click(inst, label)
	local c = center(inst)
	print(string.format("[uitest] click %s %d %d", label, c.X, c.Y))
	task.wait(1.5)
end
task.wait(40)
print("[uitest] click play 648 676")
task.wait(4)
local roomsGui = gui:WaitForChild("RoomsUI", 60)
click(roomsGui.RoomsButton, "rooms-button")
task.wait(1)
local box
for _, c in ipairs(roomsGui.RoomsPanel.List:GetChildren()) do if c:IsA("TextBox") then box = c end end
say("box:", tostring(box ~= nil))
local seen = {}
UserInputService.InputBegan:Connect(function(input, processed)
	table.insert(seen, tostring(input.KeyCode) .. (processed and "(p)" or ""))
end)
click(box, "name-box")
say("focused after click:", tostring(box:IsFocused()))
print("[uitest] type Alpha Room")
for i = 1, 6 do
	task.wait(0.5)
	say("t+" .. i * 0.5, "text:", box.Text, "focused:", tostring(box:IsFocused()))
end
say("keys seen:", table.concat(seen, ","))
-- the chat's input
local input = gui.ChatGui.ChatContainer.ChatInput
click(input, "chat-input")
say("chat focused after click:", tostring(input:IsFocused()))
print("[uitest] type hello world")
for i = 1, 6 do
	task.wait(0.5)
	say("t+" .. i * 0.5, "chat text:", input.Text, "focused:", tostring(input:IsFocused()))
end
say("done")
