# Mobile browsers: plan for the Roblox web client site (2026-12-06)

Research only. No repository files were changed. Code references point into the repository at
its root. The vendor files are minified (WasmPlayer.js has 8 lines and
WebClient.js has 16), so each reference also gives a snippet you can search for. Browser facts are
numbered [n] and listed under Sources with their dates. Confidence: **H** high, **M** medium, **L** low.

## Verdict

- **Android Chrome works now.** Nothing blocks it except old browsers and low memory. Roblox itself
  supports Chrome on Android in its Web Play beta [1]. This client build already has Android code
  paths. The work on our side is mostly settings and assets.
- **iOS has a hard version floor.** iOS 27 (Safari 27, released 2026-09-14) is the first iOS that
  can run this build at all, because the build needs JSPI [2][3]. Every iOS browser uses WebKit, so
  the same floor applies to Chrome and Firefox on iOS. Roblox says it has "not fully verified" iOS
  Safari [1]. On iPhone, memory is the real risk. iPad is the more realistic iOS target.
- **The textures we serve are desktop-only.** Our compressed textures are all BC3 (desktop format).
  Most phone GPUs don't support BC, so the client will ask for ETC2 versions, and the asset store
  has none of those yet.
- **First milestone:** a high-end Android phone running Chrome 137 or later, using WebGPU, joins
  Crossroads and then GOATED(ECH) on the site with Roblox's own touch controls.

## 1. Hard blockers per browser

| Requirement (evidence) | Android Chrome | iOS (all browsers are WebKit) |
|---|---|---|
| **WASM features in the binary.** I decoded all 154,550 functions of `WebClient.wasm`. The binary uses threads/atomics, SIMD128 and exception handling with `exnref` (`try_table`/`throw_ref`). It does not use relaxed SIMD, memory64, tail calls or GC. The memory import is shared, 256 MB to 4 GB. **It also needs JSPI:** `WebClient.js:10` `new WebAssembly.Suspending`, `WebAssembly.promising`, and the `__asyncjs__*` imports (fibers, `rbxFutexWaitMainJspi`, OPFS). | Chrome **137+** (JSPI and exnref, May 2025) [2][4]. **H** | Safari **27+**. JSPI landed in 27 [2][3]; exnref in 18.4 [4]. Older iOS fails at instantiate. **H** |
| **SharedArrayBuffer and cross-origin isolation.** COOP `same-origin` and COEP `require-corp` are set in `website/tools/build.mjs:154` and `website/src/http.js:5-7`. The portal page drops them (`website/src/index.js:85-93`). | Supported since 88/89 [5]. Nothing to change. **H** | Supported since 15.2 [5]. **H** |
| **Memory.** The memory is shared and growable. It starts at 512 MB (`server/gameserver/webclient-patch.mjs:22-33`) and grows up to `FIntWasmMemoryPages` (2 GB, `client/web/boot.js:33`). Measured in Chrome: the renderer uses **1.28 GB on an almost empty place** and 1.48 GB in GOATED (`CHECKLIST.md:451-452`); GOATED's heap high-water is 0.82-0.9 GB. | Phones with about 8 GB RAM get 64-bit Chrome and should be fine [6] (2020-21 reports, **M**). 32-bit Chrome on low-RAM phones fragments its address space, so large memories fail [7] (**M**). The tab can also be killed by Android's low-memory killer under memory pressure. | **Main risk.** Safari's page process (WebContent) is killed above a ~1.5 GB "soft" limit on iPhone. That figure is from a WebKit engineer in 2024 [8]; a 2,048 MB hard limit was reported on an iPhone 17 Pro in April 2026 [9]. iPads have higher limits [9]. Shared memory has hit out-of-memory errors after several reloads [10]. **M** |
| **WebGPU or WebGL2.** `WasmPlayer.js:1` (`$e`): when WebGPU is selected, the player requires `navigator.gpu` and either BC or ETC2 support, and has no fallback. It requests `etc2` and `astc` too. `?renderer=webgl` forces WebGL, but this build's WebGL shaders lack most material variants (`CHECKLIST.md:1995`, task 3.16). | WebGPU on Android 12+ with Qualcomm or ARM GPUs (Chrome 121) [11]. ETC2 and ASTC yes, BC no [12]. **H** | WebGPU since Safari 26 [12]. ETC2 and ASTC yes. BC only on Apple9 iPhones (iPhone 15 Pro and later) and some iPads [13] (**M**). |
| **WebTransport.** `client/web/wt-polyfill.js` always replaces `globalThis.WebTransport` with a WebSocket bridge (`:166`). It is prepended to WebClient.js, so the worker threads get it too. | No blocker. | No blocker. Safari has had native WebTransport since 26.4 [14]; we don't use it. |
| **AudioWorklet** (its fast path needs `crossOriginIsolated`, `WebClient.js:10`), **OffscreenCanvas 2D**, **`Atomics.waitAsync`**, **OPFS sync handles** | All supported [14]. | All supported since 14.1, 16.4, 16.4 and 15.2 [14]. The engine opens files with `mode:"read-only"`, which Safari ignores; the errors are caught (`WebClient.js:12`). **M** |
| **Fullscreen and orientation lock** | Both work. | No element fullscreen on iPhone. iPad has it, but swiping exits it, so it is "unsuitable for games" [15]. No `screen.orientation.lock` [14]. **H** |
| **Download and compile.** The 102 MB wasm is 35 MB gzipped (measured). It is loaded with `compileStreaming` (`WasmPlayer.js:3`) and cached for 1 day (`build.mjs:155`). The engine uses OPFS for its own storage, not IndexedDB. | OK on Wi-Fi. Chrome caches compiled wasm. | Compile time and code memory on iPhone are unknown; this needs a real device. |

**Not yet checked:** whether Cloudflare compresses `/webclient/WebClient.wasm`. The Worker serves it
in pieces (`serveBig`). Check with `curl -sI -H 'Accept-Encoding: br, gzip' <site>/webclient/WebClient.wasm`.

## 2. What Roblox's own client does on mobile

- **Roblox Web Play** (public beta, 2026-12-01) supports Chrome on Windows, macOS and Android. Its
  example phones are the Redmi A5, Galaxy A15 5G, Galaxy S10 and Pixel 6. iOS Safari is "not fully
  verified", other browser/OS combinations are blocked by default, and memory use is higher than
  the native app [1]. **H**
- **Our copy has no browser block.** Neither `WasmPlayer.js` nor `WasmLoader.js` contains a
  browser check. Roblox's block lives on roblox.com.
- **Android adaptation.** In `WasmPlayer.js:3`, `function _e(){return navigator.userAgent.includes("Android")}`
  gates three things:
  - a viewport meta with `user-scalable=0` and the `mobilecanvas` class;
  - `set_pretend_platform("mobile")`;
  - `FFlagHideCursorForNonMouseUsers` (line 5).

  **iOS is not detected by `_e()`.** iOS takes the desktop path, even though the host-info code
  reports the OS as iOS.
- **Device pixel ratio cap.** The player caps the device pixel ratio at 1.31 when
  `userAgentData.mobile ?? /Mobi|Android/` matches (`WasmPlayer.js:3`, `R?1.31`). `?renderScale=`
  overrides it. iPhone matches. iPad does not, because it sends a desktop user agent.
- **Per-platform settings.** The player asks for client settings by platform name
  (`st={4:"AndroidWebClientApp",3:"iOSWebClientApp",...}`, `WasmPlayer.js:1`).
- **Touch input.** The engine registers emscripten touch callbacks. It also imports
  `has_keyboard`, which is false when the page matches `(hover: none), (pointer: coarse)`.
  `is_touch_screen_device` is true when `maxTouchPoints>0`. `is_mobile_browser` and
  `is_touch_mobile` complete the set (`WebClient.js:10/13`). Together these make the engine report
  `UserInputService.TouchEnabled`.

  We already install the stock PlayerModule, including `TouchThumbstick`, `DynamicThumbstick` and
  `TouchJump` (`server/gameserver/default-scripts.mjs:12`, `vendor/playerscripts/.../ControlModule/`).
  So **Roblox's own thumbstick and jump button should appear**, and `#local-controls` is not
  needed (it only applies to the local-look stand-in mode).
- **On-screen keyboard ("WebKeyboard").** The engine moves `#input-container` over the TextBox and
  calls `focus_text_input` (which runs `input.focus()`). `shift_canvas` moves the canvas up when the
  keyboard would cover it. This depends on `navigator.virtualKeyboard.overlaysContent=true` and its
  `geometrychange` event, which calls `update_virtual_keyboard_bounds` (`WasmPlayer.js:3`). That
  API is **Chromium-only** [14].

  On iOS, `focus()` runs from the engine's main loop, outside the touch handler. iOS only opens the
  keyboard when focus happens inside a user gesture, so **the keyboard probably won't open on iOS**
  (**L**, needs a device). Also, iOS zooms in on inputs with a font size under 16 px unless the
  viewport sets `maximum-scale=1`.
- **Audio.** Audio resumes on the first pointerdown, keydown or touchstart (`WasmPlayer.js:3`).
  There is also an Android-only FMOD DSP buffer override (`WebClient.js:10`).
- **Texture formats.** The engine's texture representation requests carry `clientCompressionCaps`:
  `dxt`, `etc`, `etc2` or `uncompressed` (strings in `WebClient.wasm`). The settings set
  `FFlagRenderTexturePackFidelityFromDeviceCaps=True`. **On a GPU without BC, the client will ask
  for different fidelities** (**M**; I inferred this from the code and haven't seen it happen).

## 3. What our side needs

1. **Serve our settings snapshot to every platform.** (Done 2026-12-06: `client/web/local-urls.js` now matches every platform's file; the per-device `?platform=` overrides below are still to do.) `client/web/local-urls.js:13` rewrites only
   `.../application/WebClientApp`. Phones ask for `AndroidWebClientApp` or `iOSWebClientApp`, and
   Windows asks for `WindowsWebClientApp`. Those requests go to Roblox's live CDN, which allows
   cross-origin requests (`Access-Control-Allow-Origin: *`). Today all four names return the same
   file, which differs from our snapshot in 452 flags and has `FFlagEnableInGameMenuChrome=True`.

   The logs bear this out: only Linux runs show `[Flags] Fetched 24711 ... (WebClientApp`.

   Fix: match `(Windows|Mac|Android|iOS)?WebClientApp` and pass the platform on to
   `/api/settings/WebClientApp?platform=` for per-device overrides.
2. **Memory caps per device.** Set these in `client/web/boot.js`, applied over `/api/age/place`'s
   `memoryPages`. Detect the device with `navigator.deviceMemory` (Chrome on Android only; it
   reports 1/2/4/8 from Chrome 147 [14]), with
   `userAgentData.getHighEntropyValues(["bitness"])` for 32-bit Chrome, and with the user agent or
   `maxTouchPoints` for iOS. These numbers are starting points to measure, not facts:

   | Device class | `FIntWasmMemoryPages` cap | `FIntWasmMemoryStartPages` | Games |
   |---|---|---|---|
   | Android, 8 GB RAM, 64-bit | 32767 (2 GB) | 8192 | all (GOATED 0.9 GB, NepGame 1.35 GB) |
   | Android, 4-6 GB RAM | ~20000 (1.25 GB) | 4096-8192 | GOATED is borderline; refuse NepGame |
   | Android ≤3 GB, or 32-bit Chrome | 16384 (1 GB) | 4096 | small places only |
   | iPad (M-series), iPadOS 27 | 24576-32767 | 8192 | measure first |
   | iPhone, iOS 27 | 16384 (1 GB) | 4096 | small places only; the ~1.5 GB process limit includes ~0.4-0.5 GB that isn't heap |

   Lowering the cap also lowers the engine's own budgets, because `emscripten_get_heap_max`
   returns the cap. If a game's measured high-water mark (`server/gameserver/client-memory.mjs`) is above
   the cap, show the existing error panel instead of crashing in the middle of the join.
3. **Renderer choice.** In `mayPlay()` (`boot.js`), probe `navigator.gpu?.requestAdapter()`. If
   there is no adapter, or it has neither BC nor ETC2, set `FFlagWasmPreferWebGPU: "False"` and use
   WebGL. The WebGL path is degraded: most materials show untextured.
4. **Lower graphics settings.** `?renderScale=0.75` already works. I found four candidate flags.
   Their names are in the `WebClient.wasm` strings; the prefixes are the usual community names and
   are **not verified**:
   - `DFIntDebugFRMQualityLevelOverride`
   - `FIntDebugTextureManagerSkipMips` (1 skips the top mip level, about 4x less texture memory)
   - `FIntFRMMaxGrassDistance=0`
   - `DFIntTaskSchedulerTargetFps=30` (for heat and battery)

   Pass them per device through `getFlagOverrides`. Check each one's effect with the engine's
   Stats and a screenshot.
5. **Texture tiers.** Today we serve BC3 KTX2 only: images use `VK_FORMAT_BC3`
   (`server/tools/assets/ktx2-images.py:41`, keys at `:85-86`), and texture packs use the desktop
   fidelities (`server/tools/assets/extract.mjs:270`). When no representation matches, the asset store
   (`server/gameserver/asset-store.mjs:89-96`, mirrored in `website/src/assets.js:77`) falls back to
   the original file:
   - **Images** fall back to PNG/JPEG. They work, but use 4 bytes per pixel (
     about +200 MB of heap in GOATED).
   - **Texture packs and terrain** will probably come back blank. The client accepts them only as
     KTX2 at the fidelity it asked for.

   Steps:
   1. Log `representation.priorityList` in the asset batch handler on an ETC2-only client (see §5).
   2. Add those fidelities to `extract.mjs` and download Roblox's own versions of the texture
      packs. This needs the cookie, like today; that Roblox serves ETC2 versions there is
      unverified.
   3. Add ETC2 RGBA8 output (vkFormat 152, also 1 byte per pixel) to `ktx2-images.py`. Pillow has
      no ETC2 encoder, so use an external encoder such as etcpak or etc2comp.
   4. Upload with `site-sync.mjs`. This adds roughly 360 MB of images and 240 MB of terrain packs
      to the site.

   Apple9 iPhones and M-series iPads may report BC and use the existing files. Check the
   `[WebGPU] Adapter features` log line, which the player already prints.
6. **Touch controls and top bar.**
   - Confirm that Roblox's TouchGui appears and moves the character.
   - Our chat-bar TextBox and the top-bar script work through Roblox UI and the keyboard.
     `client/web/topbar.js:67-79` sends synthetic Escape, Tab and F13 key presses, which should still
     work on touch.
   - Check that `#reggie-topbar` (fixed at `left:10px; top:2px`) still sits over Roblox's classic
     bar on touch layouts and on landscape phones with a notch. Its 40 px buttons are fine as tap
     targets.
7. **Play page** (`client/web/index.html`):
   - `#app` uses `height:100vh` (line 34); change it to `100dvh` [14].
   - Give `#canvas` `touch-action:none`. Today only local-look sets that (`local-look.js:11`).
   - Add `overscroll-behavior:none` and `-webkit-user-select/-webkit-touch-callout:none`.
   - Add `maximum-scale=1` to the viewport meta (line 29), to stop iOS zooming into inputs.
   - Show a "rotate to landscape" overlay for `(orientation: portrait) and (pointer: coarse)`.
   - On Android, a "Play" tap should call `#stage.requestFullscreen()` and then
     `screen.orientation.lock("landscape")`. Use `#stage`, not the canvas: the engine's own
     fullscreen toggle (`WebClient.js:10`) fullscreens `#canvas`, which hides `#input-container`
     and the top bar.
   - The side panel is already hidden unless `?tap=1` is set.
8. **Add to Home Screen.**
   - Add a `manifest.webmanifest` with icons, `display: fullscreen` (Chrome only;
     `standalone` on iOS) and `orientation: landscape` (Chrome only) [14].
   - Add `apple-touch-icon` and `mobile-web-app-capable`.
   - On iPhone this is the only way to hide Safari's interface. Serve the manifest from the portal
     (`start_url: /`).
9. **iOS-specific patches** (in `servedPlayer`, `server/gameserver/webclient-patch.mjs`):
   - Make `_e()` true for iPhone and iPad, so iOS gets the pretend platform "mobile" and the
     device pixel ratio cap.
   - Add a keyboard shim: on `visualViewport` resize, call
     `Module.cwrap("update_virtual_keyboard_bounds", …)`.
   - If the engine has shown its text input, call `focus()` again inside a `touchend` handler.
   - Set `navigator.audioSession.type = "playback"` (Safari 16.4+ [14]) so the silent switch
     doesn't mute the game.
10. **Download.** Make sure the wasm is sent compressed (35 MB gzip instead of 102 MB). Optionally
    add a service worker that caches the engine under versioned URLs.

## 4. Order of work

| # | Step | Effort |
|---|---|---|
| 1 | Settings rewrite for every platform name, plus a `?platform=` override hook (3.1) | S |
| 2 | Mobile CSS and viewport, rotate overlay, fullscreen and orientation lock on Android (3.7) | S |
| 3 | Renderer probe with WebGL fallback in `boot.js` (3.3) | S |
| 4 | Emulated Android run (§5): log the texture fidelities and the platform-specific flags | S |
| 5 | Device memory caps, and a refusal message for games that don't fit (3.2) | M |
| 6 | ETC2 texture packs (extractor) and ETC2 images (`ktx2-images.py`), uploaded to the site (3.5) | M |
| 7 | Check download compression; service worker cache (3.10) | S-M |
| 8 | **Milestone M1** (§ below) | M |
| 9 | Quality flags and `renderScale` per device; heat and FPS check over 20 minutes (3.4) | S |
| 10 | Add to Home Screen manifest (3.8) | S |
| 11 | iOS patches: `_e()`, iPad pixel ratio, keyboard shim and gesture focus, audio session (3.9) | M |
| 12 | M2: iPad (M-series, iPadOS 27) joins GOATED. M3: iPhone (iOS 27) joins Crossroads; GOATED only if memory measurements allow. Includes memory trimming (e.g. the parked branch with ~60 MB less) | L |

**M1:** a phone with at least 8 GB RAM (Pixel 8, Galaxy S23 class), Chrome 137 or later, WebGPU,
on reggies-client.com:

- joins Crossroads (1818), then GOATED(ECH);
- Roblox's thumbstick and jump button move the character;
- the on-screen keyboard types into the chat bar;
- materials are textured (needs step 6);
- the tab survives 10 minutes in the foreground.

## 5. Testing

**Without devices**, using the Playwright 1.63 + Chromium already installed
(`/opt/pw-browsers/chromium-1243`, as in `client/tools/webgpu-shot.mjs` with SwiftShader WebGPU under Xvfb):

- **Android emulation.** Use a device descriptor (`Pixel 7` landscape, `hasTouch`, `isMobile`).
  Also send the CDP command `Emulation.setUserAgentOverride` with
  `userAgentMetadata {mobile:true, platform:"Android"}`: WasmPlayer prefers
  `userAgentData.mobile` over the user agent string. This exercises:
  - `_e()`, the pixel ratio cap and pretend platform "mobile";
  - `(pointer: coarse)` matching, `TouchEnabled` and the PlayerModule's touch controls;
  - the `AndroidWebClientApp` settings request;
  - layout and touch drags (`page.touchscreen`).
- **ETC2-only GPU.** Add a development-only query parameter to `servedPlayer` that drops
  `texture-compression-bc` from the adapter check and from `requiredFeatures`. SwiftShader also
  exposes ETC2/ASTC (**M**). The run then shows which fidelities the client asks for, and whether
  the new ETC2 files render.
- **Memory budget.** Run each game with the caps from 3.2. Watch for the `[heap] could not grow`
  log line, and measure renderer and GPU memory as before. As a rough
  stand-in for iPhone, the renderer should stay under about 1.3 GB.
- **Playwright WebKit** (`npx playwright install webkit`, a Linux WebKit build) with the
  `iPhone 15` descriptor. It tests:
  - JavaScriptCore compiling the binary (JSPI, exnref, threads);
  - COOP/COEP and SharedArrayBuffer;
  - the WebGL path.

  WebGPU is probably missing in that build (**L**). It says nothing about iOS memory, Metal or
  keyboard behaviour.

**Needs real devices:**

- iOS process-kill limits and reload behaviour;
- Metal WebGPU, and whether the device reports BC or ETC2;
- iOS keyboard focus and input zoom;
- Add to Home Screen behaviour;
- Adreno and Mali WebGPU drivers;
- Android's low-memory killer on 4-6 GB phones;
- heat and FPS;
- download times on cellular;
- iOS backgrounding, which suspends the page and drops the game's WebSocket.

To inspect devices remotely: Android with `chrome://inspect` over USB; iOS with Safari Web
Inspector, which needs a Mac. Alternatively, rent real devices from a device cloud.

## Sources (checked 2026-12-06)

1. Roblox DevForum, "Web Play Public Beta Now Rolling Out", 2026-12-01: https://devforum.roblox.com/t/web-play-public-beta-now-rolling-out/5011667 (H). Beebom, 2026-12-02: https://beebom.com/roblox-browser-beta-launched/
2. MDN browser-compat-data (main branch, fetched 2026-12-06): `webassembly/api.json` promising and `webassembly/api/Suspending.json`, Chrome 137 and Safari 27; caniuse https://caniuse.com/wf-wasm-jspi (Safari on iOS 27.0+) (H).
3. WebKit, "News from WWDC26: WebKit in Safari 27 beta", 2026-06-08: https://webkit.org/blog/17967/ ; Apple, Safari 27 release notes, released 2026-09-14: https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes (H).
4. exnref: caniuse https://caniuse.com/wf-wasm-exnref-exceptions and MDN data, Chrome 137 and Safari 18.4 (H). Relaxed SIMD, Safari 27.3 (MDN data); this binary doesn't use it.
5. MDN data: shared `WebAssembly.Memory` and SharedArrayBuffer, Chrome Android 88/89 and Safari 15.2, gated by COOP/COEP (H).
6. 64-bit Chrome on Android for devices with about 8 GB (later 6.5 GB) of RAM: https://9to5google.com/2020/07/03/chrome-android-64-bit/ (2020, M; the current threshold isn't confirmed).
7. Unity forum, "Android Chromium - Unable To Grow Allocated Memory Above 256MB": https://discussions.unity.com/t/android-chromium-unable-to-grow-allocated-memory-above-256mb-confirmed/818820 (2020, M).
8. WebKit bug 277848, Simon Fraser, 2024-08-09: the WebContent process has a ~1.5 GB "soft" limit, somewhat lower on iPhones with less RAM: https://bugs.webkit.org/show_bug.cgi?id=277848 (H as of 2024). Also bugs 269777/269937 (2024): only ~300 MB-1 GB of WASM memory reliably available; Gigacage later enlarged.
9. Apple Developer Forums 823061, April 2026: a 2,048 MB hard limit on an iPhone 17 Pro (iOS 26.4); an Apple engineer says iPhones have stricter limits than iPads: https://developer.apple.com/forums/thread/823061 (M).
10. WebKit bug 255103 (iOS 16.4: a shared 2 GB-maximum memory runs out of memory) and 256023 (failures after reloads): https://bugs.webkit.org/show_bug.cgi?id=255103 (2023, M; may be fixed since).
11. Chrome, "WebGPU on Android" in Chrome 121, Android 12+ with Qualcomm and ARM GPUs: https://developer.chrome.com/blog/new-in-webgpu-121 (2024-01, H; later device expansion not checked).
12. MDN data, GPUSupportedFeatures: etc2 and astc on Chrome Android 121 and Safari 26; bc on Safari = no. GPU: Safari 26 (H).
13. WebKit bug 295566, 2025-07: Apple9 iOS GPUs and some Apple7/8 iPads support BC; iPhone 15 (non-Pro) and older do not: https://bugs.webkit.org/show_bug.cgi?id=295566 (M).
14. MDN data: WebTransport (Safari 26.4); AudioWorklet (14.1); OffscreenCanvas (16.4); `Atomics.waitAsync` (16.4); `createSyncAccessHandle` (15.2; `mode` Chrome only); VirtualKeyboard (Chrome 94, no Safari); `screen.orientation.lock` (no Safari); `navigator.deviceMemory` (Chrome only); `navigator.audioSession` (Safari 16.4); `dvh` (Safari 15.4, Chrome 108); manifest `display`/`orientation` (iOS standalone only, no orientation) (H).
15. MDN data, `Element.requestFullscreen` on iOS: "Only available on iPad, not on iPhone ... Swiping down exits fullscreen mode, making it unsuitable for some use cases like games" (H).

Checked in this session: the binary's WASM features (my own decoder over `WebClient.wasm`); the gzip
size (35.2 MB); Roblox's live `*WebClientApp` settings (all four names return the same file on
2026-12-06); flag names in the `WebClient.wasm` strings; and `[Flags]` lines in `logs/`.
