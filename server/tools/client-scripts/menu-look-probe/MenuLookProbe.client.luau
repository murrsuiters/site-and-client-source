-- Test only: how the game's Menu looks (frames, fonts, colours), and a screenshot of its Morph tab.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
task.wait(40)
print("[cliptest] config menulook")
task.wait(28)
local menu = gui:WaitForChild("Menu", 60)
local function c3(c) return c and string.format("%d,%d,%d", c.R * 255, c.G * 255, c.B * 255) or "?" end
local function describe(o, depth)
	local line = string.format("%s%s [%s]", string.rep("  ", depth), o.Name, o.ClassName)
	if o:IsA("GuiObject") then
		line ..= string.format(" pos=%s size=%s anchor=%s bg=%s/%.2f vis=%s z=%d", tostring(o.Position), tostring(o.Size), tostring(o.AnchorPoint), c3(o.BackgroundColor3), o.BackgroundTransparency, tostring(o.Visible), o.ZIndex)
	end
	if o:IsA("TextLabel") or o:IsA("TextButton") or o:IsA("TextBox") then line ..= string.format(" text=%q font=%s size=%d color=%s", o.Text:sub(1, 24), o.Font.Name, o.TextSize, c3(o.TextColor3)) end
	if o:IsA("UICorner") then line ..= " radius=" .. tostring(o.CornerRadius) end
	if o:IsA("UIStroke") then line ..= string.format(" stroke=%s thick=%.1f", c3(o.Color), o.Thickness) end
	if o:IsA("ScreenGui") then line ..= string.format(" enabled=%s display=%d ignoreInset=%s", tostring(o.Enabled), o.DisplayOrder, tostring(o.IgnoreGuiInset)) end
	print("[menulook] " .. line)
end
describe(menu, 0)
for _, child in ipairs(menu:GetChildren()) do
	if child:IsA("GuiObject") then
		describe(child, 1)
		if child.Name == "MorphComplex" or child.Name == "Main" or child.Name == "Morph" then
			for _, d in ipairs(child:GetChildren()) do
				describe(d, 2)
				for _, e in ipairs(d:GetChildren()) do if e:IsA("UICorner") or e:IsA("UIStroke") or e:IsA("UIGradient") or e:IsA("TextLabel") then describe(e, 3) end end
			end
		end
	end
end
-- Open it for a picture: the Menu on, the Morph tab where the game puts it.
menu.Enabled = true
local complex = menu:FindFirstChild("MorphComplex")
if complex then complex.Visible = true end
task.wait(1)
print("[cliptest] shot menu-1")
