local MODE = "check"
-- Test only (tools/client-scripts/settings-store, tools/server-scripts/settings-persist): MODE "set" taps the Settings tab's toggles, the Sunset
-- theme, Tags and Collide; both modes then print the state of each ("[settest] ..."). The phone test driver does the tapping ("[uitest] click").
local Players = game:GetService("Players")
local GuiService = game:GetService("GuiService")
local Lighting = game:GetService("Lighting")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[uitest]", ...) end
local function center(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function scrollTo(inst)
	local sf = inst:FindFirstAncestorOfClass("ScrollingFrame")
	if sf then
		local delta = inst.AbsolutePosition.Y - sf.AbsolutePosition.Y
		sf.CanvasPosition = Vector2.new(0, math.max(0, sf.CanvasPosition.Y + delta - sf.AbsoluteSize.Y / 2))
		task.wait(0.4)
	end
end
local function click(inst, label)
	scrollTo(inst)
	local c = center(inst)
	say(string.format("click %s %d %d", label, c.X, c.Y))
	task.wait(2)
end
local function path(root, ...)
	local at = root
	for _, name in ipairs({ ... }) do at = at and at:WaitForChild(name, 60) end
	return at
end

-- After the intro's Play (the driver taps it).
local camera = workspace.CurrentCamera
local waited = 0
while camera.CameraType == Enum.CameraType.Scriptable and waited < 400 do task.wait(1) waited += 1 end
task.wait(8)

local settings = path(gui, "Settings")
local row = path(settings, "SETTINGS", "ScrollingFrame")
local themes = path(gui, "ThemesGui")

if MODE == "set" then
	path(settings, "SETTINGS").Position = UDim2.new(0.397, 0, 0.254, 0) -- (what the Settings button does: its own tap handler needs a mouse)
	task.wait(2)
	click(path(row, "Seats"), "seats")
	click(path(row, "AutoSeat"), "autoseat")
	click(path(row, "Sound"), "sound")
	click(path(row, "UIHoverSounds"), "hoversounds")
	click(path(row, "Arousal Meter"), "arousal")
	path(settings, "SETTINGS").Position = UDim2.new(0.397, 0, -0.5, 0)
	click(path(themes, "ThemesButton"), "themes-open")
	local sunset = path(themes, "ThemesFrame")
	local sunsetButton
	for _ = 1, 20 do
		for _, d in ipairs(sunset:GetDescendants()) do if d:IsA("TextButton") and d.Name == "SunsetButton" then sunsetButton = d end end
		if sunsetButton then break end
		task.wait(0.5)
	end
	if sunsetButton then click(sunsetButton, "theme-sunset") end
	click(path(themes, "ThemesButton"), "themes-close")
	local tags = path(gui, "ReggieTagsButton", "Toggle")
	click(tags, "tags")
	click(path(settings, "Collide"), "collide")
	task.wait(6)
end

local function state(label)
	local seats = row:FindFirstChild("Seats")
	local auto = row:FindFirstChild("AutoSeat")
	local sound = row:FindFirstChild("Sound")
	local arousal = row:FindFirstChild("Arousal Meter")
	local hover = gui:FindFirstChild("UIHoverSounds")
	local tags = gui:FindFirstChild("ReggieTagsButton") and gui.ReggieTagsButton:FindFirstChild("Toggle")
	local function rgb(c) return c and string.format("%d,%d,%d", c.R * 255, c.G * 255, c.B * 255) or "?" end
	print(string.format("[settest] %s: seats=%q autoseat=%s sound=%q hoverDisabled=%s arousal=%s clockTime=%.0f tags=%q collideOff=%s collideText=%q",
		label, seats and seats.Text or "?", rgb(auto and auto.BackgroundColor3), sound and sound.Text or "?", tostring(hover and hover.Disabled), rgb(arousal and arousal.BackgroundColor3), Lighting.ClockTime,
		tags and tags.Text or "?", tostring(me:GetAttribute("ReggieNoCollide")), settings:FindFirstChild("Collide") and settings.Collide.Text or "?"))
end
for i = 1, 4 do
	state(MODE .. " +" .. (i * 5) .. "s")
	task.wait(5)
end
