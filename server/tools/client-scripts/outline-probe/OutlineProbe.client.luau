-- Test only: the local character's Highlights (outline-probe; the black outline of the character template).
local me = game:GetService("Players").LocalPlayer
local character = me.Character or me.CharacterAdded:Wait()
task.wait(20)
for _, h in ipairs(me.Character:GetChildren()) do
	if h:IsA("Highlight") then print(string.format("[outline] %s enabled=%s outlineT=%.2f fillT=%.2f adornee=%s", h.Name, tostring(h.Enabled), h.OutlineTransparency, h.FillTransparency, h.Adornee and h.Adornee:GetFullName() or "nil")) end
end
print("[outline] done")
