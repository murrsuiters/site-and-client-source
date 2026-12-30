-- Test only: can a client script press a button by code? Prints what the host offers.
local Players = game:GetService("Players")
task.wait(50)
print("[click2] firesignal=" .. typeof(firesignal) .. " getconnections=" .. typeof(getconnections) .. " replicatesignal=" .. typeof(replicatesignal))
local gui = Players.LocalPlayer:WaitForChild("PlayerGui")
local button = gui:FindFirstChild("Settings") and gui.Settings:FindFirstChild("SETTINGS") and gui.Settings.SETTINGS.ScrollingFrame:FindFirstChild("Seats")
print("[click2] seats button " .. tostring(button) .. " text=" .. tostring(button and button.Text))
if button then
	local okA, errA = pcall(function() return button:Activate() end)
	print("[click2] Activate ok=" .. tostring(okA) .. " " .. tostring(errA) .. " text after=" .. tostring(button.Text))
	local okB, errB = pcall(function() firesignal(button.MouseButton1Click) end)
	print("[click2] firesignal ok=" .. tostring(okB) .. " " .. tostring(errB) .. " text after=" .. tostring(button.Text))
end
