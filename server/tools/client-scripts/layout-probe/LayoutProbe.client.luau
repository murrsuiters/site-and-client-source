-- Test-only: lists every visible button and frame that is on the right and bottom edges of the screen (name, position, size).
local Players = game:GetService("Players")
local UIS = game:GetService("UserInputService")
local player = Players.LocalPlayer
local gui = player:WaitForChild("PlayerGui")
task.wait(40)
local cam = workspace.CurrentCamera
print(("[layout] viewport %s touch %s keyboard %s"):format(tostring(cam.ViewportSize), tostring(UIS.TouchEnabled), tostring(UIS.KeyboardEnabled)))
for _, sg in ipairs(gui:GetChildren()) do
	if sg:IsA("ScreenGui") then
		print(("[layout] ScreenGui %s enabled=%s order=%d resetOnSpawn=%s inset=%s"):format(sg.Name, tostring(sg.Enabled), sg.DisplayOrder, tostring(sg.ResetOnSpawn), tostring(sg.IgnoreGuiInset)))
		for _, d in ipairs(sg:GetDescendants()) do
			if d:IsA("GuiObject") and d.Visible and (d:IsA("GuiButton") or d:IsA("Frame") or d:IsA("ScrollingFrame")) and d.AbsoluteSize.X > 4 then
				local p, s = d.AbsolutePosition, d.AbsoluteSize
				if (d.Parent == sg or d:IsA("GuiButton")) and (p.X > 600 or p.X + s.X > 700) and p.Y > -10 and s.Y < 400 then
					print(("[layout]   %s | pos %d,%d size %d,%d"):format((d:GetFullName():gsub("^.-PlayerGui%.", "")), p.X, p.Y, s.X, s.Y))
				end
			end
		end
	end
end
