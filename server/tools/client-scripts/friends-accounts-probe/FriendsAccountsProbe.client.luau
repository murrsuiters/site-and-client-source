-- Test only (friends in the client): two signed-in accounts (cookie rps per player) are in the game; logs the friend calls each client can make and takes a
-- screenshot every 8 s so a friend request / accept sent meanwhile (POST /api/friends/request, /accept) can be checked on screen. Lines start with "[fr]".
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local say = function(...) print("[fr]", me.Name, ...) end
local _ = me.Character or me.CharacterAdded:Wait()
task.wait(25)
print("[uitest] click play 648 676")
task.wait(30)
local function try(name, f)
	local ok, v = pcall(f)
	if type(v) == "table" then local p = {} for k, x in pairs(v) do table.insert(p, tostring(k) .. "=" .. tostring(type(x) == "table" and (x.Username or x.Id or "table") or x)) end v = "{" .. table.concat(p, ", ") .. "}" end
	say(name, "=", tostring(v), ok and "" or "(error)")
end
try("GetFriendsOnline", function() return me:GetFriendsOnline() end)
try("GetFriendsAsync", function() return Players:GetFriendsAsync(me.UserId):GetCurrentPage() end)
for _, o in ipairs(Players:GetPlayers()) do
	if o ~= me then
		try("IsFriendsWith " .. o.Name, function() return me:IsFriendsWith(o.UserId) end)
		try("GetFriendStatus " .. o.Name, function() return me:GetFriendStatus(o) end)
	end
end
pcall(function() me.FriendStatusChanged:Connect(function(p, s) say("FriendStatusChanged", p.Name, tostring(s)) end) end)
-- the People list's popup for the other player, now and after a friend request / accept sent from outside
local function popup(label)
	print("[uitest] click row 1093 " .. (me.Name == "fruser1" and "125" or "84"))
	task.wait(2)
	print("[uitest] shot fr-popup-" .. label)
	task.wait(1)
	print("[uitest] click away 640 600")
	task.wait(1)
end
for i = 1, 9 do
	task.wait(6)
	print("[uitest] shot fr-w" .. string.format("%02d", i))
end
popup("after-request")
task.wait(30)
popup("after-accept")
say("done")
