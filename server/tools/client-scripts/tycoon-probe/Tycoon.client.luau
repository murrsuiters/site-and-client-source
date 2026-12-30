-- Tycoon probe (Mansion Tycoon, a classic tycoon kit): walks onto "Become
-- Owner", the free dropper button, waits for drops to reach the collector,
-- steps on "Collect" to collect, then buys the cheapest button it can afford.
-- Prints "[tycoon] ..." lines for tools/regression.mjs --tycoon.
local Players = game:GetService("Players")
local player = Players.LocalPlayer
local character = player.Character or player.CharacterAdded:Wait()
local humanoid = character:WaitForChild("Humanoid")
local root = character:WaitForChild("HumanoidRootPart")

local function say(text) print("[tycoon] " .. text) end
local function walkTo(part, label)
	if not part then say("missing " .. label) return end
	say("walk to " .. label)
	-- Teleport next to the button (the client owns its character), then step
	-- onto it: this tests the game's touch logic, not the map's paths (the
	-- map has 60 studs/s express conveyors between the tycoons).
	for _ = 1, 3 do
		root.CFrame = CFrame.new(part.Position + Vector3.new(0, 4, 8))
		task.wait(0.5)
		humanoid:MoveTo(part.Position)
		local done = false
		local c = humanoid.MoveToFinished:Connect(function() done = true end)
		local t0 = os.clock()
		while not done and os.clock() - t0 < 4 do task.wait(0.1) end
		c:Disconnect()
		task.wait(0.5)
		if (root.Position - part.Position).Magnitude < 6 then break end
		say(string.format("  at %.0f,%.0f,%.0f, target %.0f,%.0f,%.0f", root.Position.X, root.Position.Y, root.Position.Z, part.Position.X, part.Position.Y, part.Position.Z))
	end
end
local function cash()
	local stats = player:FindFirstChild("leaderstats")
	local value = stats and stats:FindFirstChild("Cash")
	return value and value.Value
end

task.wait(4)
-- The nearest tycoon that still has its "Become Owner" pad.
local factory, best = nil, math.huge
for _, tycoon in ipairs(workspace:GetChildren()) do
	local f = tycoon.Name == "tycoon" and tycoon:FindFirstChild("Factory")
	local pad = f and f:FindFirstChild("Become Owner")
	if pad and pad:FindFirstChild("Head") then
		local d = (pad.Head.Position - root.Position).Magnitude
		if d < best then factory, best = f, d end
	end
end
if not factory then say("no free tycoon") return end
say(string.format("tycoon at %.0f studs, cash %s", best, tostring(cash())))
walkTo(factory["Become Owner"].Head, "Become Owner")
task.wait(2)
say("owner " .. tostring(factory:FindFirstChild("OwnerName") and factory.OwnerName.Value))

local dropper = factory:FindFirstChild("Drop1 [0]")
walkTo(dropper and dropper:FindFirstChild("Head"), "Drop1 [0]")
task.wait(2)
say("dropper bought " .. tostring(factory:FindFirstChild("Drop1 [0]") == nil))

local collector
for _, child in ipairs(factory:GetChildren()) do
	if child.Name:match("^Cash to collect") then collector = child end
end
local t0 = os.clock()
while os.clock() - t0 < 30 do
	task.wait(2)
	say("collector " .. (collector and collector.Name or "?"))
	if collector and tonumber(collector.Name:match("(%d+)$") or 0) >= 20 then break end
end
-- "Get" parts count the drops; stepping on "Collect" pays the owner.
walkTo(collector and collector:FindFirstChild("Collect"), "Collect")
task.wait(2)
say("cash " .. tostring(cash()))

-- Buy the cheapest button we can afford.
local cheapest, price = nil, math.huge
for _, child in ipairs(factory:GetChildren()) do
	local p = tonumber(child.Name:match("%[(%d+)%]$"))
	if p and p > 0 and p < price and child:FindFirstChild("Head") then cheapest, price = child, p end
end
if cheapest and (cash() or 0) >= price then
	local name = cheapest.Name
	walkTo(cheapest.Head, name)
	task.wait(2)
	say("bought " .. name .. " " .. tostring(factory:FindFirstChild(name) == nil) .. ", cash " .. tostring(cash()))
else
	say("cannot afford " .. tostring(cheapest and cheapest.Name))
end
say("done")
