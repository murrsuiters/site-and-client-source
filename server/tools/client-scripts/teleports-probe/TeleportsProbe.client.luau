-- Test only: does a real click on a Teleports-menu row move the player (with the Rooms panel open first, which must close)?
local Players = game:GetService("Players")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[tptest]", ...) end
local function center(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function click(inst, label)
	local sf = inst:FindFirstAncestorOfClass("ScrollingFrame")
	if sf then
		local delta = inst.AbsolutePosition.Y - sf.AbsolutePosition.Y
		sf.CanvasPosition = Vector2.new(0, math.max(0, sf.CanvasPosition.Y + delta - sf.AbsoluteSize.Y / 2))
		task.wait(0.4)
	end
	local c = center(inst)
	print(string.format("[uitest] click %s %d %d", label, c.X, c.Y))
	task.wait(1.5)
end
local function pos() local r = me.Character and me.Character:FindFirstChild("HumanoidRootPart") return r and r.Position end
task.wait(40)
print("[uitest] click play 648 676")
task.wait(4)
local roomsGui = gui:WaitForChild("RoomsUI", 60)
local settings = gui:WaitForChild("Settings", 30)
local tpButton, tpPanel = settings.Teleport, settings.Frame
click(roomsGui.RoomsButton, "rooms-button")
say("rooms panel visible:", tostring(roomsGui.RoomsPanel.Visible), "teleports panel visible:", tostring(tpPanel.Visible))
click(tpButton, "teleports-button")
task.wait(1)
-- (the Rooms panel keeps its place beside the Teleports one while the Teleports panel is out; sampled while it slides back)
say("after opening Teleports: rooms panel at", tostring(roomsGui.RoomsPanel.AbsolutePosition), tostring(roomsGui.RoomsPanel.AbsoluteSize), "teleports panel at", tostring(tpPanel.AbsolutePosition), tostring(tpPanel.AbsoluteSize))
print("[uitest] shot teleports-open")
task.wait(1)
local cafe
for _, c in ipairs(tpPanel.List:GetChildren()) do if c:IsA("TextButton") and c.Name == "Cafe" then cafe = c end end
local before = pos()
say("before:", tostring(before))
click(cafe, "teleport-cafe")
task.wait(8)
say("after clicking Cafe:", tostring(pos()), "moved", tostring(before and pos() and (pos() - before).Magnitude))
print("[uitest] shot teleports-after")
-- and Teleports closed again: the Rooms panel goes back to the right
click(tpButton, "teleports-button-close")
task.wait(2)
say("after closing Teleports: rooms panel at", tostring(roomsGui.RoomsPanel.AbsolutePosition), "teleports panel at", tostring(tpPanel.AbsolutePosition))
say("done")
