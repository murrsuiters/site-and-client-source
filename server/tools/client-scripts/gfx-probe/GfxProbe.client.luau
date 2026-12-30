-- Test only (phone emulation): what tools/client-scripts/phone-graphics and the server's phone lighting left on this client.
local Lighting = game:GetService("Lighting")
local StarterGui = game:GetService("StarterGui")
task.wait(50)
local on, off = {}, {}
for _, x in ipairs(Lighting:GetChildren()) do
	if x:IsA("PostEffect") then table.insert(x.Enabled and on or off, x.ClassName) end
end
local lights, shadowed, emitters, rate = 0, 0, 0, 0
for _, d in ipairs(workspace:GetDescendants()) do
	if d:IsA("Light") then lights += 1; if d.Shadows then shadowed += 1 end end
	if d:IsA("ParticleEmitter") then emitters += 1; rate += d.Rate end
end
local ok, tech = pcall(function() return tostring(Lighting.Technology) end)
print(string.format("[gfx] technology=%s shadows=%s effects on={%s} off={%s} lights=%d shadowed=%d emitters=%d rate=%.0f emotes=%s health=%s backpack=%s",
	ok and tech or "?", tostring(Lighting.GlobalShadows), table.concat(on, ","), table.concat(off, ","), lights, shadowed, emitters, rate,
	tostring(StarterGui:GetCoreGuiEnabled(Enum.CoreGuiType.EmotesMenu)), tostring(StarterGui:GetCoreGuiEnabled(Enum.CoreGuiType.Health)),
	tostring(StarterGui:GetCoreGuiEnabled(Enum.CoreGuiType.Backpack))))
