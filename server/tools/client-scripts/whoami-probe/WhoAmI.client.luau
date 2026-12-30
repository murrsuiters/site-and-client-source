-- Test only: who the client is in the game (name, user id, character, the intro).
local player = game:GetService("Players").LocalPlayer
for i = 1, 6 do
	task.wait(5)
	local c = player.Character
	local gui = player:FindFirstChild("PlayerGui")
	print(string.format("[whoami] t=%d name=%s display=%s userId=%d character=%s parts=%d intro=%s camera=%s",
		i * 5, player.Name, player.DisplayName, player.UserId, c and c.Name or "none", c and #c:GetChildren() or 0,
		tostring(gui and gui:FindFirstChild("Intro") ~= nil), tostring(workspace.CurrentCamera and workspace.CurrentCamera.CameraSubject and workspace.CurrentCamera.CameraSubject:GetFullName())))
end
