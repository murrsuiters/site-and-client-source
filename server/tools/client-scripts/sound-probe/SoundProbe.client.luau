-- Test only (phone emulation): GOATED(ECH)'s animation sounds. The character's HumanoidRootPart folders (Moan, Sex,
-- LocalMoans: native/replication character.rs starter_character_extras), then the plap path the animation script uses
-- (ReplicatedStorage.SexSound:FireServer(name, character) -> the server's LocalSoundEvent -> LocalAudioHandler plays a
-- copy under the HumanoidRootPart): whether the event comes back and the sound loads and plays.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local me = Players.LocalPlayer
local say = function(...) print("[sound]", ...) end
task.wait(30)
local char = me.Character or me.CharacterAdded:Wait()
local root = char:WaitForChild("HumanoidRootPart", 10)
for _, name in ipairs({ "Moan", "Sex", "LocalMoans" }) do
	local f = root and root:FindFirstChild(name)
	say(name, f and (#f:GetChildren() .. " sounds") or "MISSING")
end
say("Values", char:FindFirstChild("Values") and "ok" or "MISSING", "Plap attribute", tostring(me:GetAttribute("Plap")))
local event = RS:WaitForChild("LocalSoundEvent", 10)
if event then
	event.OnClientEvent:Connect(function(category, a, b) say("LocalSoundEvent", category, tostring(a), b and b.Name or "-") end)
end
root.ChildAdded:Connect(function(c)
	if c:IsA("Sound") then
		task.wait(1.5)
		say("played", c.Name, c.SoundId, "loaded", tostring(c.IsLoaded), "length", string.format("%.2f", c.TimeLength), "playing", tostring(c.IsPlaying))
	end
end)
for i = 1, 3 do
	RS:WaitForChild("SexSound"):FireServer("Transmit", char)
	task.wait(3)
end
local wet = RS:FindFirstChild("Sounds") and RS.Sounds:FindFirstChild("Wet")
say("ReplicatedStorage.Sounds.Wet", wet and (#wet:GetChildren() .. " sounds") or "MISSING")
