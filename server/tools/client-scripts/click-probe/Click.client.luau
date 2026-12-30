-- Test only (GUI clicks): the server's ClickTest button (tools/rust or a
-- SERVER_TEST_SCRIPT gives it), as the client sees its clicks.
local player = game:GetService("Players").LocalPlayer
local gui = player:WaitForChild("PlayerGui")
local screen = gui:WaitForChild("ClickTest", 60)
if not screen then print("[clicktest] client: no ClickTest gui") return end
local button = screen:WaitForChild("BigButton")
print("[clicktest] client has the button")
for _, name in ipairs({ "MouseButton1Click", "Activated", "MouseButton1Down" }) do
	button[name]:Connect(function() print("[clicktest] client saw " .. name) end)
end
