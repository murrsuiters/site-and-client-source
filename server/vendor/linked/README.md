# LinkedSource scripts

Old places point some scripts at an asset instead of storing their code:
the script's `Source` is empty and `LinkedSource` is
`http://www.roblox.com/asset/?id=<id>`. The host fills `Source` from
`vendor/linked/<id>.lua` when it loads the place
(`gameserver/place-source.mjs`), so the server runtime and the client both
see an ordinary script. `LinkedSource` itself is never sent.

Roblox's asset server needs a login to download these today, so the files
here are **original implementations** written for this project, not the
classic code. They cover Crossroads' gear (sword, slingshot, rocket
launcher, trowel, timebomb, superball client half) and follow the classic
contract: the client half ("Local Gui") reports the mouse as
`Humanoid.TargetPoint`, and the server half reads it when the tool is
activated.

Today's client doesn't replicate `Humanoid.TargetPoint`, so the host adds a
`TargetPointRelay` RemoteEvent to every tool whose client half is a linked
script. The client half fires it, and the host sets `TargetPoint` on that
player's Humanoid (`gameserver/remotes.mjs`). Classic server code, such as
the Superball's original `CannonScript`, then works unchanged.

To use an original instead: while logged in to Roblox, save
`https://assetdelivery.roblox.com/v1/asset/?id=<id>` as `<id>.lua` here.
It replaces the implementation of the same id.

Check: `npm run test:gear` equips and fires every Crossroads tool.

| id | Script |
| --- | --- |
| 1014475 | LinkedSword.SwordScript |
| 1014476 | LinkedSword.Local Gui |
| 1014650 | LinkedSlingshot.Local Gui |
| 1014651 | LinkedSlingshot.Slingshot |
| 1014652 | LinkedSlingshot.PelletScript (template) |
| 1014653 | LinkedRocketLauncher.Local Gui |
| 1014654 | LinkedRocketLauncher.Server Launcher |
| 1014655 | LinkedRocketLauncher.RocketScript (template) |
| 1014609 | LinkedTrowel.BrickCleanup (template) |
| 1014610 | LinkedTrowel.Local Gui |
| 1014611 | LinkedTrowel.WallMaker |
| 1014616 | LinkedTimebomb.Bomb (template) |
| 1014617 | LinkedTimebomb.Local Gui |
| 1014618 | LinkedTimebomb.PlantBomb |
| 1014631 | LinkedSuperball.Local Gui |
