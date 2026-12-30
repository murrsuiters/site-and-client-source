-- Clicks on GUI buttons, passed on to the server. On Roblox a server Script
-- that listens to a button in a player's PlayerGui hears that player's
-- clicks; the web client tells the server nothing, so such scripts never
-- ran (GOATED(ECH)'s morph menu: its MorphHandler picks a morph on the
-- server when a SelectionButton is clicked). The server checks that the
-- button is in this player's PlayerGui and fires the same event on it
-- (gameserver/remotes.mjs, native/scripts/src/remotes.rs).
local Players = game:GetService("Players")
local relay = game:GetService("StarterPlayer"):WaitForChild("StarterPlayerScripts"):WaitForChild("GuiClickRelay", 60)
local remote = relay and relay:WaitForChild("GuiClick", 60)
if not remote then return end
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
local hooked = setmetatable({}, { __mode = "k" })
local function hook(button)
	if hooked[button] or not button:IsA("GuiButton") then return end
	hooked[button] = true
	button.MouseButton1Click:Connect(function() remote:FireServer(button, "MouseButton1Click") end)
	button.MouseButton2Click:Connect(function() remote:FireServer(button, "MouseButton2Click") end)
	button.MouseButton1Down:Connect(function(x, y) remote:FireServer(button, "MouseButton1Down", x, y) end)
	button.MouseButton1Up:Connect(function(x, y) remote:FireServer(button, "MouseButton1Up", x, y) end)
	button.Activated:Connect(function() remote:FireServer(button, "Activated") end)
end
for _, d in ipairs(gui:GetDescendants()) do hook(d) end
gui.DescendantAdded:Connect(hook)
