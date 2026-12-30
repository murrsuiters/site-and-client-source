-- Test only: do StyleSheets apply in this client? (the new top bar is styled with them)
local Players = game:GetService("Players")
local gui = Instance.new("ScreenGui")
gui.Name = "StyleProbe"
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")
local ok, err = pcall(function()
	local sheet = Instance.new("StyleSheet")
	local rule = Instance.new("StyleRule")
	rule.Selector = ".big"
	rule:SetProperty("Size", UDim2.fromOffset(123, 45))
	rule:SetProperty("BackgroundColor3", Color3.new(1, 0, 0))
	rule.Parent = sheet
	sheet.Parent = gui
	local link = Instance.new("StyleLink")
	link.StyleSheet = sheet
	link.Parent = gui
	local frame = Instance.new("Frame")
	frame.Position = UDim2.fromOffset(500, 5)
	frame:AddTag("big")
	frame.Parent = gui
	for i = 1, 5 do
		task.wait(2)
		print("[style] size", frame.AbsoluteSize, "styled", frame:GetStyled("Size"))
	end
end)
print("[style] done", ok, err)
