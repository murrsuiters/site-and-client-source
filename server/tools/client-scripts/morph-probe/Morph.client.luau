-- Test only (GOATED(ECH)'s morph menu): what a player's clicks do. The
-- category button's ListMorphs (as the menu's UIHandler sends it), then a
-- click on the first morph in the Selection list, sent as the click relay
-- (tools/client-scripts/gui-click-relay) sends a real click.
local player = game:GetService("Players").LocalPlayer
local gui = player:WaitForChild("PlayerGui")
local menu
for _ = 1, 90 do
	menu = gui:FindFirstChild("Menu", true)
	if menu and menu:FindFirstChild("ListMorphs") and menu:FindFirstChild("MorphComplex") then break end
	task.wait(1)
end
if not (menu and menu:FindFirstChild("ListMorphs")) then print("[morphprobe] no morph menu") return end
task.wait(10) -- the menu's MorphHandler starts after 6 s
local category
for _, d in ipairs(menu.MorphComplex:GetDescendants()) do
	if d:IsA("GuiButton") and d.Parent.Name == "1Pink" and d.Parent:FindFirstChild("Color") and d.Parent:FindFirstChild("Value") then category = d break end
end
if not category then print("[morphprobe] no 1Pink category button") return end
local character = player.Character or player.CharacterAdded:Wait()
local before = #character:GetDescendants()
menu.ListMorphs:FireServer(category)
local list = menu:WaitForChild("Selection"):WaitForChild("List")
local item
for _ = 1, 30 do
	for _, c in ipairs(list:GetChildren()) do
		if c:IsA("GuiButton") then item = c break end
	end
	if item then break end
	task.wait(0.5)
end
if not item then print("[morphprobe] the Selection list stayed empty") return end
print("[morphprobe] list has", #list:GetChildren(), "children; clicking", item.Text)
local relay = game:GetService("StarterPlayer").StarterPlayerScripts:WaitForChild("GuiClickRelay"):WaitForChild("GuiClick")
relay:FireServer(item, "MouseButton1Click")
task.wait(4)
print("[morphprobe] 1Pink value:", category.Parent.Value.Value, "| character objects", before, "->", #player.Character:GetDescendants())
