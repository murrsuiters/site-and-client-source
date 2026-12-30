-- Test only (4.5/4.6): the engine's friend APIs as the client sees them.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
task.wait(8)
local function try(name, f)
	local ok, v = pcall(f)
	if type(v) == "table" then
		local parts = {}
		for k, x in pairs(v) do table.insert(parts, tostring(k) .. "=" .. tostring(type(x) == "table" and (x.Username or x.UserName or x.Id or "table") or x)) end
		v = "{" .. table.concat(parts, ", ") .. "}"
	end
	print(string.format("[friends] %s = %s%s", name, tostring(v), ok and "" or " (error)"))
end
try("GetFriendsOnline", function() return me:GetFriendsOnline() end)
try("GetFriendsAsync page", function()
	local pages = Players:GetFriendsAsync(me.UserId)
	return pages:GetCurrentPage()
end)
for _, other in ipairs(Players:GetPlayers()) do
	if other ~= me then
		try("GetFriendStatus " .. other.Name, function() return me:GetFriendStatus(other) end)
		try("IsFriendsWith " .. other.Name, function() return me:IsFriendsWith(other.UserId) end)
	end
end
me.FriendStatusChanged:Connect(function(player, status) print("[friends] FriendStatusChanged", player.Name, status) end)
-- The second player to join asks the first for friendship (engine API, if allowed).
task.wait(4)
local others = {}
for _, other in ipairs(Players:GetPlayers()) do if other ~= me then table.insert(others, other) end end
if #others > 0 and me.UserId > others[1].UserId then
	try("RequestFriendship " .. others[1].Name, function() me:RequestFriendship(others[1]); return "called" end)
	task.wait(3)
	try("IsFriendsWith after", function() return me:IsFriendsWith(others[1].UserId) end)
end
