-- GOATED(ECH)'s own chat (StarterGui.ChatGui), three fixes that live in the client only (the chat's ModuleScripts are shared with its own scripts, as
-- tools/client-scripts/chat-safety does):
--   * Discord's text styles in chat lines and chat bubbles: *italic*, **bold**, ***both***, __underline__, ~~strike~~ or ~strike~, "# big", "## medium",
--     "### a bit bigger" and "-# small" (a line that starts with it). The chat only did the first ones, and only for lines that carry a title tag.
--   * /w (and the reply you get by clicking a name) with a name that has spaces, and with a verified name: a verified player's display name is
--     "Name <check mark>" (U+E000, gameserver/local-character.mjs), which the command read as the name "Name" and a message "<mark> ...".
--     /w and /bring look for the longest name the text starts with (user name, display name with or without the mark, the /n name).
--   * The Collar window's name box: a display name works there too, not only the start of a user name.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")

local MARK = "\u{E000}"
local RED, PINK = Color3.fromRGB(255, 50, 50), Color3.fromRGB(255, 200, 200)

local function trim(s: string): string
	return (s:match("^%s*(.-)%s*$")) or ""
end
local function plain(s: string): string -- (a display name without the verified mark)
	return trim((s:gsub(MARK, "")))
end

-- ---- text styles -----------------------------------------------------------------------------------------------------------------------
-- (The server already turned & < > into entities.) A line is one of: "-# small", "# big", "## ...", "### ...", else a normal one.
local SIZES = { 30, 25, 21 }
local function styled(text: string, tagged: boolean): string
	if tagged then return text end -- (a line with a title tag goes through the chat's own pass, which keeps its bold, italic and strike)
	local small = text:match("^%-# (.+)$")
	local hashes, body = text:match("^(#+) (.+)$")
	if small then
		text = string.format('<font size="12" color="#b4b4b4">%s</font>', small)
	elseif hashes and #hashes <= 3 then
		text = string.format('<font size="%d"><b>%s</b></font>', SIZES[#hashes], body)
	end
	text = text:gsub("%*%*%*([^\r\n%*]-)%*%*%*", "<b><i>%1</i></b>")
	text = text:gsub("%*%*([^\r\n%*]-)%*%*", "<b>%1</b>")
	text = text:gsub("%*([^\r\n%*]-)%*", "<i>%1</i>")
	text = text:gsub("__([^\r\n_]-)__", "<u>%1</u>")
	text = text:gsub("~~([^\r\n~]-)~~", "<s>%1</s>")
	text = text:gsub("~([^\r\n~]+)~", "<s>%1</s>")
	return text
end

-- ---- chat bubbles -----------------------------------------------------------------------------------------------------------------------
-- The speakers' bubbles (BillboardGuis "ChatBubble" in their heads, made by ServerScriptService.ChatService: a RichText label "Text" that
-- scales to fill the bubble) get the same styles, on this client only. A bubble's text always fills it, so a "# big" bubble is made bigger
-- instead (and "-# small" smaller, grey); the rest (bold, italic, both, underline, strike) is the chat line's own markup.
local BUBBLE_SCALE = { 1.45, 1.25, 1.1 }
local function styleBubble(bubble: Instance)
	if not bubble:IsA("BillboardGui") or bubble.Name ~= "ChatBubble" or bubble:GetAttribute("ReggieStyled") then return end
	local function apply(label: Instance)
		if not label:IsA("TextLabel") or label.Name ~= "Text" or bubble:GetAttribute("ReggieStyled") then return end
		bubble:SetAttribute("ReggieStyled", true)
		-- (the label's text can arrive after the label itself: styled whenever it changes, except to what this wrote)
		local wrote, scaled = nil, false
		local function restyle()
			local text = label.Text
			if text == "" or text == wrote then return end
			local small = text:match("^%-# (.+)$")
			local hashes, body = text:match("^(#+) (.+)$")
			local scale = 1
			if small then
				text, scale = '<font color="#c8c8c8">' .. small .. "</font>", 0.75
			elseif hashes and #hashes <= 3 then
				text, scale = "<b>" .. body .. "</b>", BUBBLE_SCALE[#hashes]
			end
			local ok, out = pcall(styled, text, false)
			wrote = ok and out or text
			label.RichText = true
			label.Text = wrote
			if scale ~= 1 and not scaled then
				scaled = true
				local size = bubble.Size
				bubble.Size = UDim2.new(size.X.Scale * scale, size.X.Offset, size.Y.Scale * scale, size.Y.Offset)
			end
		end
		label:GetPropertyChangedSignal("Text"):Connect(restyle)
		restyle()
	end
	local label = bubble:FindFirstChild("Text", true)
	if label then apply(label) end
	if not bubble:GetAttribute("ReggieStyled") then
		local c
		c = bubble.DescendantAdded:Connect(function(d)
			apply(d)
			if bubble:GetAttribute("ReggieStyled") and c then c:Disconnect() end
		end)
	end
end
local function watchCharacter(character: Model)
	local function watchHead(head: Instance)
		for _, b in ipairs(head:GetChildren()) do styleBubble(b) end
		head.ChildAdded:Connect(styleBubble)
	end
	local head = character:FindFirstChild("Head") or character:WaitForChild("Head", 30)
	if head then watchHead(head) end
	character.ChildAdded:Connect(function(c) if c.Name == "Head" then watchHead(c) end end)
end
local function watchPlayer(p: Player)
	if p.Character then task.spawn(watchCharacter, p.Character) end
	p.CharacterAdded:Connect(watchCharacter)
end
for _, p in ipairs(Players:GetPlayers()) do watchPlayer(p) end
Players.PlayerAdded:Connect(watchPlayer)

-- ---- names ------------------------------------------------------------------------------------------------------------------------------
local custom: { [number]: string } = {} -- the /n names (the chat's NameChangeEvent), also the Player attribute ReggieChatName
local function namesOf(p: Player): { string }
	local list = { p.Name, p.DisplayName, plain(p.DisplayName) }
	local c = custom[p.UserId] or p:GetAttribute("ReggieChatName")
	if type(c) == "string" and c ~= "" then
		table.insert(list, c)
		table.insert(list, plain(c))
	end
	return list
end

-- The player whose name the text starts with (the longest name; the name must end at a space or at the end), and the text after it
-- (without the check mark that comes after a verified name).
local function resolve(text: string): (Player?, string)
	local lower = text:lower()
	local best, bestLen
	for _, p in ipairs(Players:GetPlayers()) do
		for _, n in ipairs(namesOf(p)) do
			local len = #n
			if len > 0 and lower:sub(1, len) == n:lower() then
				local after = text:sub(len + 1, len + 1)
				if (after == "" or after:match("%s")) and (not bestLen or len > bestLen) then best, bestLen = p, len end
			end
		end
	end
	if not best then return nil, text end
	local rest = trim(text:sub(bestLen + 1))
	rest = trim((rest:gsub("^" .. MARK, "")))
	return best, rest
end

-- ---- hooks ------------------------------------------------------------------------------------------------------------------------------
local function hook(chatGui: Instance)
	local m = chatGui:WaitForChild("ChannelManager", 30)
	local c = chatGui:WaitForChild("Commands", 30)
	if not m or not c then return end
	local okM, mod = pcall(require, m)
	local okC, cmd = pcall(require, c)
	if not okM or not okC or type(mod) ~= "table" or type(cmd) ~= "table" or mod.__reggieMarkdown then return end
	mod.__reggieMarkdown = true

	local add = mod.AddMessageToChannel
	mod.AddMessageToChannel = function(self, channel, displayName, message, color, tagText, tagColor)
		if type(message) == "string" and displayName ~= "System" then
			local ok, out = pcall(styled, message, tagText ~= nil and tagText ~= "")
			if ok then message = out end
		end
		return add(self, channel, displayName, message, color, tagText, tagColor)
	end

	local registry = cmd.registry
	local chatEvent = RS:WaitForChild("ChatEvent", 30)
	local whisper = registry and registry.whisper
	if whisper and chatEvent then
		local original = whisper.handler
		whisper.handler = function(args, ctx)
			local target, msg = resolve(table.concat(args, " "))
			if not target then return original(args, ctx) end
			if target == me then
				ctx.addMessage("System", "You cannot whisper yourself.", RED, "System")
			elseif msg == "" then
				ctx.addMessage("System", "Use /w PlayerDisplayName message", RED, "System")
			else
				chatEvent:FireServer("private", target.Name, msg)
				ctx.channelManager:CreateChannel(target.DisplayName)
				ctx.channelManager:SwitchChannel(target.DisplayName)
			end
		end
	end
	local bring = registry and registry.bring
	if bring then
		local original = bring.handler
		bring.handler = function(args, ctx)
			local target = resolve(table.concat(args, " "))
			local event = RS:FindFirstChild("BringPlayerEvent")
			if not target or target == me or not event then return original(args, ctx) end
			event:FireServer(target)
			ctx.addMessage("System", "Attempted to bring " .. target.DisplayName, PINK, "System")
		end
	end
end

local nameChange = RS:FindFirstChild("NameChangeEvent")
if nameChange and nameChange:IsA("RemoteEvent") then
	nameChange.OnClientEvent:Connect(function(p, newName)
		if typeof(p) == "Instance" and p:IsA("Player") and type(newName) == "string" then custom[p.UserId] = newName end
	end)
end

task.spawn(function()
	local chatGui = gui:WaitForChild("ChatGui", 60)
	if chatGui then hook(chatGui) end
end)

-- ---- the Collar window ------------------------------------------------------------------------------------------------------------------
-- Its button looks for a user name that STARTS with the text. When the text is no user name's start, but a display name's (a verified one with
-- its mark, or one with spaces), the box gets that player's user name as the typing ends, before the button is pressed.
local function wireCollar(box: TextBox)
	if box:GetAttribute("ReggieCollarWired") then return end
	box:SetAttribute("ReggieCollarWired", true)
	box.FocusLost:Connect(function()
		local typed = trim(box.Text)
		if typed == "" then return end
		local lower = typed:lower()
		for _, p in ipairs(Players:GetPlayers()) do
			if p.Name:lower():sub(1, #lower) == lower then return end
		end
		local best
		for _, p in ipairs(Players:GetPlayers()) do
			if p ~= me then
				for _, n in ipairs(namesOf(p)) do
					if n:lower():sub(1, #lower) == lower or plain(n):lower():sub(1, #lower) == lower then best = best or p end
				end
			end
		end
		if best then box.Text = best.Name end
	end)
end
local function looksLikeCollar(d: Instance): boolean
	return d:IsA("TextBox") and d.Name == "TextBox" and d.Parent ~= nil and d.Parent.Name == "Frame" and d:FindFirstAncestor("CollarUI") ~= nil
end
for _, d in ipairs(gui:GetDescendants()) do if looksLikeCollar(d) then wireCollar(d :: TextBox) end end
gui.DescendantAdded:Connect(function(d) if looksLikeCollar(d) then wireCollar(d :: TextBox) end end)
