-- Test only (tools/client-scripts/menu-extras): clicks the Settings button, the two toggles and the Anchor button, and
-- measures a solo animation's drift with and without the anchor. The test driver does the clicking: "[uitest] click <name>
-- <x> <y>" lines are clicked at those page pixels, "[uitest] shot <name>" takes a screenshot.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local char = me.Character or me.CharacterAdded:Wait()
local say = function(...) print("[uitest]", ...) end

-- Where an element is on the page: AbsolutePosition is measured from below the top bar (GuiInset), whatever IgnoreGuiInset says.
local function center(inst)
	return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset()
end
-- (A scrolling list: bring the element into its view first, as a player would scroll.)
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
	task.wait(1.5)
end

task.wait(30)
say("ready")
do
	local g = gui:WaitForChild("Settings", 30)
	say("calibration: viewport", tostring(workspace.CurrentCamera.ViewportSize), "inset", tostring(GuiService:GetGuiInset()), "Settings gui AbsoluteSize", tostring(g and g.AbsoluteSize), "IgnoreGuiInset", tostring(g and g.IgnoreGuiInset))
end
say("click play 648 676") -- GOATED's intro screen
task.wait(3)

-- Settings tab
local settings = gui:WaitForChild("Settings", 30)
local opener = settings and settings:FindFirstChild("TextButton")
local window = settings and settings:FindFirstChild("SETTINGS")
local list = window and window:FindFirstChild("ScrollingFrame")
say("settings gui:", tostring(settings ~= nil), "window", tostring(window ~= nil), "list", tostring(list ~= nil))
if opener then click(opener, "settings") end
task.wait(1)
say("settings window position", tostring(window and window.Position))
if list then
	local names = {}
	for _, c in ipairs(list:GetChildren()) do if c:IsA("TextButton") then table.insert(names, c.Name .. "=" .. c.Text) end end
	say("settings buttons:", table.concat(names, " | "))
	list.CanvasPosition = Vector2.new(0, 10000)
	task.wait(0.5)
end
local bulge = list and list:FindFirstChild("zzStomachBulge")
local crop = list and list:FindFirstChild("zzRodCropping")
say("toggles exist:", tostring(bulge ~= nil), tostring(crop ~= nil))
say("shot settings-open")
task.wait(1)
if bulge then
	say("bulge before:", bulge.Text, tostring(RS:GetAttribute("BodyClipBulge")))
	click(bulge, "bulge")
	say("bulge after click:", bulge.Text, tostring(RS:GetAttribute("BodyClipBulge")))
end
if crop then
	say("crop before:", crop.Text, tostring(RS:GetAttribute("BodyClipCrop")))
	click(crop, "crop")
	say("crop after click:", crop.Text, tostring(RS:GetAttribute("BodyClipCrop")))
end
say("shot settings-toggled")
task.wait(1)
if bulge then click(bulge, "bulge-back") end
if crop then click(crop, "crop-back") end
say("restored:", tostring(RS:GetAttribute("BodyClipBulge")), tostring(RS:GetAttribute("BodyClipCrop")))
if opener then click(opener, "settings-close") end

-- Animations tab (shown by force: the game's own menu button would do it)
local menu = gui:WaitForChild("Menu", 30)
local panel = menu and menu:FindFirstChild("Animation")
local anchorButton = panel and panel:FindFirstChild("AnchorButton")
say("anchor button exists:", tostring(anchorButton ~= nil))
if panel then
	panel.Visible = true
	panel.Position = UDim2.new(0.994, 0, 0.324, 0)
	task.wait(1)
end
say("shot animations-tab")

local function root() return me.Character and me.Character:FindFirstChild("HumanoidRootPart") end
local api = RS:WaitForChild("LocalScriptAPI")
local function solo(name)
	api.StopAnimationOnHumanoid:FireServer(me.Character.Humanoid)
	task.wait(0.5)
	pcall(function() api.PlayAnimation:InvokeServer(name, me.Character) end)
end
local function drift(label, seconds)
	local r = root()
	local before = r.Position
	task.wait(seconds)
	r = root()
	say(string.format("drift %s: %.2f studs in %d s (anchored=%s)", label, (r.Position - before).Magnitude, seconds, tostring(r.Anchored)))
end
-- The drift is a push the animation gives the character; walking forward is the same kind of push, and easy to make.
local RunService = game:GetService("RunService")
local pushing = false
RunService.Heartbeat:Connect(function()
	local r = me.Character and me.Character:FindFirstChild("HumanoidRootPart")
	if pushing and r and not r.Anchored then r.AssemblyLinearVelocity = Vector3.new(0, 0, -10) end
end)
local names = { "Sway", "Twerk", "Wiggle" }
for _, name in ipairs(names) do
	solo(name)
	pushing = true
	drift("OFF (pushed) " .. name, 5)
	pushing = false
end
if anchorButton then
	click(anchorButton, "anchor")
	say("anchor clicked:", anchorButton.Text, "anchored=" .. tostring(root().Anchored))
	say("shot anchor-on")
	for _, name in ipairs(names) do
		solo(name)
		pushing = true
		drift("ON (pushed) " .. name, 5)
		pushing = false
	end
	click(anchorButton, "anchor-off")
	say("anchor clicked again:", anchorButton.Text, "anchored=" .. tostring(root().Anchored))
end
say("done")
