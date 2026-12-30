# Default PlayerScripts

`0.748.0.7481526/` is the stock PlayerScripts content for client 0.748.0.7481526,
the build behind web client `version-1ef59424f70d4932`. It was copied from
MaximumADHD/Roblox-Client-Tracker (branch `roblox`, commit `5add908e`,
`scripts/PlayerScripts/StarterPlayerScripts` and
`StarterPlayerScriptsCommon/RbxCharacterSounds` with its `AtomicBinding` child).

Layout (read by `gameserver/default-scripts.mjs`): `Name.lua` is a ModuleScript;
a sibling directory `Name/` or `Name.module/` holds its children, and a directory with no matching script is a Folder;
`Name.module.lua` is a ModuleScript called `Name`. `PlayerScriptsLoader` and
`RbxCharacterSounds` are LocalScripts.
