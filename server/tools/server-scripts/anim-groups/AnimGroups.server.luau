-- GOATED(ECH): animations for two, three or four players that are not in the Men / Women lists, and the Threesome setting.
--
-- The game syncs two players' animations through ServerStorage.anims.Male and .Female (the same name in both: the male one plays on the
-- blue seat, the female one on the pink seat) and leaves the Emote and Lunar's Optimized folders out of syncing (AnimationHandlerV4.AM,
-- isExcludedFromSync). But those two folders hold many animations that come in sets, named by hand: rocat9f / rocat9m, maxcool3F / maxcool3M,
-- 2PNormalDoggy / 2PNormalDoggy2, StandingFrot 1 / StandingFrot 2, Spitroast F / Spitroast1 M / Spitroast2 M, "Cat12F1 / Cat12F2 / Cat12M" ...
-- This script finds those sets by name and, when a player plays one of them while synced with others, gives each of the others another
-- member of the set (a male one for the player who asked for the sync, a female one for the one who accepted, as with the Male / Female
-- animations), sits them on seats (one blue seat per male, one pink per female: the extra seats are copies at the same place as the first),
-- and plays them. It is done around the game's own PlayAnimation (this replaces the remote's handler and calls the game's function first),
-- so the game's own seats, bots and stopping stay as they are.
--
-- Naming (what makes a set): a lone F or M (rocat9f, "Doggy F", "Blowjob M v2", "Doggy(1) M", FemCarry, "x female") says the gender; the
-- rest of the name, without that letter and the numbers right after it, is the set's name. Members with no letter take the other gender;
-- sets with none at all (2PBedsideEating / 2PBedsideEating1, StandingFrot 1 / 2, two animations with the same name) are male first, female
-- second. Sets of one sex (TrioRear F1 / F2 / F3) are kept as they are. A set has 2 to 4 members.
--
-- Threesome (the setting in the Animations panel: Off / 2 male + 1 female / 1 male + 2 female, tools/client-scripts/threesome): for an
-- animation that is only for two (the Men / Women lists), a third player synced with the same player plays the male animation again
-- (2 male + 1 female) or the female one (1 male + 2 female), on an extra seat of that colour where the first one is.
local Players = game:GetService("Players")
local HttpService = game:GetService("HttpService")
local ServerStorage = game:GetService("ServerStorage")
local ServerScriptService = game:GetService("ServerScriptService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local anims = ServerStorage:WaitForChild("anims")
local SeatTemplate = ServerStorage:WaitForChild("SeatTemplate")
local botSyncValue = ReplicatedStorage:WaitForChild("BotSyncEnabled")
local api = ReplicatedStorage:WaitForChild("LocalScriptAPI")
local AM = ServerScriptService:WaitForChild("AnimationHandlerV4"):WaitForChild("AM")
local MaleFolder, FemaleFolder = anims:WaitForChild("Male"), anims:WaitForChild("Female")
local EmoteFolder, LunarFolder = anims:WaitForChild("Emote"), anims:WaitForChild("Lunar's Optimized")
local SEAT_Y_OFFSET = -2

local THREESOME_ON = false -- (the Threesome setting is switched off for now; its button, tools/client-scripts/threesome, isn't added either)
-- Sets (by their key: the name in lower case without the letter and numbers) whose male and female halves come out the wrong way round.
local FLIP_ROLES = { ["2pbedsideeating"] = true }
local ALLOW = { standingfrot = true, sittingcuddle = true, layingsuck = true, laying = true }

-- ---- names -> sets --------------------------------------------------------------------------------------------------------------
local function isLetter(c) return c ~= "" and string.find(c, "^%a") ~= nil end
local function isLower(c) return c ~= "" and string.find(c, "^%l") ~= nil end

-- name -> gender ("m", "f" or nil), the name without the letter (lowercase words), the number that followed it
local function parse(name: string)
	local n = string.gsub(name, "%(%d+%.%d+%)", " ")
	if string.find(n, "^Female%u") then n = "F " .. string.sub(n, 7)
	elseif string.find(n, "^Male%u") then n = "M " .. string.sub(n, 5)
	elseif string.find(n, "^Fem%u") then n = "F " .. string.sub(n, 4)
	elseif string.find(n, "^Mal%u") then n = "M " .. string.sub(n, 4) end
	n = string.gsub(n, "%f[%a][Ff][Ee][Mm][Aa][Ll][Ee]%f[%A]", "F")
	n = string.gsub(n, "%f[%a][Mm][Aa][Ll][Ee]%f[%A]", "M")
	n = string.gsub(n, "%f[%a][Ff][Ee][Mm]%f[%A]", "F")
	n = string.gsub(n, "%f[%a][Mm][Aa][Ll]%f[%A]", "M")
	local at = 0
	for i = 1, #n do
		local c = string.sub(n, i, i)
		if string.find(c, "^[FfMm]$") then
			local prev, nxt = string.sub(n, i - 1, i - 1), string.sub(n, i + 1, i + 1)
			if (not isLetter(prev) and not isLetter(nxt)) or (isLower(prev) and string.find(c, "^[FM]$") and not isLower(nxt)) then at = i end
		end
	end
	local g, rest, post = nil, n, nil
	if at > 0 then
		g = string.lower(string.sub(n, at, at))
		local after = string.sub(n, at + 1)
		local digits = string.match(after, "^[%s%(%[]*(%d+)[%)%]]*%s*$")
		if digits then post = tonumber(digits) after = "" end
		rest = string.sub(n, 1, at - 1) .. " " .. after
	end
	local key = string.gsub(string.lower(rest), "[^%a%d]+", " ")
	key = string.match(key, "^%s*(.-)%s*$")
	return g, key, post
end

type Member = { ks: KeyframeSequence, name: string, g: string?, key: string, post: number?, occ: number, role: string, order: number }
type Set = { members: { Member }, key: string }

local function stemOf(key: string): string
	local stripped = string.gsub(key, "[%d%s]+$", "")
	return stripped
end

local function validSet(list: { Member }, stem: string, allowSameSex: boolean): boolean
	if #list < 2 or #list > 4 then return false end
	local f, m, n = 0, 0, 0
	local dup = false
	for _, x in ipairs(list) do
		if x.g == "f" then f += 1 elseif x.g == "m" then m += 1 else n += 1 end
		if x.occ > 1 then dup = true end
	end
	if f > 0 and m > 0 then return true end
	if n > 0 and (f > 0 or m > 0) then return true end
	if n > 0 then return dup or string.find(stem, "^%d+p") ~= nil or string.find(stem, "^%d+person") ~= nil or ALLOW[stem] == true or ALLOW[string.match(stem, "^%a+")] == true end
	return allowSameSex
end

local cache: { [Instance]: { count: number, sets: { [Instance]: { set: Set, member: Member } } } } = {}

local function buildFolder(folder: Instance)
	local items: { Member } = {}
	local seen: { [string]: number } = {}
	for _, child in ipairs(folder:GetChildren()) do
		if child:IsA("KeyframeSequence") then
			local g, key, post = parse(child.Name)
			seen[child.Name] = (seen[child.Name] or 0) + 1
			table.insert(items, { ks = child, name = child.Name, g = g, key = key, post = post, occ = seen[child.Name], role = "", order = #items })
		end
	end
	local out = {}
	local placed: { [Member]: boolean } = {}
	local function dedupe(list: { Member }): { Member }
		local kept, seenKey = {}, {}
		for _, x in ipairs(list) do
			local digits = string.match(x.key, "%d+$") or ""
			local k = tostring(x.g) .. "|" .. tostring(x.post) .. "|" .. x.occ .. "|" .. digits
			if not seenKey[k] then seenKey[k] = true table.insert(kept, x) end
		end
		return kept
	end
	local function group(keyOf: (Member) -> string?, allowSameSex: boolean)
		local map: { [string]: { Member } } = {}
		for _, it in ipairs(items) do
			if not placed[it] then
				local k = keyOf(it)
				if k and k ~= "" then
					map[k] = map[k] or {}
					table.insert(map[k], it)
				end
			end
		end
		for k, list in pairs(map) do
			local d = dedupe(list)
			if validSet(d, k, allowSameSex) then
				-- roles: a letter says it; a member without one takes the sex the others lack, or goes male first, female second
				local f, m = 0, 0
				for _, x in ipairs(d) do if x.g == "f" then f += 1 elseif x.g == "m" then m += 1 end end
				table.sort(d, function(a, b)
					local an, bn = tonumber(string.match(a.key, "%d+$")) or a.post or 0, tonumber(string.match(b.key, "%d+$")) or b.post or 0
					if an ~= bn then return an < bn end
					if a.occ ~= b.occ then return a.occ < b.occ end
					return a.order < b.order
				end)
				local firstNull = true
				for _, x in ipairs(d) do
					if x.g then x.role = x.g
					elseif f + m == 0 then x.role = firstNull and "m" or "f" firstNull = false
					else x.role = (f >= m) and "m" or "f" end
				end
				-- sets players said were the wrong way round: male and female swapped
				if FLIP_ROLES[k] then
					for _, x in ipairs(d) do x.role = (x.role == "m") and "f" or (x.role == "f" and "m" or x.role) end
				end
				local set: Set = { members = d, key = k }
				for _, x in ipairs(d) do out[x.ks] = { set = set, member = x } placed[x] = true end
			end
		end
	end
	group(function(it) return it.key end, true)
	group(function(it) return stemOf(it.key) end, false)
	return out
end

local function lookup(ks: Instance): { set: Set, member: Member }?
	local folder = ks.Parent
	if folder ~= EmoteFolder and folder ~= LunarFolder then return nil end
	local entry = cache[folder]
	local count = #folder:GetChildren()
	if not entry or entry.count ~= count then
		entry = { count = count, sets = buildFolder(folder) }
		cache[folder] = entry
	end
	return entry.sets[ks]
end

-- ---- seats and playing ------------------------------------------------------------------------------------------------------------
local function playerOf(character: Model?): Player?
	return character and Players:GetPlayerFromCharacter(character) or nil
end

local function syncPartners(player: Player): { { player: Player, requester: boolean } }
	local out = {}
	local syncs = player:FindFirstChild("PlayerGui") and player.PlayerGui:FindFirstChild("Syncs")
	if syncs then
		for _, node in ipairs(syncs:GetChildren()) do
			local other = Players:FindFirstChild(node.Name)
			if other and other:IsA("Player") and other.Character and other.Character:FindFirstChildOfClass("Humanoid") then
				table.insert(out, { player = other, requester = node:GetAttribute("IsRequester") == true })
			end
		end
	end
	return out
end

-- Seats for everyone in a scene: roles = { { player, role "m" | "f" } }; the host's seat model, with a seat per person (copies of the blue /
-- pink one at the same place for the second and third of a colour).
local function seat(host: Player, people: { { player: Player, role: string } }, existing: Instance?, prefix: string?)
	local model = existing
	if not model then
		local root = host.Character and host.Character:FindFirstChild("HumanoidRootPart")
		if not root then return end
		model = SeatTemplate:Clone()
		model.Name = (prefix or "SyncSeat_") .. host.Name
		model.Parent = workspace
		model:PivotTo((root :: BasePart).CFrame * CFrame.new(0, SEAT_Y_OFFSET, 0))
	end
	-- All the seats first (a copy of a seat somebody sits on would carry their weld), then everyone sits.
	local used = { m = 0, f = 0 }
	local spots = {}
	for _, p in ipairs(people) do
		local base = model:FindFirstChild(p.role == "m" and "blueseat" or "pinkseat")
		if base then
			used[p.role] += 1
			local target = base
			if used[p.role] > 1 then
				target = base:Clone()
				target.Name = base.Name .. used[p.role]
				for _, c in ipairs(target:GetChildren()) do if c:IsA("Weld") or c:IsA("WeldConstraint") then c:Destroy() end end
				target.Parent = model
			end
			table.insert(spots, { player = p.player, seat = target })
		end
	end
	-- Everyone stands up first and every seat is emptied, then everyone sits: seating one at a time failed when two swap seats (the
	-- other one still sat there: "Sit: This Seat is occupied"), as when a bot's seat is redone for the half the player picked.
	local hums = {}
	for i, spot in ipairs(spots) do
		local hum = spot.player.Character and spot.player.Character:FindFirstChildOfClass("Humanoid")
		hums[i] = hum
		if hum then
			local old = hum.SeatPart
			hum.Sit = false
			if old then
				local weld = old:FindFirstChild("SeatWeld")
				if weld then weld:Destroy() end
			end
		end
	end
	for _, spot in ipairs(spots) do
		local weld = spot.seat:FindFirstChild("SeatWeld")
		if weld then weld:Destroy() end
	end
	task.wait()
	for i, spot in ipairs(spots) do
		local hum = hums[i]
		if hum and hum.Parent then
			local seatPart = spot.seat :: Seat
			for _ = 1, 5 do -- (the seat may need a frame to see its occupant gone)
				if seatPart.Occupant == nil or seatPart.Occupant == hum then pcall(function() seatPart:Sit(hum) end) break end
				task.wait()
			end
		end
	end
end

-- Someone sits on something that is not a seat made for an animation (a map seat, a chair): then nobody is moved. The bot's seat is
-- one too: a player with a bot out was put on it first, and then nobody they were synced with was ever seated.
local function sittingElsewhere(players: { Player }): boolean
	for _, p in ipairs(players) do
		local hum = p.Character and p.Character:FindFirstChildOfClass("Humanoid")
		local part = hum and hum.SeatPart
		local of = part and part.Parent and part.Parent.Name or ""
		if part and not string.find(of, "^SyncSeat_") and not string.find(of, "^BotSeat_") then return true end
	end
	return false
end

-- Tells a player why a sync got no seat (tools/client-scripts/free-use shows it), once every 20 seconds at most.
local told: { [Player]: number } = setmetatable({}, { __mode = "k" }) :: any
local function tell(player: Player, why: string, name: string)
	print("[anim-groups] no seat for " .. player.Name .. " with " .. name .. ": " .. why)
	if told[player] and os.clock() - told[player] < 20 then return end
	local folder = ReplicatedStorage:FindFirstChild("ReggieFreeUse")
	local notice = folder and folder:FindFirstChild("Notice")
	if notice and notice:IsA("RemoteEvent") then told[player] = os.clock() notice:FireClient(player, "noseat", name, why) end
end

-- The seat for a sync: people = { { player, role } }, the first one is who picked the animation (it stands where they do).
local function seatSync(host: Player, people: { { player: Player, role: string } })
	local everyone, names = {}, {}
	for i, p in ipairs(people) do
		table.insert(everyone, p.player)
		if i > 1 then table.insert(names, p.player.Name) end
	end
	local with = table.concat(names, ", ")
	if host:GetAttribute("AutoSeatEnabled") == false then return tell(host, "off", with) end
	if sittingElsewhere(everyone) then return tell(host, "sitting", with) end
	-- (the seats the game made for a sync, or for the last animation, are replaced: who is male and who is female may have changed)
	for _, p in ipairs(everyone) do
		local old = workspace:FindFirstChild("SyncSeat_" .. p.Name)
		if old then old:Destroy() end
	end
	task.wait()
	seat(host, people, nil)
	-- Whoever isn't on it a moment later is put on it once more.
	task.wait(0.3)
	local model = workspace:FindFirstChild("SyncSeat_" .. host.Name)
	for _, p in ipairs(people) do
		local hum = p.player.Character and p.player.Character:FindFirstChildOfClass("Humanoid")
		if model and hum and not hum.SeatPart then
			for _, spot in ipairs(model:GetChildren()) do
				if spot:IsA("Seat") and string.find(spot.Name, p.role == "m" and "^blueseat" or "^pinkseat") and not spot:FindFirstChild("SeatWeld") then
					pcall(function() spot:Sit(hum) end)
					break
				end
			end
			if not hum.SeatPart then print("[anim-groups] seat: " .. p.player.Name .. " could not be seated") end
		end
	end
	if not model then print("[anim-groups] seat: none was made for " .. host.Name) end
end

-- An animation the game itself syncs (not picked from the Men / Women lists): it makes no seat when it takes one of the two for sitting,
-- or when the one who asked for the sync has Autoseat off. Whoever picked it decides, and a seat is made if there is none.
local function ensureSeat(host: Player)
	local partners = syncPartners(host)
	if #partners == 0 then return end
	local people = { { player = host, role = partners[1].requester and "f" or "m" } }
	local seated = true
	for _, partner in ipairs(partners) do table.insert(people, { player = partner.player, role = partner.requester and "m" or "f" }) end
	for _, p in ipairs(people) do
		local hum = p.player.Character and p.player.Character:FindFirstChildOfClass("Humanoid")
		local part = hum and hum.SeatPart
		if not (part and part.Parent and string.find(part.Parent.Name, "^SyncSeat_")) then seated = false end
	end
	if not seated then seatSync(host, people) end
end

-- ---- both sides of a sync know of it --------------------------------------------------------------------------------------------------
-- A sync is a token in each player's PlayerGui.Syncs named after the other. The game never took away the token of someone who left: when
-- they came back their partner still "had" them (the menu said Un-Sync, free use said busy) and they had nobody, so their own animations
-- synced nobody and made no seat; asking again gave the partner a second token. A respawn without dying lost one side the same way.
-- Every second: tokens of players who aren't here and doubles go, and a side that is missing is made again.
local function syncsOf(player: Player): Instance?
	local gui = player:FindFirstChild("PlayerGui")
	return gui and gui:FindFirstChild("Syncs")
end
local function aliveHumanoid(player: Player): Humanoid?
	local hum = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
	return hum and hum.Health > 0 and hum or nil
end
local missing: { [string]: number } = {} -- "<a>|<b>" -> since when b lacks a's token
local function repairSyncs()
	local seen: { [string]: boolean } = {}
	for _, player in ipairs(Players:GetPlayers()) do
		local syncs = syncsOf(player)
		if not syncs then continue end
		local newest: { [string]: Instance } = {}
		for _, node in ipairs(syncs:GetChildren()) do
			local other = Players:FindFirstChild(node.Name)
			if not (other and other:IsA("Player")) or other == player then node:Destroy() continue end
			if newest[node.Name] then newest[node.Name]:Destroy() end
			newest[node.Name] = node
		end
		for name, node in pairs(newest) do
			local other = Players:FindFirstChild(name) :: Player
			local theirs = syncsOf(other)
			local mine, hers = aliveHumanoid(player), aliveHumanoid(other)
			if theirs and mine and hers and not theirs:FindFirstChild(player.Name) then
				local key = player.UserId .. "|" .. other.UserId
				seen[key] = true
				missing[key] = missing[key] or os.clock()
				if os.clock() - missing[key] > 1.5 then
					local token = Instance.new("ObjectValue")
					token.Name = player.Name
					token:SetAttribute("IsRequester", node:GetAttribute("IsRequester") ~= true)
					token.Parent = theirs
					-- (as the game's own: it ends when either dies)
					local function over()
						if token.Parent then token:Destroy() end
						if node.Parent then node:Destroy() end
					end
					mine.Died:Once(over)
					hers.Died:Once(over)
					print("[anim-groups] sync of " .. player.Name .. " and " .. name .. ": one side was missing, put back")
				end
			end
		end
	end
	for key in pairs(missing) do if not seen[key] then missing[key] = nil end end
end
-- Someone who left is out of everyone's list at once (they may be back within the second).
Players.PlayerRemoving:Connect(function(gone)
	for _, player in ipairs(Players:GetPlayers()) do
		local syncs = player ~= gone and syncsOf(player)
		if syncs then
			for _, node in ipairs(syncs:GetChildren()) do if node.Name == gone.Name then node:Destroy() end end
		end
	end
end)
task.spawn(function()
	while true do
		task.wait(1)
		local ok, err = pcall(repairSyncs)
		if not ok then warn("[anim-groups] syncs: " .. tostring(err)) end
	end
end)

local methods = require(AM)
local original = methods.PlayAnimation

local function counterpartIn(folder: Instance, name: string): KeyframeSequence?
	-- (a direct child: a recursive search walks every Pose of every animation, 80 to 200 ms a folder)
	local direct = folder:FindFirstChild(name)
	if direct and direct:IsA("KeyframeSequence") then return direct end
	local swapped = string.gsub(name, "M(%d*)$", "F%1")
	if swapped == name then swapped = string.gsub(name, "F(%d*)$", "M%1") end
	if swapped ~= name then
		local x = folder:FindFirstChild(swapped)
		if x and x:IsA("KeyframeSequence") then return x end
	end
	return nil
end

-- A player played a set's animation: the others they are synced with get the other members.
local function playSet(host: Player, entry: { set: Set, member: Member })
	local partners = syncPartners(host)
	-- (no partners is fine: the player's bot, below, still plays the other half. The game's own bot logic only looks in the Male and
	-- Female folders, so for an E animation it made the bot play the player's own half again.)
	local others: { Member } = {}
	for _, m in ipairs(entry.set.members) do if m ~= entry.member then table.insert(others, m) end end
	local people = { { player = host, role = entry.member.role } }
	local assigned = {}
	for _, partner in ipairs(partners) do
		if #others == 0 then break end
		local want = partner.requester and "m" or "f"
		local pick = 1
		for i, m in ipairs(others) do if m.role == want then pick = i break end end
		local member = table.remove(others, pick)
		table.insert(assigned, { partner = partner.player, member = member })
		table.insert(people, { player = partner.player, role = member.role })
	end
	for _, a in ipairs(assigned) do
		methods.PlayAnimation(a.partner, a.member.ks, a.partner.Character, false, nil, true)
	end
	if #partners > 0 then seatSync(host, people) end
	-- the player's bot (the bot sync switch) plays a member too, not the same animation as the player
	if botSyncValue.Value == true and #others > 0 then
		local bot = workspace:FindFirstChild(host.Name .. "Bot")
		if bot then
			local want = (bot:GetAttribute("BotRole") or "SUB") == "DOM" and "m" or "f"
			local pick = 1
			for i, m in ipairs(others) do if m.role == want then pick = i break end end
			methods.PlayAnimation(host, others[pick].ks, bot, true, nil, true)
		end
	end
end

-- Threesome (an animation for two, two partners): the second partner plays the male or the female animation too, on an extra seat.
local function playThreesome(host: Player, ks: KeyframeSequence, mode: string)
	local partners = syncPartners(host)
	if #partners < 2 then return end
	local third = partners[2].player
	local role = mode == "mmf" and "m" or "f"
	local extra = counterpartIn(role == "m" and MaleFolder or FemaleFolder, ks.Name)
	if extra then methods.PlayAnimation(third, extra, third.Character, false, nil, true) end
	-- Seats again: the host and the first partner stay on the colour they sit on, the third gets a copy of the mode's colour.
	local function colourOf(p: Player, fallback: string): string
		local hum = p.Character and p.Character:FindFirstChildOfClass("Humanoid")
		local part = hum and hum.SeatPart
		if part and string.find(part.Name, "^pink") then return "f" end
		if part and string.find(part.Name, "^blue") then return "m" end
		return fallback
	end
	local people = {
		{ player = host, role = colourOf(host, "m") },
		{ player = partners[1].player, role = colourOf(partners[1].player, "f") },
		{ player = third, role = role },
	}
	seatSync(host, people)
end

-- ---- two players doing the two halves of one animation without being synced (flag only) ---------------------------------------------
-- Each animation a player picks (their own pick, not one a sync played for them) is remembered with its pair: the same name in Male and
-- Female, or the same set in Emote / Lunar's. Two players who are not synced with each other, within PAIR_STUDS of each other, and whose
-- latest picks (at most PAIR_SECONDS ago) are the two halves of one pair get a "[reggieflag] {...}" line, once a minute per pair: the host
-- flags both accounts for the admin panel. Nobody is kicked.
local PAIR_STUDS, PAIR_SECONDS = 5, 60
local picked: { [number]: { key: any, role: string, name: string, at: number } } = {} -- user id -> what they last picked
local flaggedPairs: { [string]: number } = {}

local function notePick(player: Player, ks: Instance)
	local key: any, role: string? = nil, nil
	if ks:IsDescendantOf(MaleFolder) then key, role = string.lower(ks.Name), "m"
	elseif ks:IsDescendantOf(FemaleFolder) then key, role = string.lower(ks.Name), "f"
	else
		local entry = lookup(ks)
		if entry and (entry.member.role == "m" or entry.member.role == "f") then key, role = entry.set, entry.member.role end
	end
	if key and role then picked[player.UserId] = { key = key, role = role, name = ks.Name, at = os.clock() } else picked[player.UserId] = nil end
end

local function syncedWith(a: Player, b: Player): boolean
	for _, pair in ipairs({ { a, b }, { b, a } }) do
		local gui = pair[1]:FindFirstChild("PlayerGui")
		local syncs = gui and gui:FindFirstChild("Syncs")
		if syncs and syncs:FindFirstChild(pair[2].Name) then return true end
	end
	return false
end

task.spawn(function()
	while true do
		task.wait(2)
		local now = os.clock()
		local list = Players:GetPlayers()
		for i = 1, #list do
			local a = list[i]
			local pa = picked[a.UserId]
			local rootA = a.Character and a.Character:FindFirstChild("HumanoidRootPart")
			if pa and now - pa.at <= PAIR_SECONDS and rootA then
				for j = i + 1, #list do
					local b = list[j]
					local pb = picked[b.UserId]
					local rootB = b.Character and b.Character:FindFirstChild("HumanoidRootPart")
					if pb and rootB and now - pb.at <= PAIR_SECONDS and pa.key == pb.key and pa.role ~= pb.role
						and ((rootA :: BasePart).Position - (rootB :: BasePart).Position).Magnitude <= PAIR_STUDS and not syncedWith(a, b) then
						local id = math.min(a.UserId, b.UserId) .. "|" .. math.max(a.UserId, b.UserId)
						if not flaggedPairs[id] or now - flaggedPairs[id] > 60 then
							flaggedPairs[id] = now
							local ageA, ageB = a:GetAttribute("ReggieAge"), b:GetAttribute("ReggieAge")
							local ok, line = pcall(HttpService.JSONEncode, HttpService, {
								kind = "unsynced-pair",
								players = { { userId = a.UserId, name = a.Name, age = type(ageA) == "number" and ageA or nil },
									{ userId = b.UserId, name = b.Name, age = type(ageB) == "number" and ageB or nil } },
								detail = string.format("%s%s and %s%s: both halves of %s within %d studs, not synced",
									a.Name, type(ageA) == "number" and (" (" .. ageA .. ")") or "", b.Name, type(ageB) == "number" and (" (" .. ageB .. ")") or "",
									pa.name, PAIR_STUDS),
							})
							if ok then print("[reggieflag] " .. line) end
						end
					end
				end
			end
		end
	end
end)
Players.PlayerRemoving:Connect(function(player) picked[player.UserId] = nil end)

local function played(player: Player, anim: any)
	local ks: any = anim
	if type(anim) == "string" then
		-- Direct children first (a recursive search walks every Pose of every animation: 80 to 200 ms a folder, with the whole server waiting);
		-- one that is nested deeper (inserted into a sub-folder) is looked for the slow way only when no folder has it directly.
		local folders = { LunarFolder, EmoteFolder, FemaleFolder, MaleFolder }
		for _, folder in ipairs(folders) do
			local found = folder:FindFirstChild(anim)
			if found and found:IsA("KeyframeSequence") then ks = found break end
		end
		if type(ks) == "string" then
			for _, folder in ipairs(folders) do
				local found = folder:FindFirstChild(anim, true)
				if found and found:IsA("KeyframeSequence") then ks = found break end
			end
		end
	end
	if typeof(ks) ~= "Instance" or not ks:IsA("KeyframeSequence") then return end
	pcall(notePick, player, ks)
	local entry = lookup(ks)
	if entry then
		playSet(player, entry)
	else
		local mode = THREESOME_ON and player:GetAttribute("ReggieThreesome")
		if mode == "mmf" or mode == "mff" then
			if ks:IsDescendantOf(MaleFolder) or ks:IsDescendantOf(FemaleFolder) then playThreesome(player, ks, mode) end
		end
		-- (the Emote and Lunar folders' animations for one are not synced)
		if ks:IsDescendantOf(MaleFolder) or ks:IsDescendantOf(FemaleFolder) then ensureSeat(player) end
	end
end

-- ---- the half a player picked is the half they play ----------------------------------------------------------------------------------
-- The Men and Women lists hold the same names (a male "X" in Male, a female "X" in Female), and a button sends only the name: the game looked
-- it up in Female first and then swapped it by the player's seat (pink: female) or sync role (the one who accepted: female). So someone alone
-- on a pink seat left over from before got the female one from the Men list, and in a sync the one who accepted could never be the male.
-- The menu's buttons now say which list they are in ("\1M<name>" / "\1F<name>", set in reorganize below), and the half picked is played
-- as it is: the synced partners get the other half, seated blue (male) and pink (female) by what was picked.
local function decode(value: any): (any, string?)
	if type(value) == "string" and string.sub(value, 1, 1) == "\1" then
		local g, name = string.sub(value, 2, 2), string.sub(value, 3)
		local folder = (g == "M" and MaleFolder) or (g == "F" and FemaleFolder) or nil
		local found = folder and folder:FindFirstChild(name)
		if found and found:IsA("KeyframeSequence") then return found, g end
		return name, nil
	end
	if typeof(value) == "Instance" and value:IsA("KeyframeSequence") then
		if value:IsDescendantOf(MaleFolder) then return value, "M" end
		if value:IsDescendantOf(FemaleFolder) then return value, "F" end
	end
	return value, nil
end

local function syncChosen(player: Player, ks: KeyframeSequence, g: string)
	local partners = syncPartners(player)
	if #partners == 0 then return end
	local other = (g == "M" and FemaleFolder or MaleFolder):FindFirstChild(ks.Name)
	if not (other and other:IsA("KeyframeSequence")) then other = ks end
	local mine, theirs = g == "M" and "m" or "f", g == "M" and "f" or "m"
	local people = { { player = player, role = mine } }
	for _, partner in ipairs(partners) do
		methods.PlayAnimation(partner.player, other, partner.player.Character, false, nil, true)
		table.insert(people, { player = partner.player, role = theirs })
	end
	seatSync(player, people)
end

local function wrapped(player: Player, anim: any, character: Model, isBot: boolean?, botName: any, isSyncTriggered: boolean?)
	local g
	anim, g = decode(anim)
	if type(botName) == "string" then botName = select(1, decode(botName)) if typeof(botName) == "Instance" then botName = botName.Name end end
	if g and not isSyncTriggered and typeof(player) == "Instance" and player:IsA("Player") then
		-- (a player's own pick, or one for their bot from the bot lists: played as picked, no swap; the partners are done here)
		local result = original(player, anim, character, isBot, botName, true)
		if not isBot and character == player.Character then
			if typeof(anim) == "Instance" then pcall(notePick, player, anim) end
			task.spawn(function()
				local ok, err = pcall(syncChosen, player, anim, g)
				if not ok then warn("[anim-groups] " .. tostring(err)) end
			end)
			-- The player's bot (the bot sync switch) plays the OTHER half and sits on the other seat. The game gave it the half of its
			-- Dom / Sub setting, so with Sub set, a female pick had the player and the bot doing the same female animation.
			local bot = workspace:FindFirstChild(player.Name .. "Bot")
			if botSyncValue.Value == true and bot then
				task.spawn(function()
					local ok, err = pcall(function()
						local other = (g == "M" and FemaleFolder or MaleFolder):FindFirstChild(anim.Name)
						if not (other and other:IsA("KeyframeSequence")) then return end
						methods.PlayAnimation(player, other, bot, true, nil, true)
						-- (synced with somebody: the player sits with them, not with the bot; the two seatings pulled the player back and forth)
						if #syncPartners(player) > 0 then return end
						local botSeat = workspace:FindFirstChild("BotSeat_" .. player.Name)
						-- (the game makes the bot's seat only for a player who stands: one still on an old sync seat got none)
						local wanted = player:GetAttribute("AutoSeatEnabled") ~= false and not sittingElsewhere({ player })
						if botSeat or wanted then
							local mine, theirs = g == "M" and "m" or "f", g == "M" and "f" or "m"
							seat(player, { { player = player, role = mine }, { player = { Character = bot } :: any, role = theirs } }, botSeat, "BotSeat_")
						end
					end)
					if not ok then warn("[anim-groups] bot: " .. tostring(err)) end
				end)
			end
		end
		return result
	end
	local result = original(player, anim, character, isBot, botName, isSyncTriggered)
	if not isSyncTriggered and not isBot and typeof(player) == "Instance" and player:IsA("Player") and character == player.Character then
		task.spawn(function()
			local ok, err = pcall(played, player, anim)
			if not ok then warn("[anim-groups] " .. tostring(err)) end
		end)
	end
	return result
end

-- (test hook) the Workspace attribute ReggieAnimGroupsDump: print the sets found in the Emote folder and the Lunar sets of three or more.
local function dumpSets()
	for _, folder in ipairs({ EmoteFolder, LunarFolder }) do
		lookup(folder:GetChildren()[1])
		local entries = cache[folder].sets
		local done: { [Set]: boolean } = {}
		local n = 0
		for _, child in ipairs(folder:GetChildren()) do
			local e = entries[child]
			if e and not done[e.set] then
				done[e.set] = true
				if folder == EmoteFolder or #e.set.members >= 3 then
					local parts = {}
					for _, m in ipairs(e.set.members) do table.insert(parts, m.name .. "<" .. m.role .. ">") end
					print("[groups] " .. folder.Name .. ": " .. table.concat(parts, " | "))
				end
				n += 1
			end
		end
		print("[groups] " .. folder.Name .. ": " .. n .. " sets")
	end
end

-- ---- the menu: the male half of a set in Men, the female half in Women -------------------------------------------------------------
-- The game's menu lists the Emote animations in one green E list, every member of a set after another. Two sets name both halves alike
-- (Gloryhole, Gloryhole), and a button plays an animation by its name, so the second button played the first animation again: both players
-- (and a bot set to SUB) got the male one. The second one is renamed (Gloryhole F) here, in the animation folder and on its buttons, and
-- every set of both sexes moves its buttons to the Men list (male half) and the Women list (female half), the bot lists the same, coloured
-- like the other buttons of the list. This runs on the menu in ServerStorage, before a player's copy is made.
local function reorganize()
	local menu = ServerStorage:FindFirstChild("Menu")
	if not menu then return end
	local lists = {
		{ from = "Animation", emote = "Emote_List", men = "Men_List", women = "Women_List" },
		{ from = "BOTAnimation", emote = "EmoteBot_List", men = "MenBot_List", women = "WomenBot_List" },
	}
	-- 0. the numbered "_Ga" / "_Ra" animations (2_Ga, 30_Ra ...) are taken out of the game: their animations and every button for them
	-- (and the "XD" emote, removed on the owner's request 2026-12-16: 7,207 keyframes and 50,449 poses, 3 % of every pose in the game)
	local function unwanted(name: string): boolean
		return string.find(name, "^%s*%d+_[GR]a%s*$") ~= nil or string.find(name, "^%s*XD%s*$") ~= nil
	end
	local removed = 0
	-- (folders only, never into an animation: GetDescendants would walk every Keyframe and Pose, millions of them)
	local function sweepAnims(folder: Instance)
		for _, child in ipairs(folder:GetChildren()) do
			if child:IsA("KeyframeSequence") then
				if unwanted(child.Name) then
					child:Destroy()
					removed += 1
				end
			elseif child:IsA("Folder") then
				sweepAnims(child)
			end
		end
	end
	sweepAnims(anims)
	-- (the menu's lists, a few levels down: buttons aren't looked inside)
	local function sweepMenu(parent: Instance, depth: number)
		for _, child in ipairs(parent:GetChildren()) do
			if child:IsA("GuiButton") then
				local value = child:FindFirstChild("daString")
				if value and value:IsA("StringValue") and unwanted(value.Value) then
					child:Destroy()
					removed += 1
				end
			elseif depth < 5 and child:IsA("GuiBase2d") then
				sweepMenu(child, depth + 1)
			end
		end
	end
	sweepMenu(menu, 0)
	print("[anim-groups] " .. removed .. " _Ga / _Ra animations and buttons removed")
	-- 1. the second of two animations with the same name
	local byName: { [string]: { Instance } } = {}
	for _, ks in ipairs(EmoteFolder:GetChildren()) do
		if ks:IsA("KeyframeSequence") then
			byName[ks.Name] = byName[ks.Name] or {}
			table.insert(byName[ks.Name], ks)
		end
	end
	-- (FIRST_IS_FEMALE: pairs where the first of the two is the female one; players said Gloryhole and GloryholeSuck were the wrong way round)
	local FIRST_IS_FEMALE = { ["Gloryhole "] = true, ["Gloryhole"] = true, ["GloryholeSuck "] = true, ["GloryholeSuck"] = true }
	local renamed: { [string]: { new: string, which: number } } = {}
	for name, list in pairs(byName) do
		if #list == 2 then
			local new = (string.sub(name, -1) == " " and name or name .. " ") .. "F"
			if not byName[new] then
				local which = FIRST_IS_FEMALE[name] and 1 or 2
				list[which].Name = new
				renamed[name] = { new = new, which = which }
			end
		end
	end
	for _, l in ipairs(lists) do
		local gui = menu:FindFirstChild(l.from)
		local emote = gui and gui:FindFirstChild(l.emote)
		if emote then
			local seen: { [string]: number } = {}
			for _, button in ipairs(emote:GetChildren()) do
				local value = button:FindFirstChild("daString")
				local r = button:IsA("GuiButton") and value and value:IsA("StringValue") and renamed[value.Value]
				if r then
					seen[value.Value] = (seen[value.Value] or 0) + 1
					if seen[value.Value] == r.which then value.Value = r.new end
				end
			end
		end
	end
	cache[EmoteFolder] = nil
	local first = EmoteFolder:GetChildren()[1]
	if not first then return end
	lookup(first)
	local sets = cache[EmoteFolder].sets
	-- 2. the buttons of sets with both sexes
	local both: { [Set]: boolean } = {}
	for _, entry in pairs(sets) do
		local f, m = false, false
		for _, member in ipairs(entry.set.members) do
			if member.role == "f" then f = true elseif member.role == "m" then m = true end
		end
		both[entry.set] = f and m
	end
	local moved = 0
	for _, l in ipairs(lists) do
		local gui = menu:FindFirstChild(l.from)
		local emote = gui and gui:FindFirstChild(l.emote)
		local men, women = gui and gui:FindFirstChild(l.men), gui and gui:FindFirstChild(l.women)
		if emote and men and women then
			local function colourOf(list: Instance): Color3?
				for _, b in ipairs(list:GetChildren()) do if b:IsA("GuiButton") then return b.TextColor3 end end
				return nil
			end
			local menColour, womenColour = colourOf(men), colourOf(women)
			for _, button in ipairs(emote:GetChildren()) do
				local value = button:FindFirstChild("daString")
				local ks = button:IsA("GuiButton") and value and value:IsA("StringValue") and EmoteFolder:FindFirstChild(value.Value) or nil
				local entry = ks and sets[ks]
				if entry and both[entry.set] then
					local role = entry.member.role
					if role == "m" and menColour then
						button.TextColor3 = menColour
						button.Parent = men
						moved += 1
					elseif role == "f" and womenColour then
						button.TextColor3 = womenColour
						button.Parent = women
						moved += 1
					end
				end
			end
		end
	end
	-- every button of the Men and Women lists (and the bot's) says which list it is in: "\1M<name>" / "\1F<name>" (decode above)
	local marked = 0
	for _, l in ipairs(lists) do
		local gui = menu:FindFirstChild(l.from)
		for key, g in pairs({ [l.men] = "M", [l.women] = "F" }) do
			local list = gui and gui:FindFirstChild(key)
			for _, button in ipairs(list and list:GetChildren() or {}) do
				local value = button:FindFirstChild("daString")
				if button:IsA("GuiButton") and value and value:IsA("StringValue") and string.sub(value.Value, 1, 1) ~= "\1" then
					value.Value = "\1" .. g .. value.Value
					marked += 1
				end
			end
		end
	end
	print("[anim-groups] menu: " .. moved .. " buttons moved to Men / Women, " .. marked .. " marked with their list")
end
reorganize()
workspace:GetAttributeChangedSignal("ReggieAnimGroupsReorg"):Connect(reorganize) -- (test hook)

-- The game's handler is set up a moment after it starts: take over after it.
task.delay(8, function()
	if workspace:GetAttribute("ReggieAnimGroupsDump") then dumpSets() end
	local handler = api:WaitForChild("PlayAnimation", 30)
	if handler and handler:IsA("RemoteFunction") then
		handler.OnServerInvoke = function(...)
			return wrapped(...)
		end
		print("[anim-groups] sets of animations are synced; Threesome setting on")
	end
end)

-- ---- the Threesome setting -----------------------------------------------------------------------------------------------------------
local remote = ReplicatedStorage:FindFirstChild("ReggieThreesome") or Instance.new("RemoteEvent")
remote.Name = "ReggieThreesome" -- client -> server: "off" | "mmf" | "mff"
remote.Parent = ReplicatedStorage
remote.OnServerEvent:Connect(function(player, mode)
	if mode == "mmf" or mode == "mff" then player:SetAttribute("ReggieThreesome", mode) else player:SetAttribute("ReggieThreesome", nil) end
end)
