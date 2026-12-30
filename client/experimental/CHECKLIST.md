# The experimental client: until it replaces the full one

This client takes the place of Roblox's own (the full client) for every game, on phones, computers and in the Windows app. The full client is
then removed, so nothing may depend on falling back to it. Until then it is what we compare with.

In the order it has to be built. A stage is finished when its "Done when" is true. GOATED comes first because it uses the most; whatever is
built for it is built the way Roblox works, not for GOATED alone, so that the other games run on it too.

What GOATED gives a player's client (counted in a recorded join; the place has grown since, by the Uno tables for one):

- Menus: 21 of them in PlayerGui. The big one (Menu: animations, morphs, bots) has 9,200 objects; Settings has 515.
- Scripts: about 190 copies of LocalScripts in those menus, 13 player scripts, 133 modules, and about 25 of our own.
- 106 RemoteEvents and 5 RemoteFunctions; the scripts send in about 600 places.
- World: 40,000 parts, meshes and unions (stored maps and morphs included), 2,740 bones, 880 click detectors, 599 seats, 635 sounds,
  778 particle emitters, 265 floating labels, 119 screens on parts, 93 beams.

## 1. Play on the real server

Checked with GOATED on a local game server, two players at most, a few minutes at a time (December 2026). "In part" says what is still open.

- [x] Join, objects, terrain and movement read from a recorded join of GOATED.
- [ ] Join live from the site (GOATED on the Rust server, Crossroads and Crim on the Node.js one), with the same sign-in, age check (18+) and game ticket as the full client.
      (in part: GOATED from a local server; not yet from the site, with sign-in and age check, nor the other games)
- [ ] Objects added, changed, moved and removed while playing, for an hour, without falling behind.
- [ ] Our own movement reaches the others; theirs is smooth here (bundled movement included).
      (in part: walking and teleports, two new clients; not next to a full client)
- [ ] Reset, death, respawn, falling off the map, being teleported or moved by the server.
      (in part: all but falling off the map)
- [ ] Kick messages, server restart, lost connection, phone back from the background.
      (in part: lost connection, and playing on in a background tab; not kicks, nor a real phone)

Done when: a lite player and a full player walk around together for 30 minutes and see each other in the same places.

## 2. Character, camera, controls

- [x] Body size and height above the ground as in the photos. Walking, jumping, stairs.
- [x] View angle and starting distance as Roblox's.
- [ ] Camera: follows while walking, zoom steps, first person, shift lock, walls between camera and character.
      (in part: following, zoom, first person, shift lock; walls not checked)
- [x] Climbing: trusses, and rungs up to 2.45 studs apart (`Walker.climb`), with the `Climbing` event and state, `SetStateEnabled`, its sound
      and animation. How far it reaches and how it jumps off are from memory, not measured. Real place: the club's truss, not tried yet with a server.
- [x] Full speed and a stop take 1/30 s, a jump 0.5 s, as in a recording of the full client. Not measured: turning, moving in the air.
- [x] Swimming in terrain water (`Walker.swim`): any way the camera looks, up with jump, floats up when left alone, leaps out at the surface,
      wades out at the shore; the `Swimming` event and state, `SetStateEnabled`, splash and swimming sounds; others are sent the body lying
      forward. Speeds, floating height and lean are from memory, not measured; not tried yet with a server. Under water looks as above it.
- [ ] Idle, jump, fall, sit, and emotes.
      (in part: idle, walk, jump, sit; the rest not compared)
- [ ] Hair and accessories compared from four sides; layered clothing; faces and dynamic heads.
- [ ] Phones: joystick and jump button where Roblox has them. Gamepads.
      (in part: joystick, jump and looking on an emulated phone; no gamepads yet)

Done when: the same walk in both clients looks the same on video.

## 3. Scripts

The biggest stage: menus, animations, morphs, tags and rooms are all scripts.

- [x] Our own Luau runs in the page (a check only).
- [x] Runs the scripts the server sends, in Roblox's order (ReplicatedFirst, player scripts, character scripts, menus).
- [ ] Objects: game, workspace, Instance.new, Clone, Destroy, properties, children, FindFirstChild, WaitForChild, attributes, tags.
      (in part: GOATED's scripts run on it; not checked one by one)
- [ ] Events: Changed, ChildAdded, GetPropertyChangedSignal (500 uses), connect, wait, disconnect.
      (in part: GOATED's scripts run on it; not checked one by one)
- [ ] Types: Vector3, CFrame, Color3, UDim2, Enum, TweenInfo, Ray, NumberSequence and the rest.
      (in part: GOATED's scripts run on it; not checked one by one)
- [ ] task, delays, RenderStepped, Heartbeat; a time limit so a heavy script can't freeze the page.
      (in part: GOATED's scripts run on it; not checked one by one)
- [ ] RemoteEvents and RemoteFunctions both ways, unreliable ones included.
      (in part: what the menus and chat use; unreliable ones not checked)
- [ ] require (133 modules).
      (in part: GOATED's scripts run on it; not checked one by one)
- [ ] TweenService (214 uses), UserInputService (134), Players, RunService, Debris, HttpService's JSON, GuiService, TextService, MarketplaceService.
      (in part: GOATED's scripts run on it; not checked one by one)
- [ ] GetMouse, raycasts, parts in a box, screen to world and back.
- [x] A list of everything a script asked for that isn't there, so nothing fails silently.

Done when: every client script of GOATED starts, and that list is empty after opening every menu.

## 4. Menus

- [x] Layout: UDim2, anchor points, lists, grids, scrolling, aspect ratios, size limits, UIScale.
      (client/experimental/tests/menus.mjs checks the rules on a page without a game: flex, canvases that count from the parent, the bar's own room, notches)
- [x] Looks: rounded corners, strokes, gradients, transparency groups, nine-slice, order of layers.
      (same test, by colour. Left out: gradients on nine-slice pictures, a group's colour, UITableLayout's columns)
- [ ] Text: Roblox's fonts, scaled and rich text; text boxes with the phone's keyboard.
- [ ] Buttons: hover, press, drag, touch (scrolling with a push and a spring, dragging the bar: done); clicks reach the server as they do now (gui-click-relay).
- [ ] Small 3D views (morph previews) and video frames.
      (in part: 3D views work; GOATED's morph previews can't yet, the data this client joins with leaves the stored morphs out. No video frames)
- [x] Closed menus cost nothing: Menu alone has 9,200 objects.
      (closed ones aren't drawn; in an open one, a changed text or a moved panel is drawn alone: 0.05 ms instead of 3 with every panel of Menu open)
- [ ] Intro and loading screen, clock, FPS, vignette and fades.
- [ ] Every menu opened and compared: Menu, Settings, Themes, Teleports, Rooms, Tags, Collide, Cam, Player, collar, sync, arousal meter,
      AI bot settings, bot role.
      (in part: 147 button presses without a new script error; not compared with the full client)

Done when: each menu's screenshot matches the full client's, on a computer and on a phone.

## 5. Chat, players, labels

- [x] Top bar, Roblox menu (settings, reset, leave), player list with Minutes.
      (2026-12-24: top bar and player list have the full client's sizes, colours, order and numbers, compared with a picture of it: same pixels;
      teams, up to four numbers, a menu beside a player. It starts open except on a phone held upright, and keeps being open or closed.
      The Roblox menu too: People, Settings, Help, and Leave and Respawn that ask first; within 2 pixels of the full client's picture)
- [x] Friends: who is one (list and menu), adding, taking back, accepting, declining and ending it, beside a player in the list and on the People page;
      Roblox's notices for requests and new friends. No Report page: it never sent anything, in the full client neither.
- [x] The menu, its pages, the player list, what slides out beside a player and the notices move as Roblox's do (springs and times read from its scripts).
- [x] Thumbstick and jump button: Roblox's look and numbers (full speed after 20 pixels, the bottom 40% of an upright screen walks).
- [ ] Chat window, tabs, colours, typing dots, bubbles; muting, blocking; the server's chat rules.
      (in part: chatting, whisper tab, muting; not blocking)
- [ ] Name tags: name, age, gender, admin and tester marks, and the switch that hides them.
      (in part: names; age, gender and marks need the site's accounts)
- [ ] Labels in the world ("Sit and Click to Start", signs, minutes board) and screens on parts, with clicks.
      (in part: Uno labels, chess signs and the minutes board show; clicks on screens not checked)

Done when: a lite and a full player can hold a conversation and see the same tags.

## 6. What GOATED is played for

- [x] Animations started from the menu (LocalAnimPlayerV2, the live place's version and the older one), switched and stopped; by touch too.
- [ ] Their speed and pause buttons.
- [ ] Animations with "Constant" keyframes: the game's EasingStyles returns nothing for them, so your own character's pose stops with an
      error for those moments (first emote in the list, for one). The same on Roblox; needs a change to the place.
- [ ] Animations for two and three players: requests, sync, swap, auto-seat, Anchor, the free use setting.
      (in part: request, accept, sync and auto-seat with two players, right on both screens; not three, swap, Anchor, free use)
- [ ] Seats and welds, moving ones included: 599 seats.
- [ ] Morphs: list, search, favourites, presets, colours, editing; custom bodies with bones (skinned meshes); your own avatar back again.
      (in part: list, search, stars, putting on; meshes with bones bend; UV morphs with the clothes' picture. Not checked: presets, colours, editing)
- [ ] Jiggle physics, sizes, and the body cropping with its switches.
      (in part: the jiggle works. Not checked: sizes, cropping)
- [ ] Bots: bring, claim, role, sync, chat.
      (in part: bring, bot sync with auto-seat, the bot's own animation list, seen by both players, in time with its partner; it stands on the
      ground afterwards. Not claim, role, chat)
- [ ] Click detectors (880), tools, ropes and collar, skin effects (oil, sweat), particle effects of the animations.
- [ ] Chess and Uno.
- [ ] Rooms: create, invite, lock, kick, change map. Teleports. The stored maps load and unload without running out of memory.
- [x] Freecam on a computer (P) and on phones: turns only with the mouse, starts from the view you had, comes back to it; zooms (Z and X, `Camera.FieldOfView`), and takes the mouse back when the browser let go of it.
- [ ] Move seats: the arrows and the ring (`Handles`, `ArcHandles`) drag by mouse and finger; not tried yet on a real seat with a server.
- [x] Meshes, pictures and clothes that did not come (broken download, or not on the site yet while someone joins) are asked for again for about three minutes and drawn when they arrive; a mesh decoder that fails to load no longer holds up every other download.
- [ ] Meshes: About 115 of the place's meshes are not on the site; 104 of them are blocked by Roblox and need replacing in the place.
- [ ] Depth of field (the freecam's C and V keys), front camera, cutscene.
- [ ] What the site saves (settings, favourites, minutes) is the same in both clients.

Done when: every button in the menus does the same in both clients, seen from the player's own screen and from someone else's.

## 7. Sound

- [x] Sounds in the world with distance, sounds of menus, footsteps and jumping. (Older iPhones decode Ogg with client/web/lite/vorbis.js)
- [ ] Music, volume settings, equalizers, the sounds that follow animations.
      (in part: music, volume setting, sound groups. No equalizers, reverb or other sound effects; not checked: the sounds that follow animations)
- [ ] Sounds a server script starts (Sound:Play() on the server does nothing in either game server, so no client hears them).
- [x] Phones: sound starts after the first tap, as browsers demand. (Not yet heard on a real iPhone)

Done when: a walk across the map sounds the same.

## 8. Picture

Quality at a glance, against the full client. "Yes" was compared with a picture of it or uses its own formulas.

| What | Computer | Phone | Still off |
| --- | --- | --- | --- |
| Sun, moon and sky light | yes | yes | |
| Lamps | nearest 160 | nearest 64 | over one square of ground (16 studs) the 64 strongest, on phones 24 |
| Sun and moon shadows | to 900 studs | to 480 studs | |
| Lamp shadows | nearest 12 in view, as the engine | nearest 6, to 120 studs, smaller | characters cast them too |
| Outlines (Highlight) | nearest 31, up to 600 pieces | the same, up to 150 pieces | |
| Glass, Reflectance, ForceField | yes | yes | glass doesn't bend what is behind it; a ForceField doesn't light up where it touches things |
| Dark corners | yes, as the engine | yes, fewer steps | first to go on a slow phone, after lamp shadows |
| Neon and glow (bloom) | yes, the place's own | Roblox's default | the place's own can be turned off in Settings |
| Wood, brick, metal, fabric | yes, 512 pixels, every part from another spot | yes, 256 pixels | |
| Detailed surfaces (SurfaceAppearance) | yes, 512 pixels | yes, 256 pixels | not compared |
| Terrain | yes | yes, fewer triangles from 150 studs | |
| Water | moves, the engine's 25 pictures | the same, smaller | wave speed by eye; doesn't bend what is under it |
| Haze, fog, colours | yes | yes | Themes not compared |
| Sun rays | yes | yes | |
| Depth of field, blur | yes | yes | |
| Particles, beams, trails | yes, nearest 56 | yes, nearest 20 | not compared; smoke, fire and sparkles by eye |
| Characters' skin and hair | up to 16 too light in shade | the same | |
| Edges and sharpness | smoothed, full size | smoothed, up to twice the page's size | goes softer when slow |

- [x] Light with Roblox's own formulas and the engine's numbers, at every hour (README, "Light": what is exact and what is close).
- [x] Shadows from the sun and the moon; the nearest 160 lamps (64 on phones); dark corners; bloom; colours; atmosphere; sky and stars.
- [x] Terrain, wood, metal, fabric and the others with Roblox's 2022 textures (`client/tools/lite-materials.py`), and the place's own.
- [x] Shadows from lamps (35 of GOATED's 85 lamps cast them).
- [x] GOATED's Day theme at noon and its night, next to pictures of the full client at its highest quality: the beach, the chess tables and the showers match.
- [x] Shadows in a real game (2026-12-24): the server's `?lite=1` answer says a place has none, so until then nobody playing saw any, though the recordings did.
- [ ] The deck in the shade (10 to 17 too light) and hair (up to 16 too light).
- [x] Particles, beams, trails, smoke, fire, sparkles (`src/effects.js`). The beach's water, moving (`src/water.js`).
- [x] Highlights (`src/outline.js`).
- [x] Detailed surfaces (SurfaceAppearance: 652, about 50 on the map).
- [x] Diamond plate and foil, with Roblox's textures.
- [x] Neon glow, trusses and brick size checked against the full client (Red's Love Club).
- [x] Sun rays, blur and a place's own bloom checked against the full client.
- [x] The beach, the bar, Apartment #2 and Room next to the full client at its highest quality (2026-12-24): 2 to 4 of 255 off where it has all textures. Decals on tops and bottoms, lamps in crowded rooms, dark corners, sofa covers and part pictures put right by it.
- [x] Textures on meshes, unions and wedges (blankets, pillows, ropes, 2,600 in GOATED's maps), and the shadows of surface lights, checked in Apartment #2 (2026-12-24).
- [x] A place's own materials with their roughness and metal pictures (the club's bar top is metal).
- [x] Lamp shadows in the bar checked against the full client (2026-12-24), and all its lamps: up to 21 reach one spot there, and only the nearest 8 were drawn.
- [x] Characters' shadows from lamps, and all shadows and dark corners in the same frame as what casts them (2026-12-24).
- [x] Many bent meshes at once (bones moved by a local script), WeldConstraints from the server and from local scripts (2026-12-24, `client/experimental/tests/bones.mjs`; not looked at in a live game yet).
- [ ] Themes: each one compared.
- [ ] The place's own materials as the live server sends them (the recording is older, so the test adds them itself).
- [ ] The full client lacks 24 texture packs for wood, marble, fabric and metal parts, so its wood looks plain. Store and upload them.

Done when: ten spots on the map, at night and by day, match side by side.

## 9. Speed and memory

- [ ] Real numbers from phones and weak PCs (none yet): FPS, memory, heat.
- [ ] With scripts, menus and 20 players: phones never under 30 FPS and under 500 MB in all; computers 60.
- [x] Terrain: drawn after what hides it, nearest first, in three levels of detail (open beach: 176,000 triangles to 82,000, the picture the same).
- [ ] The rest of the picture, which takes 70 to 90% of the beach's drawing time and all of the club's (it has no terrain).
- [ ] Quality levels picked by the device; full resolution where it holds.
- [ ] Loading under 15 seconds on a phone.
- [ ] Two hours without memory growing.

## 10. The other games

- [ ] Crossroads: tools, the older textures (places that don't use the 2022 ones), complete.
- [ ] Crim: its scripts and menus, weapons, ragdolls, vehicles, saving, its map in pieces (streaming).
- [ ] Physics on the player's side: loose parts, ropes, hinges, vehicles (the server hands parts to players to move).
      (in part, 2026-12-24: loose parts, all constraints and body movers, pushing, riding, sending to the server; checked offline
      (`client/experimental/tests`), not in a game yet. Not vehicles, collision groups, buoyancy)
- [ ] A place nobody prepared: uploaded in the admin panel, it runs, and what is missing shows up in the reports.

Done when: every game on the site passes the same check as GOATED.

## 11. Replacing the full client

- [ ] Our own scripts for the full client (top bar, chat bar, bubbles, tags, phone changes, adaptive quality...) built in or dropped, one by one.
- [ ] Admin commands, moderation, reports, FPS and error reports work the same.
- [ ] The server checks what this client sends (movement, remotes) at least as strictly as now.
- [ ] Browsers: Chrome, Edge, Firefox, Safari on computers and phones.
- [ ] The Windows app runs this client.
- [ ] Testers play only on this client for a week; every report fixed.
- [ ] Play opens this client for everyone, first game by game. The full client stays on the server, unlinked, for two weeks to go back to.
- [ ] The full client's files, patches, scripts and storage removed, and the engine update to 0.751 dropped as no longer needed.

Done when: the full client is gone from the site and nobody misses it.
