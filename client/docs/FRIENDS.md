# How friends were fixed in the client

## What was wrong

In a game, the player menu's **Friend request**, **Accept** and **Unfriend** buttons did nothing. The website's friends worked, but when a button was pressed in the full client, no request left the browser at all.

## Why

There were two problems, one behind the other.

**The engine blocked the calls.** It only lets Luau code, Roblox's own menus included, call web addresses on a built-in list of trusted ones.
Ours wasn't on it, so friend lists and statuses failed with `Trust check failed` before a request was sent.

**The engine's own friends list was empty.** The engine keeps a list of who is friends with whom, in `FriendService`. `Player:RequestFriendship` and
`Player:RevokeFriendship` look a pair of players up in that list first. If the pair isn't there, they stop without an error.

On Roblox, the game server fills that list. Ours never did, so every pair was missing, strangers included.

## The fix, in five parts

**1. Our address is trusted.** `WebClient.wasm` is patched as it is served: an entry nobody needs in the trusted list
(`robloxapp.vnggames.com`) becomes `localclient.test`, the name our server goes by inside the engine. The code is
`server/gameserver/engine-patch.mjs`, and the exact bytes are in [HOW-IT-WORKS.md](../../HOW-IT-WORKS.md), "Patch 1: trusted domain".

**2. Roblox's friends API.** `server/gameserver/friends.mjs` answers the calls the client makes: friend lists, counts, statuses, requests,
accept, decline, unfriend and presence. It knows who is asking from the site's sign-in cookie. The website used the same code
(`website/src/friends.js`), with the list in its database instead of `data/friends.json`.

**3. `FriendService` is sent to the client.** It wasn't among the services the server replicated, so the server had no object to send the
event on. It is now, in both game servers: `place-source.mjs` (Node.js) and `native/replication/src/prepare.rs` (Rust).

**4. The server fires the events Roblox's server does.** When a friendship changes, players in the game get:

| Event | On | What it does |
| --- | --- | --- |
| `RemoteFriendStatusSignal(userId, userId, status)` | `FriendService` | Fills the engine's list. **This is the one that made the buttons work** |
| `FriendStatusChanged(player, status)` | Their own `Player` | Updates the player list and menu |
| `RemoteFriendRequestSignal(fromUserId, event)` | Their own `Player` | Shows "friend request" and "accepted" notices |

The status is 1 not friends, 2 friends, 3 request sent, 4 request received. The code is `friendNotify` in `server-runtime.mjs` and
`friend_notify_opts` in `native/scripts/src/players.rs`.

**5. Everyone is told at join.** When a player joins, the server sends the status of every pair they are part of (`joinChanges` in
`friends.mjs`):

- Strangers are included, or "Friend request" would still do nothing for them.
- It is quiet: statuses only, no notices.
- It is sent twice, about 6 and 22 seconds after the join, because the new player's objects reach the others a little late.

## What happens on a press now

1. The engine finds the pair in its list and sends the web request.
2. `friends.mjs` saves the change.
3. The game server fires the three events to both players.
4. Both menus change, and the other player gets the notice.

## The Experimental client

It has no engine list, so it asks `/api/friends` itself (`client/experimental/src/friends.js`). A press shows at once and goes back if the
server refuses it.

It had a bug of its own: **"New Friend" popped up each time a friend rejoined.** The host's own list didn't have the website's friends, so at
join it said "not friends", and then the website said "friends" again. The client took that for a new friendship. Two changes fixed it:

- The notice only shows when somebody has just asked or accepted.
- If the game server says a friend is no longer one, the client checks with the site before it believes it. The host also stopped
  sending statuses for the website's players, and left those to the website.

## What still doesn't work

Friend checks in a game's server scripts: `IsFriendsWith` always answers false there, and `GetFriendsOnline` an empty list. A door that only
opens for the owner's friends stays shut, for example.

## Looking into it

Start the server with `FRIENDS_LOG=2` to print every friends call and its answer. `[friends] told ...` lines show which players were sent a
change.
