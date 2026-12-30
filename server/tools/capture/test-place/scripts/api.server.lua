-- 2.6: common Roblox APIs on the server with exact printed results, to
-- compare our runtime with real Roblox.
local TweenService = game:GetService("TweenService")
local CollectionService = game:GetService("CollectionService")
local Debris = game:GetService("Debris")
local HttpService = game:GetService("HttpService")
local RunService = game:GetService("RunService")
task.wait(4)
local function check(label, ...) print("[test] api", label, ...) end

-- math and strings
check("math", math.floor(7.8), math.clamp(15, 0, 10), string.format("%.2f", math.pi), #("hello"):rep(3))
check("vector", (Vector3.new(1, 2, 3) + Vector3.new(4, 5, 6)), Vector3.new(3, 4, 0).Magnitude, Vector3.new(1, 0, 0):Cross(Vector3.new(0, 1, 0)))
local cf = CFrame.new(1, 2, 3) * CFrame.Angles(0, math.rad(90), 0)
check("cframe", cf.Position, cf.LookVector, (cf * CFrame.new(0, 0, -5)).Position)
check("color", Color3.fromRGB(255, 128, 0), BrickColor.new("Bright red").Color, Color3.new(1, 0, 0):Lerp(Color3.new(0, 0, 1), 0.5))
check("udim", UDim2.new(0.5, 10, 1, -20), UDim2.fromScale(1, 1))

-- instances
local a = Instance.new("Part")
a.Name = "ApiPart"
a.Anchored = true
a.Position = Vector3.new(-40, 3, 40)
a.Parent = workspace
local b = a:Clone()
b.Name = "ApiClone"
b.Parent = workspace
check("clone", b.Name, b.Position, b.Anchored, a:IsA("BasePart"), a.ClassName, #workspace:GetChildren() > 0)
check("find", workspace:FindFirstChild("ApiPart") ~= nil, workspace:FindFirstChild("Missing") == nil, game:GetService("ReplicatedStorage"):IsDescendantOf(game))

-- attributes and tags
a:SetAttribute("Number", 42)
a:SetAttribute("Text", "hi")
CollectionService:AddTag(a, "ApiTag")
check("attributes", a:GetAttribute("Number"), a:GetAttribute("Text"), #CollectionService:GetTagged("ApiTag"), CollectionService:HasTag(a, "ApiTag"))

-- events
local bindable = Instance.new("BindableEvent")
bindable.Event:Connect(function(x, y) check("bindable", x, y) end)
bindable:Fire(1, "two")
local fn = Instance.new("BindableFunction")
fn.OnInvoke = function(x) return x * 3 end
check("bindablefunction", fn:Invoke(14))

-- spatial queries
local params = RaycastParams.new()
params.FilterType = Enum.RaycastFilterType.Include
params.FilterDescendantsInstances = { workspace:WaitForChild("RaycastFloor") }
local hit = workspace:Raycast(Vector3.new(-40, 20, 40), Vector3.new(0, -50, 0), params)
check("raycast", hit and hit.Instance.Name, hit and hit.Position, hit and hit.Normal)
local overlap = workspace:GetPartsInPart(workspace.RaycastFloor)
check("getpartsinpart", #overlap)

-- JSON
local json = HttpService:JSONEncode({ a = 1, b = { 2, 3 } })
check("json", json, HttpService:JSONDecode(json).b[2])

-- timers
local t0 = os.clock()
task.delay(0.5, function() check("delay", string.format("%.1f", os.clock() - t0)) end)
local steps = 0
local conn = RunService.Heartbeat:Connect(function() steps += 1 end)
task.wait(1)
conn:Disconnect()
check("heartbeat per second", steps)

-- tween: TweenTarget moves from (40, 5, 40) to (40, 15, 40) over 2 s
local target = workspace:WaitForChild("TweenTarget")
local tween = TweenService:Create(target, TweenInfo.new(2, Enum.EasingStyle.Linear), { Position = Vector3.new(40, 15, 40) })
tween:Play()
tween.Completed:Wait()
check("tween done", target.Position)

-- debris
local temp = Instance.new("Part")
temp.Name = "DebrisPart"
temp.Anchored = true
temp.Parent = workspace
Debris:AddItem(temp, 1)
task.wait(1.5)
check("debris gone", temp.Parent == nil)

-- humanoid damage (first player's character)
local Players = game:GetService("Players")
local player = Players:GetPlayers()[1] or Players.PlayerAdded:Wait()
local character = player.Character or player.CharacterAdded:Wait()
local humanoid = character:WaitForChild("Humanoid")
humanoid:TakeDamage(10)
check("humanoid", humanoid.Health, humanoid.MaxHealth, humanoid.WalkSpeed, humanoid.JumpPower, humanoid.JumpHeight)

-- datastore (may fail in an unpublished or API-disabled place)
local ok, err = pcall(function()
	local store = game:GetService("DataStoreService"):GetDataStore("TestStore")
	store:SetAsync("key", 123)
	return store:GetAsync("key")
end)
check("datastore", ok, err)
check("done")
