# Reggie's Client launcher (Go + Wails)

A small desktop window for reggies-client.com: the system's own web view (WebView2 on Windows) with the site in it, the window's
size and place remembered, one window at a time (starting it again brings the first to the front).

- `main.go` the window, `launcher.json` settings, the splash's address handling
- `app.go` window state (`state.json` in the user's config folder `ReggiesClient`), the site check the splash asks for (`Reachable`)
- `splash.html` the first page: "Connecting…", then the site; "Can't reach …" with Try again / Open in browser when it doesn't answer

The game is the site: nothing of it is here, so a site update updates the game for the launcher too.

## launcher.json

Next to the program (or in the user's config folder, `%AppData%\ReggiesClient` on Windows); all fields are optional:

```json
{ "site": "https://reggies-client.com", "game": 1, "width": 1280, "height": 720, "webviewArgs": "" }
```

`game`: a place id to open straight away (`/play/<id>`). `webviewArgs`: extra browser arguments for WebView2, for example
`--enable-unsafe-webgpu`. `REGGIE_SITE=https://...` in the environment points it at another site (a test site, the local host).

## Build

`client/launcher/build.sh windows` (Go 1.21+ and the Wails CLI; from Linux or macOS too) gives `build/bin/ReggiesClient.exe`, with the icon
(`build/appicon.png`), manifest and version info. The macOS and Linux programs are built on those systems
(`.github/workflows/launcher.yml` builds all three on GitHub). Windows 10 and 11 have the WebView2 runtime; on a PC without it
the program asks to install it.
