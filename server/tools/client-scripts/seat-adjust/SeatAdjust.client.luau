-- Seat adjust (GOATED(ECH)): either player of a sync (the one who asked and the one who was asked; also a player with their bot) can move
-- the seat both players sit on. It is switched on with "Move seats" in the Animations tab (tools/client-scripts/menu-extras: the Player attribute
-- ReggieMoveSeats). While it is on and this player sits on a sync, bot or Anchor seat (Workspace.SyncSeat_ / BotSeat_ / AnchorSeat_<name>), arrows and a
-- ring are drawn on the seat like the move and rotate handles of Roblox Studio: drag an arrow to move the seat along that direction
-- (red: sideways, green: up and down, blue: forward and back), drag the ring to turn it. A small "Reset seat" button puts it back
-- where it started. The button beside it picks what the handles move: both seats together, or only the blue or only the pink one. The server (tools/server-scripts/rooms, "Seat adjust") checks that the one asking sits on that sync or bot seat,
-- and keeps each step and the whole move small, so a drag is sent in small steps.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local folder = RS:WaitForChild("ReggieSeat", 240)
local adjust = folder and folder:WaitForChild("Adjust", 30)
if not adjust then return end

local BOX = 3 -- studs: the box the handles are drawn on
local SEND_EVERY = 0.07 -- seconds between two requests (the server takes one every 0.05)
local STEP, TURN = 1.8, 40 -- the most one request asks (studs, degrees); the server cuts it to 2 and 45
local MAX_PENDING, MAX_PENDING_TURN = 8, 180

-- The place the handles are drawn on: a part only this player has.
local part = Instance.new("Part")
part.Name = "ReggieSeatGizmo"
part.Anchored = true
part.CanCollide = false
part.CanQuery = false
part.CanTouch = false
part.CastShadow = false
part.Transparency = 1
part.Size = Vector3.new(BOX, BOX, BOX)

local NORMALS = {
	[Enum.NormalId.Right] = Vector3.new(1, 0, 0), [Enum.NormalId.Left] = Vector3.new(-1, 0, 0),
	[Enum.NormalId.Top] = Vector3.new(0, 1, 0), [Enum.NormalId.Bottom] = Vector3.new(0, -1, 0),
	[Enum.NormalId.Back] = Vector3.new(0, 0, 1), [Enum.NormalId.Front] = Vector3.new(0, 0, -1),
}
local pending = Vector3.zero -- studs still to ask for
local pendingTurn = 0 -- degrees still to ask for
local dragging = false
local dragStart = CFrame.new()
local dragOffset = Vector3.zero

local function handles(name, faces, color)
	local h = Instance.new("Handles")
	h.Name = name
	h.Style = Enum.HandlesStyle.Movement
	h.Faces = faces
	h.Color3 = color
	local last = 0
	h.MouseButton1Down:Connect(function()
		dragging, last, dragOffset, dragStart = true, 0, Vector3.zero, part.CFrame
	end)
	h.MouseDrag:Connect(function(face, distance)
		local normal = NORMALS[face]
		if not normal then return end
		local delta = distance - last
		last = distance
		dragOffset += normal * delta
		part.CFrame = dragStart + dragOffset -- (the arrows follow the mouse; the seat catches up)
		pending += normal * delta
		if pending.Magnitude > MAX_PENDING then pending = pending.Unit * MAX_PENDING end
	end)
	h.MouseButton1Up:Connect(function() dragging = false end)
	return h
end
local sideways = handles("ReggieSeatX", Faces.new(Enum.NormalId.Right, Enum.NormalId.Left), Color3.fromRGB(255, 70, 70))
local vertical = handles("ReggieSeatY", Faces.new(Enum.NormalId.Top, Enum.NormalId.Bottom), Color3.fromRGB(70, 220, 90))
local forward = handles("ReggieSeatZ", Faces.new(Enum.NormalId.Back, Enum.NormalId.Front), Color3.fromRGB(80, 120, 255))
local ring = Instance.new("ArcHandles")
ring.Name = "ReggieSeatTurn"
ring.Axes = Axes.new(Enum.Axis.Y)
ring.Color3 = Color3.fromRGB(70, 220, 90)
do
	local last = 0
	ring.MouseButton1Down:Connect(function() last = 0 dragging = true end)
	ring.MouseDrag:Connect(function(_, angle)
		local delta = math.deg(angle - last)
		last = angle
		pendingTurn = math.clamp(pendingTurn + delta, -MAX_PENDING_TURN, MAX_PENDING_TURN)
	end)
	ring.MouseButton1Up:Connect(function() dragging = false end)
end
local all = { sideways, vertical, forward, ring }
for _, h in ipairs(all) do h.Parent = gui end

-- Reset seat: the one button.
local screen = Instance.new("ScreenGui")
screen.Name = "ReggieSeatAdjust"
screen.ResetOnSpawn = false
screen.IgnoreGuiInset = true
screen.DisplayOrder = 6
screen.Enabled = false
screen.Parent = gui
local reset = Instance.new("TextButton")
reset.Name = "Reset"
reset.AnchorPoint = Vector2.new(0.5, 1)
reset.Position = UDim2.new(0.5, 0, 1, -96)
reset.Size = UDim2.fromOffset(150, 34)
reset.BackgroundColor3 = Color3.fromRGB(120, 60, 60)
reset.BackgroundTransparency = 0.1
reset.BorderSizePixel = 0
reset.Font = Enum.Font.GothamBold
reset.TextSize = 14
reset.TextColor3 = Color3.new(1, 1, 1)
reset.Text = "Reset seat"
reset.Parent = screen
Instance.new("UICorner", reset).CornerRadius = UDim.new(0, 8)
reset.MouseButton1Click:Connect(function()
	pending, pendingTurn = Vector3.zero, 0
	adjust:FireServer("reset")
end)
reset.Position = UDim2.new(0.5, 80, 1, -96)
-- What the handles move: both seats (nil), or one of them.
local target: string? = nil
local CHOICES = { { nil, "Moving: both seats", Color3.fromRGB(70, 70, 90) }, { "blueseat", "Moving: blue seat", Color3.fromRGB(50, 90, 170) }, { "pinkseat", "Moving: pink seat", Color3.fromRGB(170, 70, 130) } }
local choice = 1
local pick = reset:Clone()
pick.Name = "Which"
pick.Position = UDim2.new(0.5, -80, 1, -96)
pick.Size = UDim2.fromOffset(170, 34)
pick.Parent = screen
local function paintPick()
	local c = CHOICES[choice]
	target = c[1]
	pick.Text = c[2]
	pick.BackgroundColor3 = c[3]
end
paintPick()
pick.MouseButton1Click:Connect(function()
	pending, pendingTurn = Vector3.zero, 0
	choice = choice % #CHOICES + 1
	paintPick()
end)

-- A line that says why there are no arrows while "Move seats" is on (the seat is moved by the player who asked for the sync).
local hintScreen = Instance.new("ScreenGui")
hintScreen.Name = "ReggieSeatHint"
hintScreen.ResetOnSpawn = false
hintScreen.IgnoreGuiInset = true
hintScreen.DisplayOrder = 6
hintScreen.Enabled = false
hintScreen.Parent = gui
local hint = Instance.new("TextLabel")
hint.AnchorPoint = Vector2.new(0.5, 1)
hint.Position = UDim2.new(0.5, 0, 1, -96)
hint.Size = UDim2.fromOffset(420, 44)
hint.BackgroundColor3 = Color3.fromRGB(30, 30, 40)
hint.BackgroundTransparency = 0.15
hint.BorderSizePixel = 0
hint.Font = Enum.Font.GothamMedium
hint.TextSize = 14
hint.TextWrapped = true
hint.TextColor3 = Color3.new(1, 1, 1)
hint.Parent = hintScreen
Instance.new("UICorner", hint).CornerRadius = UDim.new(0, 8)

-- Why this player has no seat to move.
local function whyNot()
	local humanoid = me.Character and me.Character:FindFirstChildOfClass("Humanoid")
	local seat = humanoid and humanoid.SeatPart
	if not seat then return "Move seats is on, but you are not sitting on a sync seat. Ask someone for a sync, or turn Anchor on for a seat of your own." end
	return "Move seats is on, but this seat can't be moved (it is not a sync or bot seat)."
end

-- What this player sits on, if it is a seat of a sync or a bot (the one who asked and the one who was asked may both move it).
local function mySeatPart()
	local humanoid = me.Character and me.Character:FindFirstChildOfClass("Humanoid")
	local seat = humanoid and humanoid.SeatPart
	if not seat then return nil end
	local model = seat:FindFirstAncestorOfClass("Model")
	if model and model.Parent == workspace and (model.Name:sub(1, 9) == "SyncSeat_" or model.Name:sub(1, 8) == "BotSeat_" or model.Name:sub(1, 11) == "AnchorSeat_") then return seat end
	return nil
end

-- Where the handles go: the seat being moved (the one picked, or the one this player sits on for both).
local function handlePlace(seat)
	if target then
		local model = seat:FindFirstAncestorOfClass("Model")
		local one = model and model:FindFirstChild(target)
		if one and one:IsA("BasePart") then return one.Position + Vector3.new(0, 1, 0) end
	end
	return seat.Position + Vector3.new(0, 1, 0)
end

local active = false
local function show(on, seat)
	if on == active and (not on or part.Parent) then return end
	active = on
	screen.Enabled = on
	if on then
		part.CFrame = CFrame.new(handlePlace(seat))
		part.Parent = workspace
		for _, h in ipairs(all) do h.Adornee = part end
	else
		for _, h in ipairs(all) do h.Adornee = nil end
		part.Parent = nil
		dragging = false
		pending, pendingTurn = Vector3.zero, 0
	end
end

task.spawn(function()
	while true do
		local seat = me:GetAttribute("ReggieMoveSeats") == true and mySeatPart() or nil
		show(seat ~= nil, seat)
		local wanted = me:GetAttribute("ReggieMoveSeats") == true and seat == nil
		hintScreen.Enabled = wanted
		if wanted then hint.Text = whyNot() or "" end
		task.wait(0.25)
	end
end)

-- The handles stay on the seat (while no drag is going on, where it really is).
RunService.Heartbeat:Connect(function()
	if not active or dragging then return end
	local seat = mySeatPart()
	if seat then part.CFrame = CFrame.new(handlePlace(seat)) end
end)

-- What a drag asked for goes to the server a bit at a time.
task.spawn(function()
	while true do
		task.wait(SEND_EVERY)
		if active then
			if pending.Magnitude > 0.02 then
				local chunk = pending.Magnitude > STEP and pending.Unit * STEP or pending
				pending -= chunk
				adjust:FireServer("move", chunk, target)
			elseif math.abs(pendingTurn) > 0.2 then
				local chunk = math.clamp(pendingTurn, -TURN, TURN)
				pendingTurn -= chunk
				adjust:FireServer("turn", chunk, target)
			end
		end
	end
end)
