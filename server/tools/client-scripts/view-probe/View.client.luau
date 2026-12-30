-- Test only: daytime, the character moved into GOATED(ECH)'s beach camp
-- (van, tents, rocks, palms), to look at materials and textures in a
-- screenshot (the test clicks Play first).
local player = game:GetService("Players").LocalPlayer
local gs = UserSettings():GetService("UserGameSettings")
print("[view] quality before", tostring(gs.SavedQualityLevel))
if os.getenv == nil then end
local ok, err = pcall(function() gs.SavedQualityLevel = Enum.SavedQualitySetting.QualityLevel10 end)
print("[view] quality set", ok, err, tostring(gs.SavedQualityLevel))
task.wait(45)
local van
for _, d in ipairs(workspace:GetDescendants()) do
	if d.Name == "destroyed transit van mesh" then van = d break end
end
if not van then print("[view] no van") return end
local at = van:IsA("BasePart") and van.Position or van:GetPivot().Position
local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")
if root then root.CFrame = CFrame.lookAt(at + Vector3.new(-4, 4, 26), at + Vector3.new(0, 4, -40)) end
for _ = 1, 300 do game:GetService("Lighting").ClockTime = 14 task.wait(0.1) end
print("[view] done")
