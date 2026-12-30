-- Test only (the animations merged from two uploaded games): "local" plays a sample of the new animations through the game's own PlayAnimation
-- (LocalScriptAPI.PlayAnimation:InvokeServer) and reports whether each reached the client player (a copy under Workspace.GoatAnimFol.<name>).
-- Lines start with "[freetest]".
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local say = function(...) print("[freetest]", ...) end
local _ = me.Character or me.CharacterAdded:Wait()
if me.Name ~= "local" then task.wait(200) return end
task.wait(25)
print("[uitest] click play 648 676")
task.wait(15)
local NAMES = {
"FemSitDown ", "Ball suck ", "yumenikki",
"PoundCakeM",
"Lick Remade M",
"BedFondle M",
"PussyRubM",
"TipPlay M",
"Mounted M",
"Cuddle Hug Revamp M",
"BlowingM",
"Blowing%StrokingM",
"BedCuddle M",
"brutal matingpress M",
"ViolentRiding M",
"NEWFrom Behind F",
"LayingPoundingF",
"HandKneelBJ F",
"maxcool10F",
"RimmingHold F",
"RoughSide F",
"LayingCarry F",
"Cuddle Hug Revamp F",
"Couch F1",
"PussyRubF",
"NEWStandBJ F",
"Poledance F",
"Mesmerizer",
"Russian",
"1PPoseTopLedgeSit",
"JumpStyle",
"Stroking",
"21_Ga",
"maxcool18M",
"XD",
"Dr33mF33t",
"rocat28f",
"CEODeskseat",
"22_Ra",
"Robics",
"maxcool16M",
"3SlamF(1)",
"2PSideways1",
"Son1",
"LayWaiting",
"standgudM",
"stand user? f",
"Couch FacefuckM",
"Nine1",
"rodeosupportF",
"LayWithF(Eyeing(2))",
"4P 3 F3",
"RoughPen2",
"OnyxRCarryF",
"bendpushF"
}
local api = RS:WaitForChild("LocalScriptAPI")
local ok, bad = 0, 0
for i, name in ipairs(NAMES) do
	local good, err = pcall(function() return api.PlayAnimation:InvokeServer(name, me.Character) end)
	task.wait(0.9)
	local folder = workspace:FindFirstChild("GoatAnimFol")
	local mine = folder and folder:FindFirstChild(me.Name)
	local found = false
	local kfName, kfCount = "-", 0
	for _, d in ipairs(mine and mine:GetDescendants() or {}) do
		if d:IsA("KeyframeSequence") then kfName, kfCount = d.Name, #d:GetChildren() found = kfCount >= 2 break end
	end
	if i <= 2 then
		local seen = {}
		for _, d in ipairs(mine and mine:GetDescendants() or {}) do if not d:IsA("Keyframe") and not d:IsA("Pose") then table.insert(seen, d.ClassName .. ":" .. d.Name) end end
		say("look", i, name, "| kf", kfName, kfCount, "|", table.concat(seen, ", "):sub(1, 500))
	end
	if false then
		local seen = {}
		for _, d in ipairs(mine and mine:GetDescendants() or {}) do table.insert(seen, d.ClassName .. ":" .. d.Name) end
		local all = {}
		for _, d in ipairs(folder and folder:GetChildren() or {}) do table.insert(all, d.ClassName .. ":" .. d.Name) end
		say("look", i, name, "| mine:", table.concat(seen, ", "):sub(1, 300), "| GoatAnimFol:", table.concat(all, ", "):sub(1, 200))
	end
	if good and found and kfName == name then ok += 1 elseif good and found then ok += 1 say("played, but the copy is named", kfName, "for", name) else bad += 1 say("NOT PLAYING", i, name, "| invoke", tostring(good), tostring(err), "| copy found", tostring(found), "| folder", tostring(mine ~= nil)) end
	pcall(function() api.StopAnimationOnHumanoid:FireServer(me.Character:FindFirstChildOfClass("Humanoid")) end)
	task.wait(0.4)
end
say("RESULT", ok, "played,", bad, "not")
say("done")
