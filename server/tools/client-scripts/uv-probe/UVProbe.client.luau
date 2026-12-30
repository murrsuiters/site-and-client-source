-- Test only: prints what this client sees on a UV morph's Cloth parts (texture, transparency, size) once a morph is applied.
local Players = game:GetService("Players")
local me = Players.LocalPlayer
task.wait(60)
for _ = 1, 12 do
	local c = me.Character
	if c then
		for _, d in ipairs(c:GetDescendants()) do
			if d:IsA("MeshPart") and (d.Name == "Cloth" or d.Name == "color5") then
				print(("[uvprobe] %s tex=%s T=%.2f size=%s mesh=%s color=%s"):format(d:GetFullName(), tostring(d.TextureID), d.Transparency, tostring(d.Size), tostring(d.MeshId), tostring(d.Color)))
			end
		end
	end
	task.wait(5)
end
