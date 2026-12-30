# Getting WebClient.wasm

`client/engine/webclient/WebClient.wasm` (the Roblox web client engine, about 102 MB)
is over GitHub's 100 MB file limit, so git keeps it in three parts in
`client/engine/webclient-wasm-parts/`. Everything else under `client/engine/webclient/` is in
the repository as is. Run this once after cloning (Setup.bat does it for you):

```bash
npm run mirror
```

This project is pinned to engine build **`version-1ef59424f70d4932`** (client
0.748.0.7481526). The replication schema in `server/gameserver/schema/` and the
settings snapshot match that build, so the mirror never follows Roblox's
newest build.

| | |
| --- | --- |
| Path | `client/engine/webclient/WebClient.wasm` |
| Size | 102,268,042 bytes |
| SHA-256 | `be370a4446dcfce62635f7e6d271526b15e2099507fb7250b2d3360eacd4a61f` |

## Where `npm run mirror` gets the files

1. **This repository.** It joins the wasm parts and checks the result against
   `client/engine/webclient-wasm-parts/parts.json`.
2. **The build archive**
   ([setup-rbxcdn/webclient-archive](https://github.com/setup-rbxcdn/webclient-archive/releases/tag/webclient-version-1ef59424f70d4932)),
   because Roblox deletes old builds from its CDN. If any engine or content file
   is missing or the wrong size, it downloads the build's zip (about 104 MB,
   checked against its SHA-256, kept in `client/engine/.cache/`) and extracts what is
   needed. `MIRROR_FORCE_ARCHIVE=1` downloads it even when nothing is missing.
3. **Roblox's CDN**, for anything the archive does not have.

Re-run it any time: it repairs a damaged or partial `client/engine/webclient/`.

By hand, the wasm is just the three parts joined:

Windows (cmd, from `client\engine\webclient-wasm-parts`):

```bat
copy /b WebClient.wasm.part00+WebClient.wasm.part01+WebClient.wasm.part02 ..\webclient\WebClient.wasm
```

macOS or Linux:

```bash
cat client/engine/webclient-wasm-parts/WebClient.wasm.part* > client/engine/webclient/WebClient.wasm
```

## Check it

macOS or Linux:

```bash
sha256sum client/engine/webclient/WebClient.wasm
```

Windows PowerShell:

```powershell
Get-FileHash client\engine\webclient\WebClient.wasm -Algorithm SHA256
```

The hash must match the one above. Moving to a newer build needs a new schema
fixture; `RBX_UPLOAD=version-... npm run mirror` fetches
another build from the archive, but this server will not work with it yet.

## Then

```bash
npm install
```

```bash
npm start
```

```bash
npm test
```

Other things not in the zip, and how to get them:

- **`server/tools/rbxcompile/rbxcompile` and `server/tools/luau-host/luau-host`** are included but built
  for Linux x86-64. On Windows or macOS, rebuild them with each folder's `build.sh`
  (needs the Luau source and a C++ compiler); without `rbxcompile`, client scripts are
  sent without code, and without `luau-host`, server scripts don't run.
- **`logs/stock-capture/`** (your own captures) is never included: those files hold
  your account's join ticket.
- **Playwright and Chromium** for `npm test` / `server/tools/e2e.mjs`: `npx playwright install chromium`.
