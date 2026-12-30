# PrivateServerTest.rbxlx

A place for stock captures. Every feature prints exact ground truth to the
output (lines start with `[test]`), so a capture can be decoded against known
values. Rebuild after editing `scripts/`:

    python3 tools/capture/test-place/build-test-place.py

## What's in it

| Task | Thing | Where | What a capture shows |
| --- | --- | --- | --- |
| physics | VelocityPad (orange) | (30, 0, 0) | Server sets your velocity to (0, 120, 0): does real Roblox apply it to a client-owned character? |
| physics | TeleportPad (blue) | (-30, 0, 0) | Server sets your CFrame to (0, 30, 60): how a server teleport is sent. |
| physics | Mover (magenta cube) | circles (0, 20, -40), r 10 | Server-owned part moved every frame: server physics (A1) with exact position, yaw and velocity printed each second. |
| 2.1 | TestTool | StarterPack (hotbar 1) | Tool with a server Script and a LocalScript: how equip, activate and unequip travel, and the server reacting (Handle colour). |
| 2.4 | DataModelTest | ServerScriptService | Every 20 s: create a part, change Transparency/Size/Material, set attributes and a CollectionService tag, reparent it, then **Destroy** it. The client logs each change. Shows the real delete message. |
| 2.6 | ApiTest | ServerScriptService | Math, Vector3/CFrame/Color3/UDim2, Clone, FindFirstChild, attributes, tags, BindableEvent/Function, Raycast, GetPartsInPart, JSON, task.delay, Heartbeat rate, a 2 s TweenService tween of the yellow cube, Debris, Humanoid:TakeDamage(10), DataStore. Exact results printed. |
| 2.7 | RemoteTest + ClientTest | ServerScriptService, StarterPlayerScripts | RemoteEvent both ways with numbers, strings, Vector3, arrays, nested tables and an Instance; FireAllClients; UnreliableRemoteEvent; RemoteFunction InvokeServer and InvokeClient. |
| 2.8 | KillPad (red) | (0, 0, 30) | Humanoid.Health = 0: death and respawn after RespawnTime (set to 3). |
| 2.8 | ReloadPad (green) | (0, 0, -30) | Player:LoadCharacter(): immediate respawn. Server and client log CharacterAdded, Died, CharacterRemoving. |
| 3.3 | ClientTest | every second | Your position and velocity, and other players' positions, for multiplayer captures. |

## Capturing (automatic, about 2 minutes)

1. Open `PrivateServerTest.rbxlx` in Roblox Studio and publish it (File > Publish to Roblox, a new private experience is fine), or run `node tools/capture/test-place/publish.mjs` with an Open Cloud key.
2. In Chrome or Edge with `tools/capture/roblox-capture.user.js` (v1.1 or newer) enabled, open the experience on roblox.com and press Play (it must start in the web client on play.roblox.com).
3. Don't touch anything. The `AutoRun` LocalScript plays the test by itself, printing `[test] autorun <step>` lines:
   - waits 25 s (remotes, API test, and one DataModel round including the Destroy);
   - equips TestTool, activates it 3 times, unequips;
   - walks onto the orange pad, then the blue pad;
   - walks onto the red pad and waits for the respawn;
   - walks onto the green pad;
   - watches the magenta cube for 10 s, then prints `[test] autorun done`.
4. The userscript (v1.2 or newer) saves `rbx-capture-<time>.bin` by itself when the run finishes, or 180 s after the game connects. The web client doesn't print game output to the browser console, so the place's `LogRelay` sends every `[test]` line (client and server) through the `TestLogRelay` RemoteEvent, where it appears as plain text in the capture; the userscript watches for `[test] autorun done` there. The "Save capture" button still works at any time.
5. Upload the `.bin`. `node tools/capture/capture-http.mjs <file> out.json` lists the `[test]` lines it holds.
6. For multiplayer (3.3), have a second player join the same server and walk around during the run.

`capture-http.mjs` prints the relayed lines with their time: `C` for the client's, `S` for the server's.

## Reference output

`expected/stock-v6.txt` is every relayed `[test]` line from an automatic run
on real Roblox servers (place version 6; username and user id replaced with
`Player1` / `1`). Times are seconds since the capture started; `C` lines
are the client's, `S` lines the server's. Compare a private-server run of
this place against it.
