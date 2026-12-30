# GOATED(ECH): map templates to ServerStorage (made 2026-12-08, NOT applied to the live place)

`ReplicatedStorage.Maps` holds 46,369 instances (every map as a template). Only the server reads it (`ServerScriptService.MapManager`
and `tools/server-scripts/rooms/Rooms.server.luau`), yet every player's browser receives and keeps it. Moving it to ServerStorage:

    node tools/places/add-instances.mjs <place.rbxl> <place.rbxl> step1.rbxl tools/places/goatedech-maps-to-serverstorage-add.json
    node tools/places/strip-instances.mjs step1.rbxl step2.rbxl tools/places/goatedech-maps-to-serverstorage-strip.json
    node tools/places/patch-sources.mjs step2.rbxl out.rbxl tools/places/goatedech-maps-to-serverstorage-patch.json

Measured in the phone emulation (GOATED, WebGL): ReplicatedStorage 92,824 -> 46,455 instances, the engine's own total 839 -> 755 MB
(Workspace.ServerMaps.Beach still loads, so MapManager works). The WASM heap high-water (about 810 MB) and the browser tab's memory
(about 1.6 GB) did NOT change, so by itself this does not fix the iPhone crash. Upload (admin panel or `/__host/place/<id>`) only when
wanted; `Rooms.server.luau` finds the templates in either place.
