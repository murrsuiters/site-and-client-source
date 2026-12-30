# Native player

Goal: a Windows program that runs the same game client as the site (`client/engine/webclient/WebClient.wasm`, engine build
0.748.0.7481526) as native code, with no browser.

## How

1. **wasm2c** (from wabt) turns `WebClient.wasm` into C, and clang compiles that C to native code. `build-c.sh` does both.
   - wabt is pinned to commit `4fdb5de` (December 2026), the first wasm2c with the new exception handling
     (`try_table`/`throw_ref`) that the client uses.
   - `wabt-wasm2c.patch` adds the two things wasm2c still lacked for this module:
     - `memory.atomic.wait32/64` and `memory.atomic.notify` (5 places in the client): the C calls
       `wasm_rt_atomic_wait32/64` and `wasm_rt_atomic_notify`, which the host defines
       (Windows `WaitOnAddress`/`WakeByAddressSingle`/`WakeByAddressAll`, Linux futex).
     - SIMD loads and stores on shared memory (about 250,000 places).
2. **The host** (`host/`, to be written) is a C++ program that does what the browser and `WebClient.js` do today: it
   provides the client's 342 imports, starts `main`, and drives the frame loop.

Why not Wasmtime or another runtime: the client uses JSPI to pause and resume wasm stacks. It runs "fibers"
(`__asyncjs__create_suspended_fiber_js`, `__asyncjs__fiber_transfer_js`) and makes blocking waits on the main thread.
Wasmtime can't keep several paused stacks in one instance on Windows. With wasm2c the wasm is ordinary C functions, so a
fiber is a native stack switch (Windows `CreateFiber`/`SwitchToFiber`).

## Module facts

| | |
|---|---|
| Code | 93 MB, 156,418 functions, 2,262 exports |
| Features | threads (shared memory 4096–65536 pages, about 162,000 atomics), 128-bit SIMD (about 664,000 ops), new exception handling (exnref) |
| wasm2c output | 2.3 GB of C in 64 files, 27 s |
| Compile | clang -O2: 22 min on 4 cores, no errors; 419 MB of objects |
| Link and start | links with the wasm2c runtime in 1 s; the program creates the memory (256 MB to start) and one instance in 24 ms |
| Program size | 287 MB stripped (281 MB of code), 66 MB compressed with xz. To try later: -Os, LTO, dropping the WebGPU path |
| Imports | 342: 103 WebGL (`gl*`), 48 WebGPU (`wgpu*`, not needed: we use the GL path), about 185 others |
| Inline JS (`EM_ASM`) | 48 snippets: exit reasons, logging, WebView tab, FMOD audio output, random numbers, WebGPU |

## What the host has to provide

| Area | Imports | Native version |
|---|---|---|
| Runtime | `emscripten_get_now`, console, `_tzset_js`/time, `emscripten_resize_heap`, `exit`, WASI (6) | libc / Win32 |
| Threads | `__pthread_create_js`, mailbox, `_emscripten_thread_*`, `emscripten_check_blocking_allowed` | one wasm2c instance per thread on the shared memory, native threads |
| Fibers and blocking (JSPI) | `__asyncjs__fiber_transfer_js`, `__asyncjs__create_suspended_fiber_js`, `fiber_destroy_js`, `__asyncjs__rbxFutexWaitMainJspi` | Windows fibers; plain blocking waits |
| Graphics | 103 `gl*` + `emscripten_webgl_*`, canvas size, device pixel ratio | ANGLE (GLES 3 on Direct3D 11, the same layer Chrome uses) in an SDL2 window |
| Input | mouse, keyboard, wheel, touch, gamepad, focus, pointer lock callbacks | SDL2 events written into the same event structs the callbacks expect |
| Text boxes | `setup_font`, `update_text_box_rect`, `focus_text_input`, `copy_pending_text`, ... (the site draws these as HTML inputs over the canvas) | SDL text input and IME, drawn by the host |
| Network | `rbx_wasm_rna_*` (12), `emscripten_websocket_*` | the same connection to our game server the site uses |
| HTTP | `emscripten_start_fetch`, `js_fetch_file` | WinHTTP or libcurl |
| Storage | `rbx_opfs_*` (17, browser file cache) | a folder under `%LocalAppData%` |
| Audio | FMOD output via `EM_ASM` (FMOD already mixes inside the wasm) | SDL audio callback that calls the `FMOD_JS_MixFunction` export |
| Images | async PNG/JPEG decode | stb_image or WIC |
| Page / site | exit reasons, join status, open URL, WebView tab, crash reports, host info | small native versions; the WebView tab is left out |

## Steps

- [x] **P0** wasm2c converts the client, the C compiles and links, one instance starts
- [x] **All 342 imports** have a native version (`gen-stubs.mjs` reports 0 stubs). WebGPU (`wgpu*`, `emwgpu*`,
      `presentBrowserFrame`) is the one group that is deliberately not implemented: `emscripten_webgpu_get_device` reports no
      device, so the engine takes its GL path; the others stop with a clear message if they are ever reached (`host/webgpu.c`)
- [x] **P1** headless start on Linux (`build-host.sh`): runtime, threads, fibers, WASI, HTTP, storage, `EM_ASM`; with
      `--place 1` the engine runs its main loop, asks for the join and creates its renderer
- [~] **P2** graphics (`host/gl.c`): every `gl*` import on GLES 3 through EGL. Headless, Mesa llvmpipe gives a real context
      and the engine's renderer initializes on it. The window path (`host/window.c`, SDL2 + EGL window surface) is written
      but not yet looked at on a screen
- [~] **P3** network: `host/ws.c` is a WebSocket client (libcurl for TCP/TLS and proxies, our own framing; checked against
      the `ws` package: text, 16/64-bit binary lengths, ping, server close, failed connect). `host/rna.c` is the game
      transport: `client/web/wt-polyfill.js` and the engine's RNA glue in C (token from `/api/rna/token`, the bridge at `/rna`,
      the receive ring, the `rbx_wasm_rna_on_*` callbacks in order). `host/emws.c` is `emscripten_websocket_*`. Not yet
      tried against a game server: the join needs a signed-in session (cookies in `--data`)
- [~] **P4** input (`host/input.c`, `host/window.c`): keyboard, mouse, wheel, focus, gamepads, text boxes, clipboard, pointer
      lock. Written, not yet tried in a window
- [~] **P5** audio: SDL audio queue fed by the `FMOD_JS_MixFunction` export. Written, not yet heard
- Frame rate: the engine paces itself at 60 frames a second (its task scheduler's target) whatever the screen does; the
      player sets `TaskSchedulerTargetFps` to 240 (`--max-fps N`) and draws without vsync. Measured here at a tiny picture size,
      where drawing costs nothing: exactly 60.0 without it, the CPU's limit (80-106) with it. `--fps` prints the rate.
- Memory, GOATED(ECH) on the Rust server, one player, measured as PSS here (software GL): browser 2.5 GB (tab 1.6 GB, GPU process
      0.5 GB, browser 0.3 GB), native 1.5 GB: the engine's heap 0.8-0.9 GB, Mesa's software textures 0.27 GB plus 0.07 GB
      of driver (video memory on a real GPU), code 0.19 GB. Texture budgets (256 MB, cached textures and meshes let go at
      once) saved nothing in GOATED: what it keeps is in use.
- [~] **P6** Windows build, cross-compiled here with clang for `x86_64-w64-mingw32` against MSYS2's mingw64 packages
      (`win-deps.sh` fetches SDL2, curl, ANGLE and their DLLs):
      ```
      client/windows/win-deps.sh <deps>
      TARGET=x86_64-w64-mingw32 client/windows/build-c.sh <work>
      WORK=<work> WINDEPS=<deps> TARGET=windows client/windows/build-host.sh
      ```
      The result is `<work>/win/` (`ReggiesClient.exe`, and `client\` with the players, their DLLs and the engine's content) and
      `<work>/ReggiesClient-windows.zip`. Windows differences: fibers are Windows fibers; the WebSocket wakes on a loopback
      UDP socket instead of a pipe; curl takes certificates from the system store; GL is ANGLE on Direct3D 11; timed waits
      use an event and a high-resolution timer (`host/loop.c`: ordinary ones can round up to the 15.6 ms tick). wasm2c's settings differ in
      `host/wasm2c-extra.h`: no per-thread call depth counter (fibers would mix stacks), setjmp without SEH unwinding, and
      out-of-bounds faults turned into traps by our own handler only when they land in the engine memory's reservation.
      **The app**, `ReggiesClient.exe` (`client/launcher/launcher.c`): the site in a WebView2 window, so sign-in, games, avatar,
      friends, chat and settings are the site's own pages. Pages are marked with `window.reggieNative`; the play page
      (`client/web/boot.js`), after the site's checks, posts `{type: "play", placeId, memoryPages}` instead of loading the
      engine. The app takes it only from the site's origin, writes the site's cookies (the HttpOnly session too) to
      the player's `cookies.txt`, closes the web view so its memory goes to the game, and runs `reggie-player.exe`
      (log in `player.log`). The engine's Leave (or the exit after a failed join) ends the player, and the site
      comes back. Still to do: an installer, updates, an icon

Development and testing happen on Linux in this repo's cloud container: the generated C and nearly all of the host are
the same on Windows, and ANGLE behaves the same. Only the window, fibers, futex and file paths have Windows versions.
