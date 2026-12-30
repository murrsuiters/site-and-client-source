-- 2.1: tool code on the client. Equip with 1, click to activate.
local tool = script.Parent
tool.Equipped:Connect(function(mouse)
	print("[test] tool client Equipped, mouse", mouse ~= nil)
end)
tool.Activated:Connect(function() print(string.format("[test] tool client Activated at %.3f", workspace.DistributedGameTime)) end)
tool.Unequipped:Connect(function() print("[test] tool client Unequipped") end)
