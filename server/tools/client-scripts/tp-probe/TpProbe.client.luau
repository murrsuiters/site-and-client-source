-- Test only (sync test): when the server sets Workspace attribute Phase = "walk", this client walks its character about (Move + jumps)
-- for 6 s; at Phase = "report" it prints where it sees every character (own included).
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
task.wait(20)
print("[cliptest] config tp")
local function snapshot(tag)
	local out = {}
	for _, p in ipairs(Players:GetPlayers()) do
		local r = p.Character and p.Character:FindFirstChild("HumanoidRootPart")
		if r then out[#out + 1] = string.format("%s%s=(%.1f,%.1f,%.1f)", p == me and "me:" or "", p.Name, r.Position.X, r.Position.Y, r.Position.Z) end
	end
	print("[tpprobe] " .. tag .. " " .. table.concat(out, " "))
end
local walking = false
RunService:BindToRenderStep("tpwalk", 2000, function()
	local h = me.Character and me.Character:FindFirstChildOfClass("Humanoid")
	if walking and h then
		local t = os.clock()
		h:Move(Vector3.new(math.sin(t * 0.9), 0, math.cos(t * 1.3)), false)
		if math.floor(t * 2) % 5 == 0 then h.Jump = true end
	end
end)
local remote = game:GetService("ReplicatedStorage"):WaitForChild("SyncTest", 120)
remote.OnClientEvent:Connect(function(phase, round)
	if phase == "walk" then walking = true
	elseif phase == "stop" then
		walking = false
		task.spawn(function() -- after the stop: heights over time (own and others'), to see when a remote character settles
			local out = {}
			for i = 1, 24 do
				local line = {}
				for _, p in ipairs(Players:GetPlayers()) do
					local r = p.Character and p.Character:FindFirstChild("HumanoidRootPart")
					if r then line[#line + 1] = string.format("%s%.1f", p == me and "me " or "other ", r.Position.Y) end
				end
				out[#out + 1] = table.concat(line, "/")
				task.wait(0.5)
			end
			print("[tpprobe] SETTLE" .. round .. " " .. table.concat(out, " | "))
		end)
	elseif phase == "report" then snapshot("R" .. round) end
end)
print("[tpprobe] ready")
