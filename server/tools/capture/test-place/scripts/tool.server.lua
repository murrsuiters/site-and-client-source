-- 2.1: tool code on the server (StarterPack -> Backpack -> character).
local tool = script.Parent
tool.Equipped:Connect(function() print("[test] tool server Equipped by", tool.Parent and tool.Parent.Name) end)
tool.Unequipped:Connect(function() print("[test] tool server Unequipped") end)
tool.Activated:Connect(function()
	print(string.format("[test] tool server Activated at %.3f", workspace.DistributedGameTime))
	tool.Handle.Color = Color3.fromRGB(math.random(0, 255), 0, 0)
end)
tool.Deactivated:Connect(function() print("[test] tool server Deactivated") end)
