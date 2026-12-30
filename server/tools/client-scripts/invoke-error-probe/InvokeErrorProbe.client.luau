-- Test only: what InvokeServer does when the server's OnServerInvoke throws,
-- yields, or returns ("[invoke] ..." lines). On Roblox an error comes back to
-- the caller as an error; it never leaves the caller waiting.
local RS = game:GetService("ReplicatedStorage")
local fn = RS:WaitForChild("InvokeErrorTest", 60)
if not fn then print("[invoke] no remote") return end
for _, mode in ipairs({ "ok", "error", "yield-error", "nil-index" }) do
	local done = false
	task.spawn(function()
		local t = os.clock()
		local ok, result = pcall(function() return fn:InvokeServer(mode) end)
		done = true
		print(string.format("[invoke] %s: ok=%s result=%s after %.1f s", mode, tostring(ok), tostring(result), os.clock() - t))
	end)
	for _ = 1, 100 do if done then break end task.wait(0.1) end
	if not done then print("[invoke] " .. mode .. ": no answer after 10 s") end
end
