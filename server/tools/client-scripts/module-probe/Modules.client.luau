-- Module probe, for STARTER_PLAYER_SCRIPTS: after 25 s, requires the
-- ModuleScripts of ReplicatedStorage.Icon (TopbarPlus, in GOATED(ECH)'s
-- chat), deepest first, and prints each one's result:
-- "[modules] ok|fail <full name> <message>", then "[modules] <ok> ok, <n> failed".
task.wait(25)
local root = game:GetService("ReplicatedStorage"):WaitForChild("Icon", 30)
if not root then print("[modules] no ReplicatedStorage.Icon") return end
local modules = { root }
for _, d in ipairs(root:GetDescendants()) do
	if d:IsA("ModuleScript") then table.insert(modules, d) end
end
local function depth(i) local n = 0; while i do n += 1; i = i.Parent end; return n end
table.sort(modules, function(a, b) return depth(a) > depth(b) end)
local ok, failed = 0, 0
for _, m in ipairs(modules) do
	local success, problem = pcall(require, m)
	if success then ok += 1 else failed += 1 end
	print("[modules] " .. (success and "ok " or "fail ") .. m:GetFullName() .. " " .. (success and "" or tostring(problem)))
end
print(string.format("[modules] %d ok, %d failed", ok, failed))
