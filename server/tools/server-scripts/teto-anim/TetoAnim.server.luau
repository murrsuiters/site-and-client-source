-- GOATED(ECH)'s Beach map had a dancing figure on a stand (Stand.Teto). Its script was the busiest on the server (a tween on every joint for
-- every keyframe, 250 to 300 script steps a second, 5 to 6 % of the server's time), and its parts made clients send physics for it. It is
-- deleted: from the map templates and from every copy in the Workspace, now and later.
local ServerStorage = game:GetService("ServerStorage")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local count = 0
local function remove(d: Instance)
	if d:IsA("Model") and d.Name == "Teto" and d.Parent and d.Parent.Name == "Stand" then
		count += 1
		d:Destroy()
	end
end
-- (only where maps are: all of ServerStorage is 3.3 million objects, nearly all of them animations' poses, and walking them held every
-- server of the process up for 65 to 95 seconds each time a server started)
for _, root in ipairs({ ServerStorage:FindFirstChild("Maps") or false, ReplicatedStorage:FindFirstChild("Maps") or false, workspace }) do
	if root then
		for _, d in ipairs(root:GetDescendants()) do remove(d) end
	end
end
workspace.DescendantAdded:Connect(function(d) task.defer(remove, d) end)
print("[teto-anim] the Beach stand's dancing figure is deleted (" .. count .. " copies)")
