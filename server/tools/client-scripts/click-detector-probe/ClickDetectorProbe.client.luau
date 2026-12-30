-- Test only (ClickDetector clicks reaching the server, tools/server-scripts/chess-seats): "local" walks up to the Beach's tic-tac-toe board,
-- clicks a square with a real mouse click (through the test driver) and reads whether a mark appeared; then goes to a chess table, checks the
-- seats it needs are there, sits on the white one and clicks "Sit and Click to Start", reading its text. Lines start with "[clicktest]".
local Players = game:GetService("Players")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local say = function(...) print("[clicktest]", string.format("t=%d", DateTime.now().UnixTimestampMillis % 1000000), ...) end
local _ = me.Character or me.CharacterAdded:Wait()
if me.Name ~= "local" then task.wait(120) return end
task.wait(25)
print("[uitest] click play 648 676")
task.wait(4)
local camera = workspace.CurrentCamera
local function root() return me.Character and me.Character:FindFirstChild("HumanoidRootPart") end
local function look(at, height, back)
	camera.CameraType = Enum.CameraType.Scriptable
	camera.CFrame = CFrame.new(at + Vector3.new(0, height, back or 0.01), at)
	task.wait(1.2)
end
local function clickOn(part, label)
	local v = camera:WorldToViewportPoint(part.Position)
	say("about to click", label)
	print(string.format("[uitest] click %s-move %d %d", label, v.X, v.Y)) -- (the mouse arrives: a player hovers first)
	task.wait(3)
	say("clicking again, the mouse is already there", label)
	print(string.format("[uitest] click %s %d %d", label, v.X, v.Y))
	task.wait(3)
	say("waited after", label)
	task.wait(3)
end

-- 1. tic-tac-toe
local board = workspace:FindFirstChild("Tic Tac Toe", true)
say("tic-tac-toe board:", board and board:GetFullName() or "none")
if board then
	local square = board:FindFirstChild("Detector5")
	root().CFrame = CFrame.new(square.Position + Vector3.new(0, 3, 5))
	task.wait(1)
	look(square.Position, 7)
	local function marks()
		local n = {}
		for i = 1, 9 do
			if board["X" .. i].Transparency < 1 then table.insert(n, "X" .. i) end
			if board["O" .. i].Transparency < 1 then table.insert(n, "O" .. i) end
		end
		return #n == 0 and "none" or table.concat(n, ",")
	end
	say("marks before:", marks())
	clickOn(square, "ttt-square-5")
	say("marks after one click:", marks())
	local other = board:FindFirstChild("Detector1")
	clickOn(other, "ttt-square-1")
	say("marks after a second click:", marks())
	print("[uitest] shot tictactoe")
end

-- 2. chess
local handler
for _, d in ipairs(workspace:GetDescendants()) do
	if d:IsA("Script") and d.Name:find("^Chess Handler") then handler = d break end
end
say("chess handler:", handler and handler:GetFullName() or "none")
if handler then
	local game_ = handler.Parent
	local white, black = game_:FindFirstChild("White Seat"), game_:FindFirstChild("Black Seat")
	say("seats:", tostring(white ~= nil), tostring(black ~= nil))
	local start = game_:FindFirstChild("Manual Start")
	local function text() return start.BillboardGui.TextLabel.Text end
	say("start button text:", text())
	if white then
		root().CFrame = CFrame.new(white.Position + Vector3.new(0, 4, 0))
		task.wait(5)
		local h = me.Character:FindFirstChildOfClass("Humanoid")
		say("sitting on the white seat:", tostring(h.SeatPart ~= nil), h.SeatPart and h.SeatPart.Name or "-")
		look(start.Position, 6)
		clickOn(start, "chess-start")
		say("start button text after the click:", text())
		print("[uitest] shot chess")
	end
end
say("done")
