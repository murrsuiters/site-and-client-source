-- GOATED(ECH): no chat bubbles (and no typing dots) while this player is in freecam, so they don't get in the shot.
-- The game's own freecam (P: StarterPlayerScripts.Freecam, patched in the place to say so) and the phone freecam
-- (tools/client-scripts/mobile-freecam) set the ReplicatedStorage attribute ReggieFreecamOn while they run. The speakers' bubbles are BillboardGuis
-- named ChatBubble / TypingBubble in their heads (ServerScriptService.ChatService): they are switched off here, on this client only,
-- and back on when freecam ends.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")

local hidden = {} -- bubble -> true (the ones this script switched off)

local function inFreecam()
	return RS:GetAttribute("ReggieFreecamOn") == true
end

local function sweep(on)
	for _, p in ipairs(Players:GetPlayers()) do
		local head = p.Character and p.Character:FindFirstChild("Head")
		if head then
			for _, c in ipairs(head:GetChildren()) do
				if c:IsA("BillboardGui") and (c.Name == "ChatBubble" or c.Name == "TypingBubble") then
					if on then
						if c.Enabled then hidden[c] = true c.Enabled = false end
					elseif hidden[c] then
						hidden[c] = nil
						c.Enabled = true
					end
				end
			end
		end
	end
	if not on then
		for c in pairs(hidden) do
			if c.Parent then c.Enabled = true end
			hidden[c] = nil
		end
	end
end

local was = false
while true do
	local ok, now = pcall(inFreecam)
	if not ok then now = false end
	if now then sweep(true) elseif was then sweep(false) end
	was = now
	task.wait(0.2)
end
