-- An FPS readout just right of the game's clock (GOATED(ECH)'s "10:58 AM" in the bottom left), in the clock's own font and size.
-- The clock is found by its text; a new one (the GUI is made again after a respawn) is found again.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
local CLOCK = "^%d%d?:%d%d%s*[AaPp][Mm]$"

local clock, label
local frames, since = 0, os.clock()

local function find()
	for _, d in ipairs(gui:GetDescendants()) do
		if d:IsA("TextLabel") and d.Name ~= "ReggieFps" and string.match(d.Text, CLOCK) then return d end
	end
	return nil
end

local function make(c)
	local l = Instance.new("TextLabel")
	l.Name = "ReggieFps"
	l.BackgroundTransparency = 1
	l.Font = c.Font
	l.FontFace = c.FontFace
	l.TextSize = c.TextSize
	l.TextScaled = c.TextScaled
	l.TextColor3 = c.TextColor3
	l.TextStrokeColor3 = c.TextStrokeColor3
	l.TextStrokeTransparency = c.TextStrokeTransparency
	l.TextTransparency = c.TextTransparency
	l.TextXAlignment = Enum.TextXAlignment.Left
	l.TextYAlignment = c.TextYAlignment
	l.AnchorPoint = c.AnchorPoint
	l.Size = c.Size
	l.ZIndex = c.ZIndex
	l.LayoutOrder = c.LayoutOrder + 1
	l.Text = ""
	l.Parent = c.Parent
	return l
end

-- just right of the clock's text, whatever its alignment
local function place()
	if clock.Parent and clock.Parent:FindFirstChildWhichIsA("UIGridStyleLayout") then return end
	local w, bw = clock.AbsoluteSize.X, clock.TextBounds.X
	local right = clock.TextXAlignment == Enum.TextXAlignment.Left and bw
		or clock.TextXAlignment == Enum.TextXAlignment.Right and w
		or (w + bw) / 2
	label.Position = clock.Position + UDim2.fromOffset(right + 14, 0)
end

RunService.RenderStepped:Connect(function() frames += 1 end)

while true do
	if not (clock and clock.Parent and clock:IsDescendantOf(gui)) then
		if label then label:Destroy() label = nil end
		clock = find()
		if clock then label = make(clock) end
	end
	local now = os.clock()
	if label then
		local fps = math.floor(frames / math.max(now - since, 1e-3) + 0.5)
		label.Text = fps .. " FPS"
		label.TextColor3 = fps >= 50 and clock.TextColor3 or fps >= 30 and Color3.fromRGB(255, 210, 90) or Color3.fromRGB(255, 90, 90)
		label.Visible = clock.Visible
		place()
	end
	frames, since = 0, now
	task.wait(clock and 0.5 or 5)
end
