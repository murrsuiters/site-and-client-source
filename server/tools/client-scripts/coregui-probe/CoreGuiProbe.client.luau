-- CoreGui probe: what the client thinks about its own UI. "[coregui] ..." lines.
local Players = game:GetService("Players")
local StarterGui = game:GetService("StarterGui")
local GuiService = game:GetService("GuiService")
local UIS = game:GetService("UserInputService")
local LogService = game:GetService("LogService")
local function logLine(m, t) if t ~= Enum.MessageType.MessageOutput and not m:find("^%[coregui%]") then print("[coregui] log " .. tostring(t) .. " " .. m:sub(1, 300)) end end
LogService.MessageOut:Connect(logLine)
task.wait(6)
for _, e in ipairs(LogService:GetLogHistory()) do logLine(e.message, e.messageType) end
local function try(name, f) local ok, v = pcall(f); print(string.format("[coregui] %s = %s%s", name, tostring(v), ok and "" or " (error)")) end
try("TopbarEnabled", function() return StarterGui:GetCore("TopbarEnabled") end)
try("GetGuiInset", function() local a, b = GuiService:GetGuiInset(); return tostring(a) .. " / " .. tostring(b) end)
try("TopbarInset", function() return GuiService.TopbarInset end)
for _, t in ipairs({ "All", "Chat", "PlayerList", "Backpack", "Health", "EmotesMenu" }) do
	try("CoreGuiEnabled " .. t, function() return StarterGui:GetCoreGuiEnabled(Enum.CoreGuiType[t]) end)
end
try("Keyboard/Mouse/Touch/Gamepad", function() return table.concat({ tostring(UIS.KeyboardEnabled), tostring(UIS.MouseEnabled), tostring(UIS.TouchEnabled), tostring(UIS.GamepadEnabled) }, ",") end)
try("Platform", function() return UIS:GetPlatform() end)
try("LastInputType", function() return UIS:GetLastInputType() end)
try("Gamepads", function() return #UIS:GetConnectedGamepads() end)
try("GamepadCursorEnabled", function() return GuiService.GamepadCursorEnabled end)
UIS.LastInputTypeChanged:Connect(function(t) print("[coregui] LastInputTypeChanged " .. tostring(t)) end)
try("IsTenFootInterface", function() return GuiService:IsTenFootInterface() end)
try("PreferredInput", function() return UIS.PreferredInput end)
try("ViewportSize", function() return workspace.CurrentCamera.ViewportSize end)
local TCS = game:GetService("TextChatService")
try("IsLoaded", function() return game:IsLoaded() end)
try("ChatMode", function() return Players.LocalPlayer.ChatMode end)
try("ClassicChat/BubbleChat", function() return tostring(Players.ClassicChat) .. "/" .. tostring(Players.BubbleChat) end)
try("TCS:CanUserChatAsync", function() return TCS:CanUserChatAsync(Players.LocalPlayer.UserId) end)
try("Chat:CanUserChatAsync", function() return game:GetService("Chat"):CanUserChatAsync(Players.LocalPlayer.UserId) end)
try("ChatVersion", function() return TCS.ChatVersion end)
for _, c in ipairs(TCS:GetChildren()) do
	try("TCS child " .. c.ClassName .. " " .. c.Name, function()
		local bits = {}
		pcall(function() table.insert(bits, "Enabled=" .. tostring(c.Enabled)) end)
		for _, k in ipairs(c:GetChildren()) do
			local extra = ""
			for _, s in ipairs(k:GetChildren()) do pcall(function() extra ..= " src" .. s.UserId .. ":" .. tostring(s.CanSend) end) end
			table.insert(bits, k.ClassName .. ":" .. k.Name .. extra)
		end
		return table.concat(bits, " ")
	end)
end
try("ChatActive", function() return StarterGui:GetCore("ChatActive") end)
try("SetCore ChatActive", function() StarterGui:SetCore("ChatActive", true); task.wait(1); return StarterGui:GetCore("ChatActive") end)
try("ChatWindowConfiguration.Enabled", function() return TCS.ChatWindowConfiguration.Enabled end)
try("ChatInputBarConfiguration.Enabled", function() return TCS.ChatInputBarConfiguration.Enabled end)
try("CoreGui children", function()
	local out = {}
	for _, c in ipairs(game:GetService("CoreGui"):GetChildren()) do
		local kids = {}
		for _, k in ipairs(c:GetChildren()) do table.insert(kids, k.Name .. (k:IsA("GuiObject") and (k.Visible and "+" or "-") or "")) end
		table.insert(out, c.ClassName .. ":" .. c.Name .. (c:IsA("LayerCollector") and (c.Enabled and "[on]" or "[off]") or "") .. "{" .. table.concat(kids, ",") .. "}")
	end
	return table.concat(out, " ")
end)
GuiService.MenuOpened:Connect(function() print("[coregui] MenuOpened") end)
GuiService.MenuClosed:Connect(function() print("[coregui] MenuClosed") end)
for _ = 1, 20 do task.wait(1); print("[coregui] tick MenuIsOpen=" .. tostring(GuiService.MenuIsOpen) .. " inset=" .. tostring(GuiService.TopbarInset)) end
