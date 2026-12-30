-- GOATED(ECH): takes out the "cum customisation" button (PlayerGui.Vignette.Toggle). It stays hidden if the game shows it again,
-- and a re-made Vignette gui (a respawn) is handled too. The game's own settings (amount, size, colour) keep their defaults.
local Players = game:GetService("Players")
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")

local hidden = setmetatable({}, { __mode = "k" })
local function isTheButton(d)
	return d.Name == "Toggle" and d:IsA("GuiButton") and d.Parent and d.Parent.Name == "Vignette"
		and d:IsA("TextButton") and d.Text:lower():find("customi[sz]ation") ~= nil
end
local function hide(button)
	if hidden[button] then return end
	hidden[button] = true
	button.Visible = false
	button:GetPropertyChangedSignal("Visible"):Connect(function()
		if button.Visible then button.Visible = false end
	end)
	-- (the text can arrive after the button does)
end
local function look(d)
	if isTheButton(d) then hide(d) end
end
for _, d in ipairs(gui:GetDescendants()) do look(d) end
gui.DescendantAdded:Connect(function(d)
	look(d)
	if d.Name == "Toggle" and d:IsA("TextButton") and d.Parent and d.Parent.Name == "Vignette" then
		d:GetPropertyChangedSignal("Text"):Connect(function() look(d) end)
	end
end)
