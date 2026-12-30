# The experimental client

(Called the light or Lite client before; its folder, addresses and stored settings still say `lite`.)

Meant to replace Roblox's own client on this site, for every game and device (`CHECKLIST.md`).

`/lite/<place id>` joins a game on the same servers as Roblox's own client (`/play/<id>`) and draws it with much less memory, so
that it also runs on phones and weak PCs. It is written from scratch, except that the lighting follows Roblox's own
shader maths (see "Light").

- `src/wire.js`, `net.js`: the servers' network protocol (join, objects, movement).
- `src/world.js`: the objects the client keeps. `scene.js`, `terrain.js`, `assets.js`: drawing (three.js, WebGL 2).
  three.js is bundled from its source by `three.mjs`, without the parts that are never used here and with a few quicker ones; after an update of three.js the build says what no longer fits.
- `src/light.js`, `look.js`, `room.js`: light, shadows, sky, materials, the finished picture.
- `src/collide.js`, `character.js`, `controls.js`: walking, the walk animation, keyboard, mouse and touch.
- `src/physics.js`, `bonds.js`, `loose.js`, `ropes.js`, `stuff.js`: loose parts (see "Loose parts").
- `luau/`: our own build of Luau (open source, MIT) for WebAssembly; `luau/build.sh` makes `client/web/lite/luau.wasm`, which is committed so
  the site build needs no C++ compiler.
- `node client/experimental/build.mjs` bundles `src` into `client/web/lite/app.js` (not committed; the site build runs it).

First test version: the map, terrain, your avatar, other players, walking and jumping, FPS and memory in the corner. Luau loads and runs a
check, nothing more.

Not there yet: the games' own scripts, menus, chat, sounds, animations other than walking, seats, particles.
`CHECKLIST.md` has every step from here to the look and feel of the full client.

## Light

The formulas are those of Roblox's shaders, and the numbers they are given (sun direction and strength, ambient, sky tint, fog, exposure,
colour correction) were read off the full client while it drew GOATED at several hours of the day.

- As the engine: where the sun and moon are, how bright they are through the day, the light from the sky and indoors, materials, lamps, fog,
  exposure, contrast and colours, neon.
- Bloom is the place's own BloomEffects together, or Roblox's default one when it has none. Phones always get the default one; computers can turn the place's own off in Settings ("The game's own glow effects").
- Every spot looks only at the lamps that reach its square of ground (`light.js`, L), so 160 can be lit at once (phones: 64); a square of 16 studs holds the 64 strongest (phones: 24). A room full of neon tubes has over 24.
- Shadows from the 12 nearest lamps in view that cast them (`light.js`, LampShadows; phones: 6; Settings can turn them off, and they are the first thing to go when the picture is slow). Twelve is what Roblox gives them to, read off the engine in a room with more: the others there shine through walls, and so they do here. Four more places are for lamps that may come into view next. Characters cast none from lamps.
  Their edges are as soft as the engine's: a bell curve 2.78 pixels wide on a side of 364 (`lampShadow`), 16 looks here, 4 on phones.
  A SurfaceLight's shadows spread from a point behind its face: half the face's longer side, over the tangent of half its angle (at most 1). What is nearer to that point than the face is casts none (`look.js`, behind).
- Pictures on meshes, unions and wedges (`scene.js`, sided): a Texture is on the triangles that face its Face, laid flat over them along the part's own axes from its middle, one tile per StudsPerTile.
  A Decal on a mesh goes by the mesh's own places instead. A union whose shape can't be had is not drawn at all, as in Roblox.
- Dark corners are part of the materials, not of the finished picture: the shade of the same frame, squared, takes from the light of the sky and the ambient light only, never from the sun, lamps or glints, and see-through things have none.
  Always 21 pixels wide at half size, 4 directions of 8 steps (`light.js`: corner, smooth, cornerAt). The light on a side that faces away from the sun is there only where shadows are off.
- A place's own materials with all their pictures: colour, normal, roughness, metal (`look.js`, putBumps). One without a colour picture shows the part's own colour.
- How much sky a place sees (`room.js`), measured from the engine's own grid with some 140 test shapes in the sky (2026-12-24). Cells of 4 studs, 256 x 64 x 256 around the camera (phones: 128 x 40 x 128),
  light in whole numbers from 0 to 255, from the top layer down: a cell gets the mean of its eight neighbours' light in the layer above (not of the cell right above it), each less what its cell stops:
  `(sum of max(0, light - stops) + 7) >> 3`. What is kept is `1 - (1 - light)^4`. What a cell's parts stop adds up:
  - a block: how far it reaches into the cell along each of its own axes, multiplied, over 16 and over its thinnest side (at most 4). So a sheet of paper stops as much as a wall.
    A thin board at a slant reaches as far as the cell's corners do. A ball or cylinder: half its depth there in studs. A wedge: its share of the cell.
  - a mesh or union: its box is cut into 8 x 8 x 8 grains, and each grain its skin runs through stops half of what a solid one would. So a small mesh stops next to nothing.
  - Transparency counts as it is (0.4 stops 0.6 of the light); a part without CastShadow stops nothing; neon, glass and force fields count like any other; trusses don't count. A mesh over 200 studs wide stops nothing (244 and up don't in the engine, 160 still does).
  Blocks, balls, cylinders and wedges come out within 1 to 3 of 255 on average, meshes within 1 to 12. The engine fills its grid in blocks of 32 cells over many seconds, with bright seams between them until it is done; this one is done within a second and has none.
  Only the sky's light goes by it. Pictures of the full client count only once its grid is there: until then it lights everything as if under the open sky.
- Terrain (`terrain.js`): cells of 4 studs, blocks of 256; 1,901 of 1,934 of its corners are where the engine's are. Water lies 2 studs lower than the ground's rule would put it. Which of 18 ways a cell's picture is turned is not the engine's choice.
- Water (`water.js`): bumps from the engine's 25 pictures with the smaller sizes they come with (`client/tools/lite-effects.py`): the red of a size is how rough it is, alpha times red and green lean it. Bumps grow with WaterWaveSize as its square root.
- Stars (`look.js`, Stars): StarCount 3000 is 2,400 that stay and 600 that twinkle in the upper half, two pixels wide, in four colours, down to the horizon.
- Depth of field and blur (`light.js`, Finish): sharp between FocusDistance - InFocusRadius and + InFocusRadius; a disc as wide as 1.4% of the picture's height at Intensity 1; BlurEffect by its Size in 8,462nds of the height. Sun rays: 6 steps.
- Sun rays: times 0.5939, and times the sun's light at that hour over noon's (a fifth at sunset), and several SunRaysEffects add up to 1 at most. The sky box's top picture is turned a quarter to the left and its bottom one to the right.
- Depth first (`light.js`, depthFirst; not on phones or with Low Graphics): what is solid and plain (no picture with holes, cut or bent) goes into the depth alone, a little further off, before the picture, so the lamps, their shadows and the sun are worked out once a pixel, for what is seen there. The sky and the stars are then only drawn where nothing of that covers them. When it costs the page more than 3 ms a frame it is turned off.
- Sharpness (`quality.js`, Pace): less as soon as frames come late, down to 0.6 of the pixels (Low Graphics: half), back when there is time; a big or dense screen starts at no more than about 2560 x 1440 (Low Graphics: 1366 x 768).
- Where a part's material picture starts (`look.js`, moveOf): by one of 64 numbers each way, less 0.5, times its three sizes together, in tiles; plastic, planks, bricks and Cardboard to Rubber by whole tiles; a place's own
  materials not at all. Roblox picks the numbers by where the part is in its memory, so no two sessions there look the same either. The table is in the engine (WebClient.wasm, function 81360 reads it).
- A Decal or Texture on a part's top or bottom has its upper edge at the part's back (top) or front (bottom).
- A SpecialMesh cylinder stays round like a part's: as thick as the smaller of its Y and Z.
- Meshes are always drawn whole. The engine goes over to a mesh's simpler versions far away, but still draws the whole one at 226 studs on its highest quality.
- Close, not exact: meshes in the sky's grid (two old meshes, a van and a sofa, stop nothing in the engine and do here), Haze between 2 and 5, coloured ColorShift, shadow blur for a ShadowSoftness other than 1, particles, beams and trails (`effects.js`).
- The recordings and pictures made before 2026-12-24 ran our `phone-graphics` script, which took every computer for a phone and turned off bloom, sun rays and lamp shadows. So did
  the full client's players. Anything concluded from them about those three doesn't count.
- The server tells every connection with `?lite=1` that the place has no shadows (`phone_lighting`, for phones that run Roblox's engine). `main.js`, lighting, knows that pair of
  values and draws them anyway. Checks with a recording of a whole connection don't show this: look at a real join.
- What casts a shadow: everything up to a Transparency of 0.7, whole, also neon, glass and force fields; from 0.8 nothing (a row of test parts in the full client).
- The full client on this machine lacks some textures (glass, sofas, wood), so its glass looks blacker and duller than Roblox's: there the shaders decide, not the picture.
- Highlights (`outline.js`): the outline is two pixels, hard, over the finished picture, in the plain colour, as in a picture of the full client.
- Reflectance, Glass and ForceField follow the shaders (`light.js`: gleam, glassOn; `look.js`: GLASSY, TINT, FORCE). Glass doesn't bend what is behind it.
- Shadows follow in the same frame. Of the sun's and the lamps' there is a kept picture of what stands still (drawn again only when something in it changes), and what moves is drawn over it every frame. Characters cast lamp shadows too.
- Meshes with bones (`skin.js`): `WorldCFrame` and `WorldPosition` of a Bone leave out its `Transform`, `TransformedWorldCFrame` has it, as in Roblox. All bent meshes of one shape are one draw; the bones of all of them are in one picture. A skin is worked out again only when a bone ends a frame somewhere else.
- A mesh file's own levels of detail are used for what moves (`scene.js`, levelOf): by how many pixels it covers, bent ones never past the second level (the coarser ones fall apart when stretched).
- WeldConstraints (`links.js`): the server calls their ends `Part0Internal` and `Part1Internal`. The offset is the server's `CFrame0`, or where the parts are when a local script's weld takes hold. An anchored part that a script moves takes along what hangs on it.
- Low Graphics (`quality.js`; the menu's Settings and the site's, kept on the device, off at first): for weak graphics chips, made for GOATED at 60 FPS on an Intel UHD 620. Read once at the start, so a change needs a new join. The shaders are made without
  shadow maps, shine, bumps, reflections, bloom, blur and shade in corners; 12 lamps a square; one sample a pixel with evened edges; 500 studs of view. The sun gets in only where the sky does. Characters beyond 45 studs move every second frame, beyond 120 every fourth.
  `Pace` makes the picture softer as soon as frames come late (down to half) and sharper again when there is room. It can't help when the page's own work is what is slow (Performance Stats: FPS low at any size).
- Phones: fewer lamps, lamp shadows and particles, smaller shadow maps, dark corners with fewer steps, no bloom from the place.

Performance Stats (the menu's Settings) says which of the two it is: how long the processor takes for a frame, step by step, and the graphics card
(where the browser tells). Name tags are drawn by the client itself (`src/tags.js`), not by the server's PlayerTags script, which took more time than
the rest of the page together; `luau/tags.luau` stands in for that script and has its button. A change to the server's script has to be made in these two as well.

## Loose parts

What isn't anchored falls, rolls and gets pushed. `loose.js` finds what is loose, keeps the map around it, moves the drawn parts and talks to
the server; `physics.js` works out collisions with [Rapier](https://rapier.rs) (`@dimforge/rapier3d`, Apache License 2.0, unchanged) and is
only fetched when there is something loose (`physics.js` and `physics.wasm`, about 0.6 MB); `bonds.js` is our own solver for Roblox's
constraints and body movers. What lies still is part of the map again and costs nothing.

- One player's client moves the loose parts and tells the server (as with the full client: NetworkOwnerV3 is 5 there); the others follow
  what it sends, and work out by themselves only what nobody says anything about.
- Characters push what they walk into, by weight; one can stand on loose parts and be carried, by conveyors too.
- Constraints: rope (with winch), rod, spring, torsion spring, ball socket, hinge, prismatic, cylindrical, universal, plane, no-collision,
  AlignPosition/Orientation, Linear/AngularVelocity, VectorForce, Torque, LineForce, and the old Body... movers; on your own character too.
  Visible ropes, rods and springs are drawn.
- Not done: vehicles' motors from VehicleSeat, collision groups, buoyancy, breaking joints, exact stacking and bouncing as Roblox's.
- Checks without a game: `node client/experimental/build.mjs && node client/experimental/tests/physics.mjs && node client/experimental/tests/loose.mjs`.
- Whether light and shadows keep up with what moves (a finished picture against one that had all the time it wants): `node client/experimental/tests/light.mjs`.
- Low Graphics' sharpness on made-up slow and fast machines: `node client/experimental/tests/pace.mjs`.
- Low Graphics switched on and off in the middle of a game (`main.js`, switchGraphics), against games that began that way: `node client/experimental/tests/switch.mjs`. What
  is made by `low` or `phone` (`quality.js`) and kept has a `fit` or `refit` that makes it anew. How near the server sends the map's small parts from (`net.js`) and
  how much sound is kept stay as they were until the next join.
- Meshes that scripts bend by their bones, many at once: `node client/experimental/tests/bones.mjs`.
- The menus without a game, on a page of their own (needs Playwright's Chromium): `node client/experimental/tests/menus.mjs [picture.png]`.
- What the Roblox menu, the menu beside a player and the thumbstick do, the same way: `node client/experimental/tests/esc.mjs`.
- Whether the built client comes from "Starting..." into a game (a small made-up one, no server): `node client/experimental/tests/boot.mjs [show]`. Run it before every deploy.

## Offline file (`offline/`)

`node client/experimental/offline/build.mjs` makes `website/dist/reggies-lite-offline.html`: this client, the Node game server and Roblox's built-in
content in one file. It opens an `.rbxl` / `.rbxlx` from the device and runs it there, without the site.

- `page.js`: the start screen, the packed files, and what answers the client's `fetch` and `WebSocket`.
- `server.js`: `server/gameserver/` in a web worker (one place, one player); `shims/` stands in for Node's modules.
- `child.js`, `compiler.js`, `luau/`: `server/tools/luau-host` and `server/tools/rbxcompile` as WebAssembly (`luau/build.sh`).
- Assets a place loads from Roblox by id aren't in the file; files named by their id can be opened along with the place.
- `relay.js`: a Cloudflare Worker of its own that fetches assets by id with the player's cookie (browsers don't let a page send
  it, and Roblox only answers pages of roblox.com). `RELAY=<its address>/<KEY> node client/experimental/offline/build.mjs` puts "Get assets from
  Roblox" on the start screen; `roblox.js` asks it, for the page and for the server.
