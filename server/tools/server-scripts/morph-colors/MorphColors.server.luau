-- GOATED(ECH): the Morph tab's Coloring menu (and the bot's, BOTColoring).
--
-- The menu's colour squares (Coloring.Page) never had a script: clicking one did nothing (the chat's Coloring menu has one,
-- ColoringChat.ColorStuff; the morph one was left out of the game). The slot buttons (Flesh1 ... Bulge / Misc) and the page arrows are
-- the game's own server scripts, which hear the clicks through tools/client-scripts/gui-click-relay. Here a click on a square sets the
-- selected slot's colour, PlayerGui.Color<slot> (BOTColor<slot> for the bot), and the game's ColorChangeHandler repaints the morphs.
--
-- ReplicatedStorage.ReggieMorphColor (client -> server): bot, slot (1-8), Color3. Sent by tools/client-scripts/morph-colors for the hex
-- box and SET CUSTOM COLOR (the game's own CustomRGB request only knows slots 1-5).
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remote = ReplicatedStorage:FindFirstChild("ReggieMorphColor")
if not remote then
	remote = Instance.new("RemoteEvent")
	remote.Name = "ReggieMorphColor"
	remote.Parent = ReplicatedStorage
end

local function setColor(player: Player, bot: boolean, slot: number, color: Color3)
	local gui = player:FindFirstChildOfClass("PlayerGui")
	local value = gui and gui:FindFirstChild((bot and "BOTColor" or "Color") .. slot)
	if value and value:IsA("Color3Value") then value.Value = color end
end

local last: { [Player]: number } = {}
Players.PlayerRemoving:Connect(function(p) last[p] = nil end)
remote.OnServerEvent:Connect(function(player, bot, slot, color)
	if type(slot) ~= "number" or slot % 1 ~= 0 or slot < 1 or slot > 8 or typeof(color) ~= "Color3" then return end
	local now = os.clock()
	if last[player] and now - last[player] < 0.1 then return end
	last[player] = now
	setColor(player, bot == true, slot, color)
end)

local FRAMES = { { name = "Coloring", bot = false }, { name = "BOTColoring", bot = true } }

local function hookMenu(player: Player, menu: Instance)
	for _, f in ipairs(FRAMES) do
		task.spawn(function()
			local frame = menu:WaitForChild(f.name, 30)
			local page = frame and frame:WaitForChild("Page", 10)
			local selected = frame and frame:WaitForChild("Selected", 10)
			if not (page and selected) then return end
			local count = 0
			for _, button in ipairs(page:GetDescendants()) do
				if button:IsA("GuiButton") then
					count += 1
					button.MouseButton1Click:Connect(function()
						if type(selected.Value) == "number" then setColor(player, f.bot, math.clamp(math.floor(selected.Value), 1, 8), button.BackgroundColor3) end
					end)
				end
			end
		end)
	end
end

local function watch(player: Player)
	local gui = player:WaitForChild("PlayerGui", 60)
	if not gui then return end
	local menu = gui:FindFirstChild("Menu")
	if menu then hookMenu(player, menu) end
	gui.ChildAdded:Connect(function(child)
		if child.Name == "Menu" then hookMenu(player, child) end
	end)
end
Players.PlayerAdded:Connect(watch)
for _, p in ipairs(Players:GetPlayers()) do task.spawn(watch, p) end
