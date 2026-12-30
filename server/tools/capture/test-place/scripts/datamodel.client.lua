-- 2.4: what the client sees of the server's DataModel changes.
local CollectionService = game:GetService("CollectionService")
local folder = workspace:WaitForChild("DataModelTest")
local function watch(p)
	print(string.format("[test] client dm added %s at %.3f", p:GetFullName(), workspace.DistributedGameTime))
	p.Changed:Connect(function(prop)
		if prop == "Transparency" or prop == "Size" or prop == "Material" or prop == "Parent" then
			print("[test] client dm changed", p.Name, prop, tostring(p[prop]))
		end
	end)
	p.AttributeChanged:Connect(function(attr) print("[test] client dm attribute", p.Name, attr, p:GetAttribute(attr)) end)
	p.Destroying:Connect(function() print(string.format("[test] client dm destroying %s at %.3f", p.Name, workspace.DistributedGameTime)) end)
end
folder.ChildAdded:Connect(watch)
folder.ChildRemoved:Connect(function(p) print("[test] client dm removed", p.Name, "parent now", tostring(p.Parent)) end)
CollectionService:GetInstanceAddedSignal("TestTag"):Connect(function(p) print("[test] client dm tag added", p.Name) end)
