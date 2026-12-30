-- Probe for body-clip (test only). Once a second or so it prints how far each rod reaches (the largest distance of a
-- visible rod part from the rod's middle), how many rod parts are hidden, the stomach bulges, who is seated where,
-- and the test's config name (the StringValue ClipTest in ReplicatedStorage, set by the test's server script).
-- "[cliptest] shot <name>" is printed 4 and 8 s into a config (the test driver takes a screenshot).
-- The player WITHOUT the rod syncs with the one that has it and plays whatever animation ClipTest names, the way the
-- game's menu does (StopAnimationOnHumanoid, then PlayAnimation): the requester takes the pink seat, so the rod ends
-- up on the blue (dominant) one. While a config runs, the camera looks at the two from the rod owner's side.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local me = Players.LocalPlayer
local startedAt = 0
RS:SetAttribute("BodyClipDebug", true)

task.spawn(function()
	local cfg = RS:WaitForChild("ClipTest", 900)
	local other
	for _ = 1, 200 do
		for _, p in ipairs(Players:GetPlayers()) do
			if p ~= me and p.Character and p.Character:FindFirstChild("Rod") then other = p end
		end
		if other then break end
		task.wait(1)
	end
	if not other or (me.Character and me.Character:FindFirstChild("Rod")) then return end
	RS:WaitForChild("SyncEvents"):WaitForChild("SyncPlayer"):FireServer(other)
	task.wait(3)
	local api = RS:WaitForChild("LocalScriptAPI")
	local played
	while true do
		task.wait(0.3)
		local v = cfg.Value
		if v ~= "" and v ~= played then
			played = v
			api.StopAnimationOnHumanoid:FireServer(me.Character.Humanoid)
			pcall(function() api.PlayAnimation:InvokeServer(v, me.Character) end)
		end
	end
end)

local config
local focus = false
-- ClipMode "focus": one animation, the script on for 22 s then off, the camera changing angle every 5 s.
-- ClipMode "video": six 6-second parts, side / behind the partner / above, each once with the script on and once off, a caption saying which.
local function isFocus(mode) return mode ~= nil and (mode.Value == "focus" or mode.Value == "video") end
local function part(mode, age)
	if mode.Value == "video" then
		local slot = math.floor(age / 6) % 6
		return math.floor(slot / 2), slot % 2 == 0
	end
	return math.floor(age / 5) % 3, age < 22
end
local caption
do
	local screen = Instance.new("ScreenGui")
	screen.Name = "ClipCaption"
	screen.IgnoreGuiInset = true
	screen.DisplayOrder = 50
	caption = Instance.new("TextLabel")
	caption.BackgroundColor3 = Color3.new(0, 0, 0)
	caption.BackgroundTransparency = 0.35
	caption.AnchorPoint = Vector2.new(0.5, 0)
	caption.Position = UDim2.new(0.5, 0, 0, 40)
	caption.Size = UDim2.fromOffset(330, 44)
	caption.Font = Enum.Font.GothamBold
	caption.TextSize = 26
	caption.Text = ""
	caption.TextColor3 = Color3.new(1, 1, 1)
	caption.Visible = false
	local corner = Instance.new("UICorner")
	corner.Parent = caption
	caption.Parent = screen
	screen.Parent = me:WaitForChild("PlayerGui")
end
local xrayValue, xrayAt = nil, 0
RunService.RenderStepped:Connect(function()
	local cam = workspace.CurrentCamera
	if not config or config.Value == "" or not focus then return end
	local owner, other
	for _, m in ipairs(workspace:GetChildren()) do
		if m:IsA("Model") and m:FindFirstChildOfClass("Humanoid") and m:FindFirstChild("Torso") then
			if m:FindFirstChild("Rod") then owner = m else other = m end
		end
	end
	if owner and other then
		local mid = (owner.Torso.Position + other.Torso.Position) / 2 + Vector3.new(0, 0.3, 0)
		local t = owner.Torso.CFrame
		local mode = RS:FindFirstChild("ClipMode")
		local eye = mid + t.RightVector * 8 + Vector3.new(0, 1.2, 0)
		if isFocus(mode) then
			-- cycle: side, behind the partner (its back), above
			local angle = part(mode, os.clock() - startedAt)
			if angle == 1 then eye = other.Torso.CFrame:PointToWorldSpace(Vector3.new(0.8, 1.6, 5)) -- behind the partner: its back
			elseif angle == 2 then eye = mid + t.LookVector * 3 + t.RightVector * 3 + Vector3.new(0, 5, 0) end
		end
		-- ReplicatedStorage.ClipXray (made by the test's server script): the partner's torso and head are see-through and the
		-- camera is close, to see the rod inside the body (where it bends and where it ends).
		local xray = RS:FindFirstChild("ClipXray")
		if xray then
			for _, name in ipairs({ "Torso", "Head" }) do
				local body = other:FindFirstChild(name)
				if body then body.Transparency = 0.72 end
			end
			if not isFocus(mode) then eye = mid + t.RightVector * 4.2 + Vector3.new(0, 0.9, 0) end
			if xray:IsA("StringValue") and xray.Value == "top" then eye = mid + Vector3.new(0, 5.2, 0.15) end -- straight down, to see a bend sideways
			if xray:IsA("StringValue") and (xray.Value == "side" or xray.Value == "topx" or xray.Value == "both") then
				-- Everything but the rod see-through, the partner's torso outlined in red; the camera 6 studs to the side of the pair
				-- (or straight above it, "topx"), looking at the middle of the partner's torso.
				local rodModel = owner:FindFirstChild("Rod")
				for _, model in ipairs({ owner, other }) do
					for _, d in ipairs(model:GetDescendants()) do
						if d:IsA("BasePart") then
							if rodModel and d:IsDescendantOf(rodModel) then
								if d.Transparency < 0.99 and d.Color ~= Color3.new(0.1, 1, 0.2) then d.Color = Color3.new(0.1, 1, 0.2) d.Material = Enum.Material.Neon end
								if d:IsA("MeshPart") then d.TextureID = "" end
							elseif d.Parent and d.Parent:IsA("Accessory") then
								d.Transparency = 1
							elseif d.Name ~= "HumanoidRootPart" and d.Transparency < 0.9 then
								d.Transparency = 0.9
							end
						end
					end
				end
				if config.Value ~= xrayValue then xrayValue, xrayAt = config.Value, os.clock() end
				if not other.Head:FindFirstChild("ClipOutline") then
					local box = Instance.new("SelectionBox")
					box.Name = "ClipOutline"
					box.Adornee = other.Head
					box.Color3 = Color3.new(0.2, 0.5, 1)
					box.LineThickness = 0.03
					box.Parent = other.Head
				end
				if not other.Torso:FindFirstChild("ClipOutline") then
					local box = Instance.new("SelectionBox")
					box.Name = "ClipOutline"
					box.Adornee = other.Torso
					box.Color3 = Color3.new(1, 0.1, 0.1)
					box.LineThickness = 0.03
					box.Parent = other.Torso
				end
				local at = other.Torso.Position + Vector3.new(0, 0.8, 0) -- (between the torso and the head: the whole throat is in view)
				local toOwner = owner.Torso.Position - at
				toOwner = Vector3.new(toOwner.X, 0, toOwner.Z)
				local across = toOwner.Magnitude > 0.01 and toOwner.Unit:Cross(Vector3.yAxis) or Vector3.xAxis
				local top = xray.Value == "topx" or (xray.Value == "both" and os.clock() - xrayAt < 7.5)
				if not top then eye = at + across * 7 + Vector3.new(0, 0.5, 0) else eye = at + Vector3.new(0, 8, 0.2) end
				mid = at
			end
		end
		cam.CameraType = Enum.CameraType.Scriptable
		cam.FieldOfView = xray and 38 or (isFocus(mode) and 40 or 32)
		cam.CFrame = CFrame.lookAt(eye, mid)
	end
end)

local last
local started = os.clock()
while true do
	task.wait(0.5)
	config = config or RS:FindFirstChild("ClipTest")
	local value = config and config.Value
	if value ~= last then
		last = value
		started = os.clock()
		focus = value ~= nil and value ~= ""
		print("[cliptest] config " .. tostring(value))
	end
	local age = os.clock() - started
	startedAt = started
	local mode = RS:FindFirstChild("ClipMode")
	if mode and mode.Value == "video" and value and value ~= "" then
		local angle, on = part(mode, age)
		RS:SetAttribute("BodyClip", on)
		caption.Visible = true
		caption.Text = on and "ROD CROP: ON" or "ROD CROP: OFF"
		caption.TextColor3 = on and Color3.fromRGB(110, 230, 120) or Color3.fromRGB(255, 110, 110)
	elseif mode and mode.Value == "focus" and value and value ~= "" then
		-- the script is on for the first half of the config, off for the second; a shot every 5 s, 2 s into each angle
		local on = age < 22
		RS:SetAttribute("BodyClip", on)
		local slot = math.floor(age / 5)
		if age - slot * 5 > 2.5 and age - slot * 5 < 3.1 then
			print(string.format("[cliptest] shot %s-%s-angle%d-%s", value, tostring(slot), slot % 3, on and "ON" or "OFF"))
		end
	elseif value and value ~= "" and ((age > 4 and age < 4.6) or (age > 8 and age < 8.6)) then
		print("[cliptest] shot " .. value .. (age > 6 and "-b" or "-a"))
	end
	local chars = {}
	for _, m in ipairs(workspace:GetChildren()) do
		if m:IsA("Model") and m:FindFirstChildOfClass("Humanoid") and m:FindFirstChild("Torso") then table.insert(chars, m) end
	end
	if isFocus(mode) then
		for _, m in ipairs(chars) do
			for _, acc in ipairs(m:GetChildren()) do
				if acc:IsA("Accessory") and acc.AccessoryType == Enum.AccessoryType.Waist and acc:FindFirstChild("Handle") then acc.Handle.Transparency = 1 end
			end
		end
	end
	local seated = {}
	for _, m in ipairs(chars) do
		local h = m:FindFirstChildOfClass("Humanoid")
		table.insert(seated, m.Name .. "=" .. tostring(h.SeatPart and h.SeatPart.Name or "-"))
	end
	print(string.format("[cliptest] pair %d chars dist=%s anims=%s seats=%s config=%s", #chars, chars[2] and string.format("%.2f", (chars[1].Torso.Position - chars[2].Torso.Position).Magnitude) or "-", workspace:FindFirstChild("GoatAnimFol") and tostring(#workspace.GoatAnimFol:GetChildren()) or "none", table.concat(seated, ","), tostring(value)))
	-- How far the rod's visible parts reach outside the other character's torso box ("poke": the biggest overshoot on
	-- each side, in studs; x/y/z are the torso's own axes, z+ is the back, z- the front, y- the bottom).
	for _, m in ipairs(chars) do
		local rod = m:FindFirstChild("Rod")
		local mid = rod and rod:FindFirstChild("M6DRod")
		if mid then
			for _, o in ipairs(chars) do
				if o ~= m then
					local half = o.Torso.Size / 2
					local worst = { zp = -9, zn = -9, yp = -9, yn = -9, xp = -9, xn = -9 }
					local where
					for _, d in ipairs(rod:GetDescendants()) do
						if d:IsA("BasePart") and d ~= mid and d.Transparency < 0.99 and not d.Name:find("^Particle") then
							local h = d.Size / 2
							for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
								local p = o.Torso.CFrame:PointToObjectSpace(d.CFrame:PointToWorldSpace(Vector3.new(h.X * sx, h.Y * sy, h.Z * sz)))
								if p.Z - half.Z > worst.zp then worst.zp = p.Z - half.Z where = d.Name .. string.format("@%.2f,%.2f,%.2f", p.X, p.Y, p.Z) end
								worst.zn = math.max(worst.zn, -half.Z - p.Z)
								worst.yp = math.max(worst.yp, p.Y - half.Y)
								worst.yn = math.max(worst.yn, -half.Y - p.Y)
								worst.xp = math.max(worst.xp, p.X - half.X)
								worst.xn = math.max(worst.xn, -half.X - p.X)
							end end end
						end
					end
					local centers = {}
					for _, d in ipairs(rod:GetDescendants()) do
						if d:IsA("BasePart") and d ~= mid and d.Transparency < 0.99 and not d.Name:find("^Particle") then
							local c = o.Torso.CFrame:PointToObjectSpace(d.Position)
							local ax = o.Torso.CFrame:VectorToObjectSpace(d.CFrame.LookVector)
							table.insert(centers, string.format("%s c(%.2f,%.2f,%.2f) size(%.2f,%.2f,%.2f) look(%.2f,%.2f,%.2f)", d.Name, c.X, c.Y, c.Z, d.Size.X, d.Size.Y, d.Size.Z, ax.X, ax.Y, ax.Z))
						end
					end
					print("[cliptest] parts " .. table.concat(centers, " | "))
					print(string.format("[cliptest] poke %s's rod past %s's torso: back %.2f front %.2f top %.2f bottom %.2f side %.2f/%.2f (back-most %s) config=%s", m.Name, o.Name, worst.zp, worst.zn, worst.yp, worst.yn, worst.xp, worst.xn, tostring(where), tostring(value)))
				end
			end
		end
		if mid then
			local reach, count, hidden = 0, 0, 0
			for _, d in ipairs(rod:GetDescendants()) do
				if d:IsA("BasePart") and d ~= mid and not d.Name:find("^Particle") then
					if d.Transparency >= 0.99 then
						hidden += 1
					else
						count += 1
						local h = d.Size / 2
						for _, sx in ipairs({ -1, 1 }) do for _, sy in ipairs({ -1, 1 }) do for _, sz in ipairs({ -1, 1 }) do
							reach = math.max(reach, (d.CFrame:PointToWorldSpace(Vector3.new(h.X * sx, h.Y * sy, h.Z * sz)) - mid.Position).Magnitude)
						end end end
					end
				end
			end
			local bulge = workspace:FindFirstChild("ReggieBodyClip") and workspace.ReggieBodyClip:FindFirstChild("StomachBulge")
			print(string.format("[cliptest] %s rod reach %.2f (%d parts, %d hidden) bulge=%s config=%s", m.Name, reach, count, hidden, bulge and string.format("T%.1f %s", bulge.Transparency, tostring(bulge.Size)) or "none", tostring(value)))
		end
	end
end
