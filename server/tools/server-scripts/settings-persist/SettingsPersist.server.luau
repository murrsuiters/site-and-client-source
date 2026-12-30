-- GOATED(ECH): the game's own settings toggles (StarterGui.Settings and ThemesGui) keep their state between visits.
--
-- Each of those buttons is a LocalScript with its state in a local variable; nothing outside can press a button, so the scripts
-- themselves are changed here, once, when the server starts (before any player's GUI is copied): a line that saves the new state
-- (shared.ReggieSettings.set, tools/client-scripts/settings-store) is added where the script flips it, and a few lines at the end
-- (or at a named place) put the saved state back the way a click would. A line that is not found (the game's script changed) is
-- skipped with a warning; the rest of that script is left alone.
--   Seats (hide seats)         "seats"          Autoseat                "autoseat"
--   LegacySounds / LocalSounds "localmoans"     UI hover sounds         "hoversounds_off"
--   Arousal Meter              "arousal"        Themes                  "theme" (the theme's name)
-- Not kept, on purpose: the buttons that only open a panel (Music, Collar, Face, Rooms, AI settings: its API key is a secret),
-- the bot choice (bot 1 / bot 2). Collide (a server setting) is kept by tools/server-scripts/rooms; Tags by tools/client-scripts/player-tags.
local StarterGui = game:GetService("StarterGui")

local PRELUDE = [[local __S = {
	get = function(key, default)
		local waited = 0
		while not shared.ReggieSettings and waited < 100 do task.wait(0.05) waited += 1 end
		if shared.ReggieSettings then return shared.ReggieSettings.get(key, default) end
		return default
	end,
	set = function(key, value) if shared.ReggieSettings then shared.ReggieSettings.set(key, value) end end,
}
]]

local function find(path)
	local at = StarterGui
	for part in path:gmatch("[^/]+") do
		at = at and at:FindFirstChild(part)
	end
	return at
end

-- edits: { { find, replace } ... } (plain text, first match), append: text added at the end.
local function patch(path, edits, append)
	local script = find(path)
	if not (script and script:IsA("LuaSourceContainer")) then warn("[settings-persist] not found: " .. path) return end
	local source = script.Source
	local changed = 0
	for _, edit in ipairs(edits) do
		local from, to = source:find(edit[1], 1, true)
		if from then
			source = source:sub(1, from - 1) .. edit[2] .. source:sub(to + 1)
			changed += 1
		else
			warn("[settings-persist] " .. path .. ": line not found: " .. edit[1]:sub(1, 50))
		end
	end
	if append then source = source .. "\n" .. append .. "\n" changed += 1 end
	if changed > 0 then
		script.Source = PRELUDE .. source
		print("[settings-persist] patched " .. path .. " (" .. changed .. " changes)")
	end
end

local ROW = "Settings/SETTINGS/ScrollingFrame/"

-- Hide seats: the script's own state is `enabled`; its label script (ToggleColors) has its own `enabled`.
patch(ROW .. "Seats/LocalScript", { { "enabled = not enabled", "enabled = not enabled\n\t__S.set(\"seats\", enabled)" } }, [[
task.spawn(function()
	if __S.get("seats", false) and not enabled then
		enabled = true
		for seat in pairs(Trans) do
			if seat and seat:IsDescendantOf(game.Workspace) then seat.Transparency = 1 end
		end
		script.Parent.BackgroundColor3 = Color3.new(1, 0, 0)
	end
end)]])
patch(ROW .. "Seats/ToggleColors", {}, [[
task.spawn(function()
	if __S.get("seats", false) then
		enabled = true
		button.Text = "Enable Seats"
	end
end)]])

patch(ROW .. "AutoSeat/LocalScript", { { "toggleEvent:FireServer(isEnabled)", "toggleEvent:FireServer(isEnabled)\n\t__S.set(\"autoseat\", isEnabled)" } }, [[
task.spawn(function()
	local saved = __S.get("autoseat", true)
	if saved ~= isEnabled then
		isEnabled = saved
		toggleEvent:FireServer(isEnabled)
		updateButtonVisuals()
	end
end)]])

patch(ROW .. "Sound/SoundSwitch", { { "player:SetAttribute(\"UseLocalMoans\", newState)", "player:SetAttribute(\"UseLocalMoans\", newState)\n\t__S.set(\"localmoans\", newState)" } }, [[
task.spawn(function()
	if __S.get("localmoans", false) then
		player:SetAttribute("UseLocalMoans", true)
		button.Text = LOCAL_TEXT
		button.BackgroundColor3 = LOCAL_COLOR
	end
end)]])

patch(ROW .. "UIHoverSounds/LocalScript", { { "uiHoverSounds.Disabled = not uiHoverSounds.Disabled", "uiHoverSounds.Disabled = not uiHoverSounds.Disabled\n\t\t__S.set(\"hoversounds_off\", uiHoverSounds.Disabled)" } }, [[
task.spawn(function()
	if __S.get("hoversounds_off", false) then
		local sounds = game.Players.LocalPlayer:WaitForChild("PlayerGui"):WaitForChild("UIHoverSounds", 30)
		if sounds then sounds.Disabled = true end
	end
end)]])

-- Arousal Meter: put back before the script goes on to define its loop.
patch(ROW .. "Arousal Meter/MeterManager", {
	{ "isEnabled = not isEnabled", "isEnabled = not isEnabled\n\t__S.set(\"arousal\", isEnabled)" },
	{ "local function getTip(char)", [[task.spawn(function()
	if __S.get("arousal", false) and not isEnabled then
		isEnabled = true
		updateButtonVisuals()
	end
end)

local function getTip(char)]] },
})

-- Themes: the click handler of each theme button knows the theme's name.
patch("ThemesGui/LocalScript", {
	{ "btn.MouseButton1Click:Connect(function()", "btn.MouseButton1Click:Connect(function()\n\t\t__S.set(\"theme\", name)" },
	{ "local function updateCanvas()", [[task.spawn(function()
	local saved = __S.get("theme", "Default")
	if saved ~= "Default" and themes[saved] then apply(themes[saved]) end
end)

local function updateCanvas()]] },
})
print("[settings-persist] done")
