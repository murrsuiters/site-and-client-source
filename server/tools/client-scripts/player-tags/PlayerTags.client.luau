-- Name tags (games with tags on in the admin panel; PLAYER_TAGS): each player's
-- display name and, from their site profile, their age and gender (the Player's
-- ReggieAge and ReggieGender attributes, set when they join; and "Free use" for ReggieFreeUse), above their head at
-- full size up close and smaller the further the camera is (never bigger than up
-- close, so zooming out can't make a tag grow next to its player). The
-- "Tags" button hides every tag on this screen (for recording) and shows them again.
-- Drawn as a screen GUI moved over each head every frame (this client draws no text inside BillboardGuis). A tag partly behind
-- a wall shows only the part that is not.
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local shown = true
local tags = {}
local PINK = Color3.fromRGB(255, 128, 196)
local RED = Color3.fromRGB(255, 82, 82)

-- The tag's second line, and whether the age in it is under 18.
local function info(player)
	local parts = {}
	local age = player:GetAttribute("ReggieAge")
	local minor = false
	if type(age) == "number" and age >= 16 then
		table.insert(parts, tostring(math.floor(age)))
		minor = age < 18
	end
	local gender = player:GetAttribute("ReggieGender")
	if type(gender) == "string" and gender ~= "" then table.insert(parts, gender) end
	-- Top / Switch / Bottom (the account's profile, 18 and over only).
	local preference = player:GetAttribute("ReggiePreference")
	if type(preference) == "string" and preference ~= "" then table.insert(parts, preference) end
	-- Free use (the account's setting, 18+ only: any sync request is accepted at once).
	if player:GetAttribute("ReggieFreeUse") == true then table.insert(parts, "Free use") end
	return table.concat(parts, " · "), minor
end

local function label(parent, name, y, height, color, size, font)
	local t = Instance.new("TextLabel")
	t.Name = name
	t.BackgroundTransparency = 1
	t.Size = UDim2.new(1, 0, 0, height)
	t.Position = UDim2.fromOffset(0, y)
	t.Font = font
	t.TextSize = size
	t.TextColor3 = color
	t.TextStrokeColor3 = Color3.new(0, 0, 0)
	t.TextStrokeTransparency = 0.35
	t.Parent = parent
	return t
end

local MAX_DISTANCE = 150 -- studs; further away no tag
local HEIGHT = 2.4 -- studs above the head's middle: the middle of the tag
-- Size on screen: 1 (260x48 pixels) up to NEAR studs from the camera, then in proportion to 1 / distance (the way a thing
-- in the world shrinks), but never below FAR_SCALE so far-off tags can still be read.
local NEAR = 14
local FAR_SCALE = 0.45

local RS = game:GetService("ReplicatedStorage")

local holder = Instance.new("ScreenGui")
holder.Name = "ReggieTags"
holder.ResetOnSpawn = false
holder.IgnoreGuiInset = true
holder.DisplayOrder = 4
holder.Parent = gui
local heads = {} -- player -> the Head their tag follows
local bodies = {} -- player -> the Frame with the tag's lines (inside its root: a Frame that clips it to the part that is in view)

local function refresh(player)
	local root, body = tags[player], bodies[player]
	if not root then return end
	body:FindFirstChild("DisplayName").Text = player.DisplayName
	local text, minor = info(player)
	local line = body:FindFirstChild("Info")
	line.Text = text
	line.TextColor3 = PINK -- (an age under 18 used to be red: no longer)
	line.Visible = text ~= ""
end

local function remove(player)
	if tags[player] then tags[player]:Destroy() end
	tags[player], heads[player], bodies[player] = nil, nil, nil
end

local function attach(player, character)
	remove(player)
	local head = character:WaitForChild("Head", 15)
	if not head or character ~= player.Character then return end
	-- root: clips the tag to the part of it that is not behind a wall (placed and sized every frame); body: the tag itself.
	local root = Instance.new("Frame")
	root.BackgroundTransparency = 1
	root.ClipsDescendants = true
	root.Visible = false
	root.Parent = holder
	local body = Instance.new("Frame")
	body.AnchorPoint = Vector2.new(0.5, 0.5)
	body.Parent = root
	root.Name = "ReggieTag_" .. player.Name
	body.Name = "Body"
	body.BackgroundTransparency = 1
	-- In pixels; the UIScale makes it smaller with distance.
	body.Size = UDim2.fromOffset(260, 48)
	local scale = Instance.new("UIScale")
	scale.Name = "DistanceScale"
	scale.Parent = body
	label(body, "DisplayName", 0, 24, Color3.new(1, 1, 1), 20, Enum.Font.GothamBold)
	label(body, "Info", 24, 20, PINK, 16, Enum.Font.GothamMedium)
	tags[player], bodies[player], heads[player] = root, body, head
	-- Roblox's own name over the head would say it twice.
	local humanoid = character:FindFirstChildOfClass("Humanoid") or character:WaitForChild("Humanoid", 5)
	if humanoid then humanoid.DisplayDistanceType = Enum.HumanoidDisplayDistanceType.None end
	refresh(player)
end

local function watch(player)
	if player.Character then task.spawn(attach, player, player.Character) end
	player.CharacterAdded:Connect(function(character) attach(player, character) end)
	for _, name in ipairs({ "ReggieAge", "ReggieGender", "ReggiePreference", "ReggieFreeUse" }) do
		player:GetAttributeChangedSignal(name):Connect(function() refresh(player) end)
	end
	player:GetPropertyChangedSignal("DisplayName"):Connect(function() refresh(player) end)
end
for _, player in ipairs(Players:GetPlayers()) do watch(player) end
Players.PlayerAdded:Connect(watch)
Players.PlayerRemoving:Connect(remove)

-- Is something solid between the camera and this point? Players, and parts you can walk through or see through (not
-- collidable, or nearly invisible), don't count; terrain and walls do.
local rayParams = RaycastParams.new()
rayParams.FilterType = Enum.RaycastFilterType.Exclude
local function blocked(origin, target, ignore)
	local direction = target - origin
	local list = ignore -- (copied only when a see-through part has to be added: no table made per point)
	for _ = 1, 5 do
		rayParams.FilterDescendantsInstances = list
		local hit = workspace:Raycast(origin, direction, rayParams)
		if not hit then return false end
		local part = hit.Instance
		if part:IsA("Terrain") or (part.CanCollide and part.Transparency < 0.9) then return true end
		if list == ignore then list = table.clone(ignore) end
		table.insert(list, part)
	end
	return false
end

-- The tag is 260 x 48 pixels at scale 1. Which part of it (in the tag's own pixels, 0..260 x 0..48) can be seen from the
-- camera: a grid of points over the tag is each tested against the walls, and what is shown is the box around the points
-- that are free. Returns x0, y0, x1, y1 or nil when none is.
local COLS, ROWS = 10, 4
local function visibleBox(camera, ignore, cx, cy, scale, depth)
	local origin = camera.CFrame.Position
	local look = camera.CFrame.LookVector
	local w, h = 260 * scale, 48 * scale
	local function free(u, v) -- u, v in 0..1 across the tag
		local ray = camera:ViewportPointToRay(cx - w / 2 + u * w, cy - h / 2 + v * h)
		local dir = ray.Direction.Unit
		return not blocked(origin, origin + dir * (depth / math.max(dir:Dot(look), 0.05)), ignore)
	end
	-- Most tags are fully in view or fully hidden: five points tell.
	local corners = free(0.02, 0.02) and 1 or 0
	corners += free(0.98, 0.02) and 1 or 0
	corners += free(0.02, 0.98) and 1 or 0
	corners += free(0.98, 0.98) and 1 or 0
	corners += free(0.5, 0.5) and 1 or 0
	if corners == 5 then return 0, 0, 260, 48 end
	local x0, y0, x1, y1
	for i = 0, COLS - 1 do
		for j = 0, ROWS - 1 do
			if free((i + 0.5) / COLS, (j + 0.5) / ROWS) then
				local ax, bx, ay, by = i / COLS * 260, (i + 1) / COLS * 260, j / ROWS * 48, (j + 1) / ROWS * 48
				x0, y0 = math.min(x0 or ax, ax), math.min(y0 or ay, ay)
				x1, y1 = math.max(x1 or bx, bx), math.max(y1 or by, by)
			end
		end
	end
	return x0, y0, x1, y1
end

-- Every frame: each tag's size follows its distance and it is put over the head (hidden off screen, behind the camera, too
-- far, or entirely behind a wall; the part behind a wall is cut off).
local BOX_EVERY = 0.15
local boxes = setmetatable({}, { __mode = "k" }) -- player -> { at = time, x0, y0, x1, y1 }
RunService.RenderStepped:Connect(function()
	local camera = workspace.CurrentCamera
	if not camera then return end
	local now = os.clock()
	local ignore = {}
	for _, p in ipairs(Players:GetPlayers()) do
		if p.Character then table.insert(ignore, p.Character) end
	end
	for player, root in pairs(tags) do
		local head, body = heads[player], bodies[player]
		local visible = false
		if head and head.Parent then
			local distance = (head.Position - camera.CFrame.Position).Magnitude
			local scale = math.clamp(NEAR / math.max(distance, 0.1), FAR_SCALE, 1)
			local scaler = body:FindFirstChild("DistanceScale")
			if scaler then scaler.Scale = scale end
			if shown then
				local point, onScreen = camera:WorldToViewportPoint(head.Position + Vector3.new(0, HEIGHT, 0))
				if onScreen and point.Z > 0 and distance <= MAX_DISTANCE then
					local cx, cy = math.floor(point.X + 0.5), math.floor(point.Y + 0.5)
					-- Which part of the tag shows is worked out again at most every BOX_EVERY seconds per tag (5 to 45 raycasts
					-- each time); in between the tag follows the head with the box it had.
					local box = boxes[player]
					if not box or now - box.at >= BOX_EVERY then
						local bx0, by0, bx1, by1 = visibleBox(camera, ignore, cx, cy, scale, point.Z)
						box = { at = now - math.random() * 0.03, bx0, by0, bx1, by1 }
						boxes[player] = box
					end
					local x0, y0, x1, y1 = box[1], box[2], box[3], box[4]
					if x0 then
						-- The clip frame covers the visible box (screen pixels); the tag sits inside it where it is in full.
						local left, top = cx - 130 * scale + x0 * scale, cy - 24 * scale + y0 * scale
						root.Position = UDim2.fromOffset(left, top)
						root.Size = UDim2.fromOffset((x1 - x0) * scale, (y1 - y0) * scale)
						body.Position = UDim2.fromOffset(cx - left, cy - top)
						visible = true
					end
				end
			end
		end
		root.Visible = visible
	end
end)

-- The button: hide or show every tag on this screen. It has the look of the game's own buttons in the column at the bottom
-- right (cloned from the Teleports one, as the Rooms button is) and sits one place above the Rooms button.
local buttonGui = Instance.new("ScreenGui")
buttonGui.Name = "ReggieTagsButton"
buttonGui.ResetOnSpawn = false
buttonGui.IgnoreGuiInset = true
buttonGui.DisplayOrder = 5
buttonGui.Parent = gui
local button
local function show(on)
	shown = on
	if button then button.Text = on and "Tags: On" or "Tags: Off" end
	for player in pairs(tags) do refresh(player) end
end
-- For tests and other scripts: the same switch.
local switch = Instance.new("BindableEvent")
switch.Name = "SetShown"
switch.Event:Connect(show)
switch.Parent = buttonGui

local function stripScripts(root)
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("LuaSourceContainer") then d:Destroy() end
	end
end
local settings = gui:WaitForChild("Settings", 240)
local teleportButton = settings and settings:WaitForChild("Teleport", 60)
if teleportButton then
	button = teleportButton:Clone()
	stripScripts(button)
	-- The column's buttons are 34 pixels of a 720 pixel screen apart; the Rooms button is at 0.8032.
	button.Position = UDim2.new(teleportButton.Position.X.Scale, teleportButton.Position.X.Offset, 0.8032 - 34 / 720, 0)
else
	button = Instance.new("TextButton")
	button.Size = UDim2.fromOffset(104, 30)
	button.Position = UDim2.new(0, 10, 1, -86)
	button.BackgroundColor3 = Color3.fromRGB(24, 24, 28)
	button.BackgroundTransparency = 0.25
	button.TextColor3 = Color3.new(1, 1, 1)
	button.Font = Enum.Font.GothamMedium
	button.TextSize = 14
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, 15)
	corner.Parent = button
end
button.Name = "Toggle"
button.MouseButton1Click:Connect(function()
	show(not shown)
	if shared.ReggieSettings then shared.ReggieSettings.set("tags", shown) end -- (kept between visits: tools/client-scripts/settings-store)
end)
button.Parent = buttonGui
show(shown)
task.spawn(function()
	local waited = 0
	while not shared.ReggieSettings and waited < 100 do task.wait(0.05) waited += 1 end
	if shared.ReggieSettings then
		local saved = shared.ReggieSettings.get("tags", true)
		if saved ~= shown then show(saved) end
	end
end)
