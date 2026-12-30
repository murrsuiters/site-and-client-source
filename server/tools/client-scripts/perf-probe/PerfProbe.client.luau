-- Test only: reports what Performance mode changed on this client (Lighting, effects, the template folders, the lite flag's effects).
local Lighting = game:GetService("Lighting")
local RS = game:GetService("ReplicatedStorage")
local UIS = game:GetService("UserInputService")
task.wait(25)
print("[cliptest] config perf") -- (the driver presses the intro's Play)
task.wait(40)
local on = {}
for _, d in ipairs(Lighting:GetDescendants()) do
	if d:IsA("BloomEffect") or d:IsA("SunRaysEffect") or d:IsA("DepthOfFieldEffect") or d:IsA("BlurEffect") then
		on[#on + 1] = d.ClassName .. "=" .. tostring(d.Enabled)
	end
end
local maps = RS:FindFirstChild("Maps")
print(string.format("[perfprobe] touch=%s keyboard=%s globalShadows=%s effects={%s} ReplicatedStorage.Maps children=%s", tostring(UIS.TouchEnabled), tostring(UIS.KeyboardEnabled), tostring(Lighting.GlobalShadows), table.concat(on, ","), maps and #maps:GetDescendants() or "none"))
