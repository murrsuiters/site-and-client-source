# Capture test place

A small place that makes a real Roblox server send one example of every kind
of replication our private server still has to reproduce. Play it once on
play.roblox.com with the capture collector running, upload the capture, and
`tools/capture/decode-capture.mjs` turns it into byte formats.

## Quick version: only the 280-byte script question

If you only have time for one thing, this answers the main blocker: how a
real server sends scripts that compile to 280 bytes or more.

1. New Baseplate place.
2. Add two LocalScripts to **ReplicatedFirst**: `SizeTestSmall` with the
   contents of `SizeTestSmall.client.luau` (about 95 bytes of bytecode) and
   `SizeTestLarge` with `SizeTestLarge.client.luau` (about 880 bytes).
3. Publish, join on play.roblox.com with the capture running, wait about
   10 seconds, leave, and upload the capture.

Comparing how the two scripts arrive shows what changes above the limit.

## What it exercises

| Area | Steps |
| --- | --- |
| Large script delivery (>280 bytes of bytecode) | CaptureClient (ReplicatedFirst), CaptureModule (ModuleScript), the stock PlayerModule, step 28 (LocalScript delivered after join) |
| Property updates, one per value type | 01–10, 12 (float, bool, string, Vector3, CFrame, Color3, BrickColor, Enum, int) |
| New instances, single and batched | 11, 13, 14, 26, 27, 29 |
| Reparent and destroy | 15, 16, 33 (respawn) |
| Attributes and CollectionService tags | 17, 18 |
| Remote events and functions, both directions | 19–22, plus the client's FireServer/InvokeServer |
| Network ownership changes and client physics | 23–25 |
| Content, UDim2 and GUI, tools, Humanoid, Workspace | 26, 27, 29, 30, 31, 32 |

Before each step the server writes a marker such as `STEP_07_CFRAME` into
`ReplicatedStorage.CaptureTest.Step`, so `decode-capture.mjs --timeline` labels
every packet with the step it belongs to.

## Set up the place (Roblox Studio, about 5 minutes)

1. Create a new **Baseplate** place.
2. **Game Settings → Avatar:** set the avatar type to **R6**.
3. Add the scripts (copy each file's full contents):

   | File | Create this | Put it in |
   | --- | --- | --- |
   | `CaptureServer.server.luau` | Script named `CaptureServer` | ServerScriptService |
   | `CaptureClient.client.luau` | LocalScript named `CaptureClient` | ReplicatedFirst |
   | `CaptureModule.module.luau` | ModuleScript named `CaptureModule` | ReplicatedStorage |
   | `LateLocalScript.client.luau` | LocalScript named `LateLocalScript` | ServerStorage |

4. Optional check: press Play in Studio. The Output window should show
   `[CaptureServer] STEP_01_...` through `STEP_99_DONE` over about a minute,
   and `[CaptureClient ...]` lines.
5. **Publish** the place to your alt's account. Private is fine as long as the
   alt can join it.

## Capture it

Follow the steps at the top of `tools/capture/capture.mjs` (Chrome with a debug
port and a separate profile, sign into the alt, run the collector). Then:

1. Join the place on play.roblox.com.
2. Stay until the console shows `STEP_99_DONE` (about 70 seconds). Don't move
   during the first few steps if you can avoid it, to keep the capture tidy.
3. Leave the game, stop the collector with Ctrl-C, and upload
   `logs/captures/*.bin`.

If you can, also copy the browser console output (F12 → Console → right-click
→ Save as…). The `[CaptureClient …]` lines give timestamps that help line up
the capture.
