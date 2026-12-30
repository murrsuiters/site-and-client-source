-- Test only: logs what CumEvent delivers to this client, and (the player with the rod) presses the Cum button's path itself:
-- the same arguments the game's Vignette script sends.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local remote = RS:WaitForChild("CumEvent")
local function describe(v)
	local t = typeof(v)
	if t == "CFrame" then
		local c = { v:GetComponents() }
		for i, x in ipairs(c) do c[i] = string.format("%.3f", x) end
		return "CFrame(" .. table.concat(c, ",") .. ")"
	elseif t == "Color3" then
		return string.format("Color3(%.3f,%.3f,%.3f)", v.R, v.G, v.B)
	end
	if t == "table" then
		local parts = {}
		for k, x in pairs(v) do table.insert(parts, tostring(k) .. "=" .. typeof(x) .. ":" .. tostring(x)) end
		return "table{" .. table.concat(parts, ",") .. "}"
	end
	return t .. ":" .. tostring(v)
end
remote.OnClientEvent:Connect(function(...)
	local out = {}
	for i = 1, select("#", ...) do table.insert(out, describe((select(i, ...)))) end
	print("[cumprobe] CumEvent arrived: " .. table.concat(out, " | "))
end)
task.wait(55)
local char = me.Character
local rod = char and char:FindFirstChild("Rod")
local particle = rod and rod:FindFirstChild("Particle1")
print("[cumprobe] rod=" .. tostring(rod ~= nil) .. " Particle1=" .. tostring(particle ~= nil))
if particle then
	local cust = particle:FindFirstChild("cust")
	if not cust then
		cust = Instance.new("Part")
		cust.Name = "cust" cust.Size = Vector3.new(0.2, 0.2, 0.2) cust.Anchored = true cust.CanCollide = false cust.Parent = particle cust.Transparency = 1
	end
	cust.CFrame = particle.CFrame * CFrame.new(0, particle.Size.Y / 2 + cust.Size.Y / 2, 0)
	cust.CFrame = CFrame.new(cust.Position, cust.Position + particle.CFrame.UpVector)
	local tip2 = cust.CFrame
	local settings = { Size = 0.05, Lifetime = 20, Color = Color3.new(1, 1, 1), Material = Enum.Material.Plastic }
	local vel = tip2.LookVector * 25
	print("[cumprobe] firing: " .. tostring(tip2.Position) .. " vel " .. tostring(vel))
	local function tryFire(label, ...) print("[cumprobe] sent " .. label) remote:FireServer(label, ...) task.wait(1.5) end
	tryFire("enum-direct", Enum.Material.Plastic)
	tryFire("settings-exact", { Size = 0.05, Lifetime = 20, Color = Color3.new(1, 1, 1), Material = Enum.Material.Plastic })
	print("[cumprobe] the real call")
	remote:FireServer(tip2, tip2.LookVector * 25, char, settings)
	task.wait(6)
	local cumShots = 0
	for _, d in ipairs(workspace:GetDescendants()) do if d.Name == "cumshot" or d.Name == "Cum" then cumShots += 1 end end
	print("[cumprobe] cum objects in workspace: " .. cumShots)
	local toggle = me.PlayerGui:FindFirstChild("Vignette") and me.PlayerGui.Vignette:FindFirstChild("Toggle")
	print("[cumprobe] customisation button: " .. (toggle and ("Visible=" .. tostring(toggle.Visible)) or "missing"))
end
