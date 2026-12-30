-- Stands in for the server's PlayerTags script (server/tools/client-scripts/player-tags), whose tags this client draws itself (src/tags.js): that
-- script works out every tag's place, and what hides it, once a frame, which cost a slow processor more than the rest of the game together.
-- What is left here is what the game and other scripts see of it: the button, its kept setting, and the ScreenGui that says whether tags show.
-- client/experimental/build.mjs compiles it to tags.luauc.
local gui = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")
local shown = true

local holder = Instance.new("ScreenGui")
holder.Name = "ReggieTags"
holder.ResetOnSpawn = false
holder.IgnoreGuiInset = true
holder.DisplayOrder = 4
holder.Parent = gui

local buttonGui = Instance.new("ScreenGui")
buttonGui.Name = "ReggieTagsButton"
buttonGui.ResetOnSpawn = false
buttonGui.IgnoreGuiInset = true
buttonGui.DisplayOrder = 5
buttonGui.Parent = gui
local button
local function show(on)
	shown = on
	holder.Enabled = on
	if button then button.Text = on and "Tags: On" or "Tags: Off" end
end
local switch = Instance.new("BindableEvent")
switch.Name = "SetShown"
switch.Event:Connect(show)
switch.Parent = buttonGui

local settings = gui:WaitForChild("Settings", 240)
local teleportButton = settings and settings:WaitForChild("Teleport", 60)
if teleportButton then
	button = teleportButton:Clone()
	for _, d in ipairs(button:GetDescendants()) do
		if d:IsA("LuaSourceContainer") then d:Destroy() end
	end
	-- One place above the Rooms button, in the column at the bottom right (34 pixels of a 720 pixel screen apart).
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
	if shared.ReggieSettings then shared.ReggieSettings.set("tags", shown) end -- (kept between visits: server/tools/client-scripts/settings-store)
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
