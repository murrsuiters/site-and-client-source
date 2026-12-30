-- Test only: the player's ScreenGuis and the LocalScripts that touch the camera.
local Players = game:GetService("Players")
task.wait(45)
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
for _, g in ipairs(gui:GetChildren()) do
	if g:IsA("ScreenGui") then
		local btns = {}
		for _, d in ipairs(g:GetDescendants()) do
			if (d:IsA("TextButton") or d:IsA("ImageButton")) and d.Visible and (d.Name:lower():find("play") or (d:IsA("TextButton") and d.Text:lower():find("play"))) then table.insert(btns, d:GetFullName():sub(#g:GetFullName() + 2)) end
		end
		print(string.format("[guilist] %s enabled=%s children=%d play=%s", g.Name, tostring(g.Enabled), #g:GetDescendants(), table.concat(btns, ";")))
	end
end
print("[guilist] camera type " .. tostring(workspace.CurrentCamera.CameraType) .. " subject " .. tostring(workspace.CurrentCamera.CameraSubject))
