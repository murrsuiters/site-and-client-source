-- Test only (tools/server-scripts/morph-test/AiChatTest): prints the chat window's lines a while after the server sent the bot's lines. "[aichat]"
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[freetest]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
local function chatLines()
	local out = {}
	local g = gui:FindFirstChild("ChatGui")
	local frame = g and g:FindFirstChild("ChatContainer") and g.ChatContainer:FindFirstChild("ChatFrame")
	for _, f in ipairs(frame and frame:GetChildren() or {}) do
		if f:IsA("Frame") then
			local b = f:FindFirstChildOfClass("TextButton")
			if b then table.insert(out, (b.Text:gsub("<[^>]+>", ""):gsub("&quot;", '"'))) end
		end
	end
	return out
end
task.wait(25)
print("[uitest] click play 648 676")
task.wait(95)
say(me.Name, "scope", tostring(me:GetAttribute("ReggieChatScope")), "| chat:", "[" .. table.concat(chatLines(), " | ") .. "]")
task.wait(10)
say(me.Name, "done")
