# The engine in Blood

A rewrite of the lite client's engine in [Blood](https://blood-lang.org) (v0.0.21), built to WebAssembly. Nothing uses it yet: the
site and the offline file still run the JavaScript engine until all of it is here and matches.

| Part | Ported from | State |
| --- | --- | --- |
| `place/` | `server/native/place` | Binary files: same dump as the Node reader. XML files: not yet |
| data model | `server/native/model` | not yet |
| network | `server/native/net` | not yet |
| replication | `server/native/replication` | not yet |
| scripts | `server/native/scripts` | not yet (Luau itself stays C++) |
| game server | `server/native/game-server` | not yet |
| client | `client/experimental/src` | not yet (three.js and the page stay JavaScript) |

Build (Blood's `bin` on the PATH), from this folder:

    blood check
    blood build reggie --target wasm32-unknown-unknown --emit cdylib --opt 3 -o /tmp/engine.wasm

Compare a place with the Node reader (lines whose name starts with `+` are types that reader leaves out):

    node client/experimental/blood/tools/place-dump.mjs /tmp/engine.wasm game.rbxl | grep -v $'\t+' > a.txt
    node server/tools/rust/place-dump.mjs game.rbxl | grep -v $'\t+' > b.txt
    cmp a.txt b.txt

`exports.blood` is what JavaScript can call, `host.blood` what it provides. A value that stays in the module between calls is a
`std.hot` box, and JavaScript holds its handle.
