-- 2.4: server-side DataModel changes on a fixed schedule, each printed, so a
-- capture shows how create, property change, reparent, attribute, tag and
-- DESTROY reach the client. Repeats every 20 s.
local CollectionService = game:GetService("CollectionService")
local folder = Instance.new("Folder")
folder.Name = "DataModelTest"
folder.Parent = workspace
local holder = Instance.new("Folder")
holder.Name = "Holder"
holder.Parent = game:GetService("ReplicatedStorage")
local round = 0
while true do
	round += 1
	task.wait(5)
	local p = Instance.new("Part")
	p.Name = "Made" .. round
	p.Anchored = true
	p.Size = Vector3.new(2, 2, 2)
	p.Position = Vector3.new(-40, 5 + round, -40)
	p.Color = Color3.fromRGB(10 * round % 255, 100, 200)
	p.Parent = folder
	print(string.format("[test] dm create %s at %.3f", p:GetFullName(), workspace.DistributedGameTime))
	task.wait(2)
	p.Transparency = 0.5
	p.Size = Vector3.new(3, 1, 4)
	p.Material = Enum.Material.Neon
	print(string.format("[test] dm props %s Transparency 0.5 Size 3,1,4 Neon at %.3f", p.Name, workspace.DistributedGameTime))
	task.wait(2)
	p:SetAttribute("Round", round)
	p:SetAttribute("Label", "round " .. round)
	CollectionService:AddTag(p, "TestTag")
	print(string.format("[test] dm attributes Round=%d Label=round %d, tag TestTag at %.3f", round, round, workspace.DistributedGameTime))
	task.wait(2)
	p.Parent = holder
	print(string.format("[test] dm reparent %s -> %s at %.3f", p.Name, holder:GetFullName(), workspace.DistributedGameTime))
	task.wait(2)
	p.Parent = folder
	task.wait(1)
	p:Destroy()
	print(string.format("[test] dm destroy %s at %.3f", p.Name, workspace.DistributedGameTime))
	task.wait(8)
end
