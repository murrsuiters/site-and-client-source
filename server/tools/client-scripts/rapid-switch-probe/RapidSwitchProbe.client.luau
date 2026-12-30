-- Test only (GOATED(ECH)'s animation menu): click one animation, then another
-- right away, then a third later, each as the menu does it (StopAnimationOnHumanoid,
-- then PlayAnimation). Prints ("[rapid] ...") whether each PlayAnimation returned,
-- with an error, or not at all: the menu waits for it before it takes another click.
local RS = game:GetService("ReplicatedStorage")
local me = game:GetService("Players").LocalPlayer
local char = me.Character or me.CharacterAdded:Wait()
local api = RS:WaitForChild("LocalScriptAPI", 60)
task.wait(25)
local function click(name)
	local done, ok, err = false, nil, nil
	task.spawn(function()
		api.StopAnimationOnHumanoid:FireServer(char.Humanoid)
		ok, err = pcall(function() return api.PlayAnimation:InvokeServer(name, char) end)
		done = true
	end)
	return function() return done, ok, err end
end
local a = click("FemSitDown ")
local b = click("Cuddle Hug ")
task.wait(8)
for label, state in pairs({ first = a, second = b }) do
	local done, ok, err = state()
	print(string.format("[rapid] %s click: %s", label, done and (ok and "returned" or ("error: " .. tostring(err))) or "no answer after 8 s"))
end
local c = click("FemSitDown ")
task.wait(8)
local done, ok, err = c()
print(string.format("[rapid] later click: %s", done and (ok and "returned" or ("error: " .. tostring(err))) or "no answer after 8 s"))
