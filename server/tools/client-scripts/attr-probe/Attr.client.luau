-- Prints the attributes of ReplicatedStorage.AttrTest as the client has them
-- (N4): at start, and again whenever one changes.
local folder = game:GetService("ReplicatedStorage"):WaitForChild("AttrTest", 60)
if not folder then print("[attr] AttrTest never arrived") return end
local function show(tag)
	local names = {}
	for name in pairs(folder:GetAttributes()) do table.insert(names, name) end
	table.sort(names)
	local parts = {}
	for _, name in ipairs(names) do
		local v = folder:GetAttribute(name)
		table.insert(parts, name .. "=" .. typeof(v) .. ":" .. tostring(v))
	end
	print("[attr] " .. tag .. " " .. table.concat(parts, " | "))
end
show("start")
folder.AttributeChanged:Connect(function(name) show("changed " .. name) end)
