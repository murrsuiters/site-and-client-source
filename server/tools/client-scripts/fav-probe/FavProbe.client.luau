-- Test only (tools/client-scripts/anim-favorites): pin two animations with real clicks on their stars, play one with a real
-- click, and check the order of the list, the headings and the hotkey. A second visit shows they were kept.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local GuiService = game:GetService("GuiService")
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local say = function(...) print("[favtest]", ...) end
local function center(inst) return inst.AbsolutePosition + inst.AbsoluteSize / 2 + GuiService:GetGuiInset() end
local function click(inst, label)
	local sf = inst:FindFirstAncestorOfClass("ScrollingFrame")
	if sf then
		local delta = inst.AbsolutePosition.Y - sf.AbsolutePosition.Y
		sf.CanvasPosition = Vector2.new(0, math.max(0, sf.CanvasPosition.Y + delta - sf.AbsoluteSize.Y / 2))
		task.wait(0.4)
	end
	local c = center(inst)
	print(string.format("[uitest] click %s %d %d", label, c.X, c.Y))
	task.wait(1.5)
end
local function shown(d)
	while d and d ~= gui do
		if d:IsA("GuiObject") and not d.Visible then return false end
		if d:IsA("ScreenGui") and not d.Enabled then return false end
		d = d.Parent
	end
	return true
end
task.wait(30)
for _ = 1, 40 do
	local found
	for _, d in ipairs(gui:GetDescendants()) do
		if (d:IsA("TextButton") or d:IsA("TextLabel")) and d.Text == "Play" and shown(d) then found = d break end
	end
	if not found then break end
	print("[uitest] click play 648 676")
	task.wait(4)
end
task.wait(6)
local menu = gui:WaitForChild("Menu", 30)
local panel = menu:WaitForChild("Animation")
local list = panel:WaitForChild("All_List")
panel.Visible = true
panel.Position = UDim2.new(0.994, 0, 0.324, 0)
list.Visible = true
task.wait(2)
local function find(name)
	for _, b in ipairs(list:GetChildren()) do
		if b:IsA("TextButton") and b.Text:gsub("%s+$", "") == name then return b end
	end
end
local function describe(label)
	local rows = {}
	for _, c in ipairs(list:GetChildren()) do
		if (c:IsA("TextButton") or c:IsA("TextLabel")) and c.Visible then table.insert(rows, c) end
	end
	table.sort(rows, function(a, b) return a.AbsolutePosition.Y < b.AbsolutePosition.Y end)
	local top = {}
	for i = 1, math.min(6, #rows) do
		local star = rows[i]:FindFirstChild("ZZFavStar")
		table.insert(top, (rows[i]:IsA("TextLabel") and ("[" .. rows[i].Text:gsub("%s", "") .. "]") or rows[i].Text:gsub("%s+$", "")) .. (star and star.Text or "") )
	end
	say(label, "top of the list:", table.concat(top, " | "))
end
local layout = list:FindFirstChildOfClass("UIListLayout")
say("list buttons:", #list:GetChildren(), "| sort order:", tostring(layout and layout.SortOrder), "| loaded prefs:", tostring(#list:GetChildren() > 0))
local picks, used = {}, {}
for _, name in ipairs({ "Wiggle", "Sway", "Twerk", "Dance", "Wave", "Spin", "Sit", "Cheer" }) do
	local b = find(name)
	if b and #picks < 3 then table.insert(picks, b) used[b.Text] = true end
end
for _, b in ipairs(list:GetChildren()) do -- (anything else, if those names are not there)
	if #picks >= 3 then break end
	if b:IsA("TextButton") and not used[b.Text] and b.Text:match("^%a+$") then table.insert(picks, b) used[b.Text] = true end
end
local wiggle, twerk, sway = picks[1], picks[2], picks[3]
say("animations used:", picks[1] and picks[1].Text or "-", picks[2] and picks[2].Text or "-", picks[3] and picks[3].Text or "-", "| star on the first:", tostring(wiggle and wiggle:FindFirstChild("ZZFavStar") ~= nil), "| sort order now:", tostring(list:FindFirstChildOfClass("UIListLayout").SortOrder))
describe("start")
print("[uitest] shot fav-0-start")
local already = wiggle and wiggle:FindFirstChild("ZZFavStar") and wiggle.ZZFavStar.Text == "★"
if already then
	say("favorites were kept from the last visit")
else
	click(wiggle.ZZFavStar, "star-wiggle")
	click(twerk.ZZFavStar, "star-twerk")
end
task.wait(1)
describe("after pinning Wiggle and Twerk")
print("[uitest] shot fav-1-pinned")
-- play Sway with a real click on the button (not on its star)
local before = workspace:FindFirstChild("GoatAnimFol") and workspace.GoatAnimFol:FindFirstChild(me.Name) ~= nil
click(sway, "play-sway")
task.wait(4)
local playing = workspace:FindFirstChild("GoatAnimFol") and workspace.GoatAnimFol:FindFirstChild(me.Name) ~= nil
say("playing Sway from the button:", tostring(playing), "(before:", tostring(before) .. ")")
describe("after playing Sway")
print("[uitest] shot fav-2-recent")
-- the hotkey: stop, then Alt+1 plays the first favorite
local api = RS:WaitForChild("LocalScriptAPI")
api.StopAnimationOnHumanoid:FireServer(me.Character.Humanoid)
task.wait(3)
local stopped = not (workspace:FindFirstChild("GoatAnimFol") and workspace.GoatAnimFol:FindFirstChild(me.Name))
say("stopped:", tostring(stopped))
print("[uitest] combo Alt+1")
task.wait(5)
local again = workspace:FindFirstChild("GoatAnimFol") and workspace.GoatAnimFol:FindFirstChild(me.Name) ~= nil
say("Alt+1 plays a favorite:", tostring(again))
print("[uitest] combo Alt+1")
task.wait(4)
local off = not (workspace:FindFirstChild("GoatAnimFol") and workspace.GoatAnimFol:FindFirstChild(me.Name))
say("Alt+1 again stops it:", tostring(off))
-- searching hides the headings
local bar = panel:FindFirstChild("Searchbar")
if bar then
	bar.Text = "wig"
	task.wait(1)
	describe("searching 'wig'")
	bar.Text = ""
end
say("done")
