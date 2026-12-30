-- Prints sequence, range, pivot and font values as the client received them
-- (N7): ReplicatedStorage.TypesTest is made by a server test script.
local folder = game:GetService("ReplicatedStorage"):WaitForChild("TypesTest", 60)
if not folder then print("[types] TypesTest never arrived") return end
task.wait(1)
local function seq(s)
	local parts = {}
	for _, k in ipairs(s.Keypoints) do
		local v = k.Value
		table.insert(parts, string.format("t%.2f v%s e%.2f", k.Time, typeof(v) == "Color3" and string.format("(%.2f,%.2f,%.2f)", v.R, v.G, v.B) or string.format("%.2f", v), typeof(v) == "Color3" and 0 or k.Envelope))
	end
	return table.concat(parts, " / ")
end
local e = folder:FindFirstChildOfClass("ParticleEmitter")
if e then
	print("[types] size " .. seq(e.Size))
	print("[types] color " .. seq(e.Color))
	print("[types] lifetime " .. tostring(e.Lifetime.Min) .. " " .. tostring(e.Lifetime.Max) .. " speed " .. tostring(e.Speed.Min) .. " " .. tostring(e.Speed.Max))
end
local m = folder:FindFirstChildOfClass("Model")
if m then print("[types] pivot " .. tostring(m.WorldPivot.Position)) end
local t = folder:FindFirstChildOfClass("TextLabel")
if t then print("[types] font " .. tostring(t.FontFace.Family) .. " " .. tostring(t.FontFace.Weight) .. " " .. tostring(t.FontFace.Style)) end
print("[types] done")
