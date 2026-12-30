-- Test only (phone emulation): where TopbarPlus (the chat's show/hide button) draws, in screen pixels.
local Players = game:GetService("Players")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
task.wait(35)
local cam = workspace.CurrentCamera
print(string.format("[topbar] viewport %dx%d inset %s", cam.ViewportSize.X, cam.ViewportSize.Y, tostring(GuiService:GetGuiInset())))
for _, g in ipairs(gui:GetChildren()) do
	if g:IsA("ScreenGui") and (g.Name:lower():find("topbar") or g.Name:lower():find("icon")) then
		print(string.format("[topbar] ScreenGui %s enabled=%s ignoreInset=%s", g.Name, tostring(g.Enabled), tostring(g.IgnoreGuiInset)))
		for _, d in ipairs(g:GetDescendants()) do
			if d:IsA("GuiObject") and d.AbsolutePosition.Y < 90 and d.AbsoluteSize.X > 8 and (d:IsA("ImageButton") or d:IsA("TextButton") or d.Name:find("Widget") or d.Name:find("Holder")) then
				print(string.format("[topbar]   %s %s pos=%.0f,%.0f size=%.0fx%.0f visible=%s", d.ClassName, d:GetFullName():gsub("^.-PlayerGui%.", ""), d.AbsolutePosition.X, d.AbsolutePosition.Y, d.AbsoluteSize.X, d.AbsoluteSize.Y, tostring(d.Visible)))
			end
		end
	end
end

-- The chat window's show/hide button: where it is now, then tap it twice (the driver clicks where "[uitest] click" says) and
-- say whether the chat window was shown or hidden after each.
local chatGui = gui:FindFirstChild("ChatGui")
local container = chatGui and chatGui:FindFirstChild("ChatContainer")
local function shown() return container and container.Visible and chatGui.Enabled end
local icon
for _, d in ipairs(gui:GetDescendants()) do
	if d.Name == "ClickRegion" and d:FindFirstAncestor("Chat") and d:IsDescendantOf(gui:FindFirstChild("TopbarStandard")) and d.AbsoluteSize.X > 20 then icon = d break end
end
if icon then
	local c = icon.AbsolutePosition + icon.AbsoluteSize / 2 + GuiService:GetGuiInset()
	print(string.format("[topbar] chat icon centre at %.0f,%.0f (page pixels), chat window shown=%s", c.X, c.Y, tostring(shown())))
	for i = 1, 2 do
		print(string.format("[uitest] click chat%d %d %d", i, c.X, c.Y))
		task.wait(7)
		local img = icon:FindFirstAncestor("Chat"):FindFirstChild("IconImage", true)
		print(string.format("[topbar] after tap %d: chat window shown=%s glyph=%s transparency=%.2f", i, tostring(shown()), img and tostring(img.Image) or "-", img and img.ImageTransparency or -1))
	end
else
	print("[topbar] no chat icon found")
end

-- What the chat icon is made of (is anything visible?)
local holder = gui:FindFirstChild("TopbarStandard") and gui.TopbarStandard.Holders.Left:FindFirstChild("Chat")
if holder then
	for _, d in ipairs(holder:GetDescendants()) do
		if d:IsA("GuiObject") and d.AbsoluteSize.X > 4 then
			local extra = ""
			if d:IsA("ImageLabel") or d:IsA("ImageButton") then extra = string.format(" image=%s imgT=%.2f loaded=%s", tostring(d.Image):sub(1, 40), d.ImageTransparency, tostring(d.IsLoaded)) end
			if d:IsA("TextLabel") then extra = " text=" .. d.Text:sub(1, 20) end
			print(string.format("[topbar]   %s %s size=%.0fx%.0f bgT=%.2f bg=%s visible=%s%s", d.ClassName, d.Name, d.AbsoluteSize.X, d.AbsoluteSize.Y, d.BackgroundTransparency, tostring(d.BackgroundColor3), tostring(d.Visible), extra))
		end
	end
end
