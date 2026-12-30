-- Every game: two players synced with each other whose ages (the Player's ReggieAge, from their site profile) are more than MAX_GAP years
-- apart while one of them is under 18 (19 and 16, 20 and 17; 18 and 16 is fine, and two adults are never checked) are both kicked, and the line "[agegap] {json}" tells the host, which flags both accounts
-- on the site (POST /__host/flag, website/src/flags.js: the admin panel's Flags). The same limit is in gameserver/profile-rules.mjs
-- (AGE_GAP_MAX). A sync is a child of the player's PlayerGui.Syncs named after the other player (the game's own sync request).
-- A player with no known age is not checked (games without name tags don't set it).
-- Also: a sync REQUEST across the gap (ReplicatedStorage.SyncEvents.SendRequest) is flagged at once, whoever asks and whether or not the
-- other player has free use. The request itself is stopped before it reaches the other player: the game's own handler (ServerHandler, place
-- patch tools/places/goatedech-age-gap-requests.json) and Rooms' free-use handler both refuse it, and the asker is told.
-- "[reggieflag] {json}" lines (here and in tools/server-scripts/anim-groups) are flags for the admin panel only: the host posts them to
-- /__host/flag with their kind and nobody is kicked.
local Players = game:GetService("Players")
local HttpService = game:GetService("HttpService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local MAX_GAP = 2
local MESSAGE = "You were removed: players whose ages are more than %d years apart can't sync with each other."

local flagged: { [string]: number } = {} -- "a|b" -> os.clock() of the last removal (the same pair isn't reported twice in a row)

local function ageOf(player: Player): number?
	local age = player:GetAttribute("ReggieAge")
	if type(age) == "number" and age == age then return age end
	return nil
end

local function check(a: Player, b: Player)
	local ageA, ageB = ageOf(a), ageOf(b)
	-- (only when one of them is under 18: two adults may be any ages apart)
	if not ageA or not ageB or math.min(ageA, ageB) >= 18 or math.abs(ageA - ageB) <= MAX_GAP then return end
	local key = math.min(a.UserId, b.UserId) .. "|" .. math.max(a.UserId, b.UserId)
	local now = os.clock()
	if flagged[key] and now - flagged[key] < 5 then return end
	flagged[key] = now
	local ok, line = pcall(HttpService.JSONEncode, HttpService, {
		players = { { userId = a.UserId, name = a.Name, age = ageA }, { userId = b.UserId, name = b.Name, age = ageB } },
	})
	if ok then print("[agegap] " .. line) end
	a:Kick(string.format(MESSAGE, MAX_GAP))
	b:Kick(string.format(MESSAGE, MAX_GAP))
end

task.spawn(function()
	while true do
		task.wait(1)
		for _, player in ipairs(Players:GetPlayers()) do
			local gui = player:FindFirstChild("PlayerGui")
			local syncs = gui and gui:FindFirstChild("Syncs")
			if syncs then
				for _, node in ipairs(syncs:GetChildren()) do
					local other = Players:FindFirstChild(node.Name)
					if other and other:IsA("Player") and other ~= player then check(player, other) end
				end
			end
		end
	end
end)
print("[age-gap] on: synced players more than " .. MAX_GAP .. " years apart are removed")

-- A request across the gap: flagged, once a minute for the same asker and target.
local requested: { [string]: number } = {}
task.spawn(function()
	local events = ReplicatedStorage:WaitForChild("SyncEvents", 120)
	local send = events and events:WaitForChild("SendRequest", 60)
	if not send then return end
	send.OnServerEvent:Connect(function(sender, target)
		if typeof(target) ~= "Instance" or not target:IsA("Player") or target == sender then return end
		local ageA, ageB = ageOf(sender), ageOf(target)
		if not ageA or not ageB or math.min(ageA, ageB) >= 18 or math.abs(ageA - ageB) <= MAX_GAP then return end
		local key = sender.UserId .. ">" .. target.UserId
		local now = os.clock()
		if requested[key] and now - requested[key] < 60 then return end
		requested[key] = now
		local ok, line = pcall(HttpService.JSONEncode, HttpService, {
			kind = "age-request",
			players = { { userId = sender.UserId, name = sender.Name, age = ageA }, { userId = target.UserId, name = target.Name, age = ageB } },
			detail = string.format("%d asked %s (%d) to sync%s: refused", ageA, target.Name, ageB, target:GetAttribute("ReggieFreeUse") == true and " (free use)" or ""),
		})
		if ok then print("[reggieflag] " .. line) end
	end)
end)
