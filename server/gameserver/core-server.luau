-- Built-in server CoreScript (always run, server.mjs): answers the remote
-- functions in RobloxReplicatedStorage that the client's own UI calls, as a
-- Roblox server's ServerStarterScript and ServerInGameMenu do.
local storage = game:GetService("RobloxReplicatedStorage")

local function answer(name, value)
	local remote = storage:FindFirstChild(name)
	if remote then
		remote.OnServerInvoke = function()
			return value
		end
	end
end

answer("GetServerVersion", "0.748.0.7481526 (private server)")
answer("GetServerChannel", "production")
answer("GetServerType", "StandardServer")
