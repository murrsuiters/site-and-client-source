-- GOATED(ECH)'s animation seats (ServerStorage.SeatTemplate, made as "BotSeat_<name>" for a player's bot and "SyncSeat_<name>"
-- for a sync) are half see-through slabs (blueseat and pinkseat, Transparency 0.5) that hide themselves only when their
-- Occupant becomes set: a bot has no client, so its seat was never hidden and stayed visible under the two characters (and a
-- seat shows again whenever its Occupant goes back to nil). They are hidden from the start and stay hidden. A transparent seat
-- still seats.
local ServerStorage = game:GetService("ServerStorage")

local function hidePart(d)
	if d:IsA("BasePart") then
		if d.Transparency ~= 1 then d.Transparency = 1 end
		d:GetPropertyChangedSignal("Transparency"):Connect(function()
			if d.Transparency ~= 1 then d.Transparency = 1 end
		end)
	elseif d:IsA("Decal") or d:IsA("Texture") then
		d.Transparency = 1
	end
end

local function hide(model)
	for _, d in ipairs(model:GetDescendants()) do hidePart(d) end
	model.DescendantAdded:Connect(hidePart)
end

local function isSeat(item)
	return item:IsA("Model") and (item.Name:find("^BotSeat_") ~= nil or item.Name:find("^SyncSeat_") ~= nil)
end

-- The template first: its copies start hidden (no flash before the change reaches the clients).
local template = ServerStorage:WaitForChild("SeatTemplate", 60)
if template then hide(template) end
workspace.ChildAdded:Connect(function(child)
	if isSeat(child) then hide(child) end
end)
for _, child in ipairs(workspace:GetChildren()) do
	if isSeat(child) then hide(child) end
end
print("[hide-seats] hiding the animation seats" .. (template and "" or " (no SeatTemplate here)"))
