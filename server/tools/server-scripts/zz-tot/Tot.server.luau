task.wait(15)
for _, d in ipairs(game:GetDescendants()) do
	if d:IsA("Script") and d.Name == "MorphHandler" then
		print("[zzt] SCRIPT", d:GetFullName(), #d.Source)
		local n = 0
		for line in string.gmatch(d.Source, "[^\n]+") do n += 1 if n < 120 then print("[zzt]", string.sub(line, 1, 160)) end end
	end
end
