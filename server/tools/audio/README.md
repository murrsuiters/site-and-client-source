# Moan sound packs (GOATED(ECH))

`puppy-clips/puppy_01.ogg` ... `puppy_48.ogg`: single whimpers and moans cut from one longer recording (split at the pauses, hum
filtered out, each clip faded and levelled). On the site they are audio assets 8100000000000001 ... 8100000000000048 (the numbers of the kept clips)
(an id outside the real Roblox range; the site serves them like any asset: POST /__host/assets with `assetTypeId: 3`, then
PUT /__host/blob/<md5>).

The Cat pack is four Roblox library sounds (125297439893447, 109111265472474, 83463416198306, 126490792075332).

A player picks the pack in Settings ("Moan sounds", tools/client-scripts/menu-extras); the server fills that character's
`HumanoidRootPart.Moan` / `LocalMoans` folders with the pack (tools/server-scripts/rooms, "Moan sounds").
"None" leaves both folders empty, so nobody hears that character moan. "Mute sex sounds" (same Settings list) is for the
listener: on their screen only, every moan, plap and wet sound from anyone plays at volume 0.
