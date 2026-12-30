-- Test only (player-tags with the WebGPU renderer): gives this player an age and gender the way a site profile would
-- (the attributes the server sets at join), so the tag has something to show without an account; prints what the
-- tag's BillboardGui reports, then points the camera at the player's face from 9 studs and from 40 and asks the driver
-- for a screenshot each time.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[tagtest]", ...) end
local char = me.Character or me.CharacterAdded:Wait()
task.wait(tonumber(script:GetAttribute("At")) or 20)

-- GOATED's intro: a "Play" button at the bottom; click it (the driver clicks the page) until it is gone.
local function shown(d)
	while d and d ~= gui do
		if d:IsA("GuiObject") and not d.Visible then return false end
		if d:IsA("ScreenGui") and not d.Enabled then return false end
		d = d.Parent
	end
	return true
end
local function playButton()
	for _, d in ipairs(gui:GetDescendants()) do
		if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then return d end
	end
end
local tries = 0
while playButton() and tries < 40 do
	print("[uitest] click play 648 676")
	tries += 1
	task.wait(4)
end
say("intro gone after", tries, "clicks")
task.wait(10) -- the fade into the game
me:SetAttribute("ReggieAge", 24)
me:SetAttribute("ReggieGender", "Female")
local GuiService = game:GetService("GuiService")
local RS = game:GetService("ReplicatedStorage")
-- The tag as drawn now: a BillboardGui in PlayerGui (default) or a Frame in ReggieTags (screen).
local function currentTag()
	local b = gui:FindFirstChild("ReggieTag_" .. me.Name)
	if b then return b end
	local holder = gui:FindFirstChild("ReggieTags")
	return holder and holder:FindFirstChild("ReggieTag_" .. me.Name)
end
local function isOn(t)
	if t:IsA("BillboardGui") then return t.Enabled end
	return t.Visible
end
local function describe(label)
	local t = currentTag()
	local body = t and (t:FindFirstChild("Body") or t)
	say(label .. ":", t and t.ClassName or "no tag", "| attribute", tostring(RS:GetAttribute("ReggieTagsScreen")), "| texts", body and body.DisplayName.Text or "-", "/", body and body.Info.Text or "-", "| shown", tostring(t and isOn(t)))
end
describe("default")

local cam = workspace.CurrentCamera
local distance = 9
RunService.RenderStepped:Connect(function()
	local c = me.Character
	local head = c and c:FindFirstChild("Head")
	if not head then return end
	cam.CameraType = Enum.CameraType.Scriptable
	local look = head.CFrame.LookVector
	cam.CFrame = CFrame.lookAt(head.Position + look * distance + Vector3.new(0, 1.5, 0), head.Position + Vector3.new(0, 1, 0))
end)
task.wait(14)
print("[uitest] shot style-1-default")

-- The Settings switch, clicked like a player does (the Settings list scrolls: bring the row into view first).
local settings = gui:WaitForChild("Settings", 30)
local opener = settings and settings:FindFirstChild("TextButton")
local window = settings and settings:FindFirstChild("SETTINGS")
local list = window and window:FindFirstChild("ScrollingFrame")
local function click(inst, label)
	local sf = inst:FindFirstAncestorOfClass("ScrollingFrame")
	if sf then
		local delta = inst.AbsolutePosition.Y - sf.AbsolutePosition.Y
		sf.CanvasPosition = Vector2.new(0, math.max(0, sf.CanvasPosition.Y + delta - sf.AbsoluteSize.Y / 2))
		task.wait(0.4)
	end
	local c = inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset()
	print(string.format("[uitest] click %s %d %d", label, c.X, c.Y))
	task.wait(1.5)
end
if opener then click(opener, "settings") end
task.wait(1)
if list then list.CanvasPosition = Vector2.new(0, 10000) end
task.wait(0.5)
local style = list and list:FindFirstChild("zzTagStyle")
say("setting button:", style and style.Text or "missing")
if style then
	click(style, "style-to-screen")
	say("after the click:", style.Text)
	if opener then click(opener, "settings-close") end
	task.wait(12)
	describe("after switching")
	print("[uitest] shot style-2-screen")
	if opener then click(opener, "settings-open") end
	click(style, "style-back")
	say("after the second click:", style.Text)
	if opener then click(opener, "settings-close") end
	task.wait(12)
	describe("after switching back")
	print("[uitest] shot style-3-billboard")
end
-- The "Tags: On/Off" button (bottom right, above the Rooms button): look, place, and a real click.
local buttonGui = gui:FindFirstChild("ReggieTagsButton")
local tagsButton = buttonGui and buttonGui:FindFirstChild("Toggle")
local roomsButton = gui:FindFirstChild("RoomsUI") and gui.RoomsUI:FindFirstChild("RoomsButton")
say("tags button:", tagsButton and tagsButton.Text or "missing", "at", tostring(tagsButton and tagsButton.AbsolutePosition), "rooms button at", tostring(roomsButton and roomsButton.AbsolutePosition))
print("[uitest] shot button-1-on")
if tagsButton then
	click(tagsButton, "tags-button")
	task.wait(6)
	say("after clicking the button:", tagsButton.Text)
	describe("tag")
	print("[uitest] shot button-2-off")
	click(tagsButton, "tags-button-again")
	task.wait(6)
	say("after clicking again:", tagsButton.Text)
	describe("tag")
end
if roomsButton then
	click(roomsButton, "rooms-button")
	task.wait(5)
	print("[uitest] shot button-3-rooms-open")
end
say("done")
