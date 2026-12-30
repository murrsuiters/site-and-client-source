-- GOATED(ECH): the size changer for bots (tools/client-scripts/bot-size adds the box to the BOT Morph panel, as the Morph panel has one for the
-- player: 0.8 to 1.5 times). The player's bot (workspace.<name>Bot, or <name>Bot2 when the first bot is off: the same one the BOT panels
-- change) is scaled with Model:ScaleTo, as the game does for the player. A bot that comes back (toggled off and on, a reset) gets the size again.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local MIN, MAX = 0.8, 1.5

local remote = ReplicatedStorage:FindFirstChild("ReggieBotSize") or Instance.new("RemoteEvent")
remote.Name = "ReggieBotSize" -- client -> server: the size wanted (a number)
remote.Parent = ReplicatedStorage

local function botOf(player: Player): Model?
	local one = player:FindFirstChild("bot1enabled")
	local first = workspace:FindFirstChild(player.Name .. "Bot")
	local second = workspace:FindFirstChild(player.Name .. "Bot2")
	local bot = (one and one:IsA("BoolValue") and one.Value and first) or second or first
	return bot and bot:IsA("Model") and bot or nil
end

local function apply(player: Player, bot: Model)
	local size = player:GetAttribute("ReggieBotSize")
	if type(size) ~= "number" then return end
	if bot:GetAttribute("CurrentScale") == size then return end
	pcall(function() bot:ScaleTo(size) end)
	bot:SetAttribute("CurrentScale", size)
end

remote.OnServerEvent:Connect(function(player, size)
	if typeof(size) ~= "number" or size ~= size then return end
	size = math.clamp(math.abs(size), MIN, MAX)
	player:SetAttribute("ReggieBotSize", size)
	local bot = botOf(player)
	if bot then apply(player, bot) end
end)

-- a bot that appears after the size was set
workspace.ChildAdded:Connect(function(child)
	if not child:IsA("Model") then return end
	for _, player in ipairs(Players:GetPlayers()) do
		if child.Name == player.Name .. "Bot" or child.Name == player.Name .. "Bot2" then
			task.delay(1.5, function()
				if child.Parent and player.Parent and botOf(player) == child then apply(player, child) end
			end)
		end
	end
end)
