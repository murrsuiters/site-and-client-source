#!/usr/bin/env bash
# Compiles the native player's host (host/*.c and the wasm2c runtime) and links it with the engine objects
# that build-c.sh made, into $WORK/reggie-player.
#   WORK=<build-c.sh's work dir> client/windows/build-host.sh
#
# Windows (cross-compiled from Linux with clang and the mingw-w64 headers and libraries):
#   WORK=<work dir whose obj/ build-c.sh made with TARGET=x86_64-w64-mingw32> WINDEPS=<dir> TARGET=windows \
#     client/windows/build-host.sh
# WINDEPS holds the MSYS2 mingw64 packages SDL2, curl, angleproject and their DLL dependencies, unpacked
# (client/windows/win-deps.sh fetches them). The result is $WORK/win/: ReggiesClient.exe, and client/ with
# reggie-player.exe, the DLLs and the engine's content.
# AVX2_OBJ=<folder in $WORK> (default obj-v3) is the engine set linked as reggie-player-avx2.exe;
#   LTO=1: that set was compiled with -flto=thin (link-time optimisation across all 64 parts);
#   PGO_GEN=1: that set was compiled with -fprofile-generate. The player then writes its counts (host/pgo.c), and the
#     result goes to $WORK/win-pgo/ and ReggiesClient-windows-pgo.zip. PROFRT is the Windows build of compiler-rt's
#     profile library (libclang_rt.profile-x86_64.a).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-$HERE/build}"
WABT="${WABT:-$WORK/wabt}"
TARGET="${TARGET:-}"
AVX2_OBJ="${AVX2_OBJ:-obj-v3}"
SUFFIX="" AVX2_FLAGS=() LINK_EXTRA=()
if [ "${PGO_GEN:-}" = 1 ]; then
  : "${PROFRT:?set PROFRT to libclang_rt.profile-x86_64.a built for Windows}"
  SUFFIX=-pgo LINK_EXTRA=("$PROFRT")
fi
[ "${LTO:-}" = 1 ] && AVX2_FLAGS=(-flto=thin -O2 -march=x86-64-v3 -Wl,--thinlto-jobs="${JOBS:-$(nproc)}")
node "$HERE/gen-stubs.mjs" "$WORK/c-out/rbxclient.h"
CFLAGS=(-O2 -g -Wall -Wno-unused-parameter -Wno-unused-function -I"$WABT/wasm2c" -I"$WABT/third_party/simde" -I"$WORK/c-out"
  -I"$HERE/host" -include "$HERE/host/wasm2c-extra.h" -DWASM_RT_TRAP_HANDLER=host_trap)
[ "${PGO_GEN:-}" = 1 ] && CFLAGS+=(-DREGGIE_PGO_GEN)
if [ "$TARGET" = windows ]; then
  : "${WINDEPS:?set WINDEPS to the unpacked Windows dependencies}"
  OUT="$WORK/hostobj-win$SUFFIX"
  CC=(clang --target=x86_64-w64-mingw32)
  # The Khronos EGL/GLES headers are the same on every platform; ANGLE's package has only its extensions.
  CFLAGS+=(-I"$WINDEPS/khr" -I"$WINDEPS/mingw64/include" -Wno-unknown-attributes)
else
  OUT="$WORK/hostobj"
  CC=(clang)
  CFLAGS+=(-I/usr/include/x86_64-linux-gnu)
fi
mkdir -p "$OUT"
pids=()
for src in "$HERE"/host/*.c "$WABT/wasm2c/wasm-rt-impl.c" "$WABT/wasm2c/wasm-rt-mem-impl.c"; do
  "${CC[@]}" "${CFLAGS[@]}" -c "$src" -o "$OUT/$(basename "${src%.c}").o" & pids+=($!)
done
fail=0
for p in "${pids[@]}"; do wait "$p" || fail=1; done
[ "$fail" = 0 ] || { echo "host compile failed"; exit 1; }
rm -f "$OUT/wasm-rt-exceptions-impl.o" "$OUT/atomics-tmp.o" "$OUT/main-p0.o"
if [ "$TARGET" = windows ]; then
  # What people unzip: ReggiesClient.exe and the client folder with everything else.
  TOP="$WORK/win$SUFFIX"
  DIST="$TOP/client"
  rm -rf "$TOP"
  mkdir -p "$DIST"
  # 64 MB main-thread stack, like the fibers' 16 MB with room for the loop; a console for the log.
  "${CC[@]}" -fuse-ld=lld -static-libgcc -Wl,--stack,67108864 "$WORK"/obj/*.o "$OUT"/*.o \
    -L"$WINDEPS/mingw64/lib" -lcurl -lSDL2 -lEGL -lGLESv2 -lws2_32 -lpsapi -lbcrypt -lwinmm -lole32 -lshell32 \
    "${LINK_EXTRA[@]}" -Wl,-Bstatic -lpthread -Wl,-Bdynamic -o "$DIST/reggie-player.exe"
  # The same player with the engine compiled for AVX2 processors (build-c.sh MARCH=x86-64-v3), when that set is there;
  # the launcher starts it on processors that have AVX2.
  rm -f "$DIST/reggie-player-avx2.exe"
  if [ -d "$WORK/$AVX2_OBJ" ] && [ "$(ls "$WORK/$AVX2_OBJ"/*.o | wc -l)" = "$(ls "$WORK/obj"/*.o | wc -l)" ]; then
    "${CC[@]}" "${AVX2_FLAGS[@]}" -fuse-ld=lld -static-libgcc -Wl,--stack,67108864 "$WORK/$AVX2_OBJ"/*.o "$OUT"/*.o \
      -L"$WINDEPS/mingw64/lib" -lcurl -lSDL2 -lEGL -lGLESv2 -lws2_32 -lpsapi -lbcrypt -lwinmm -lole32 -lshell32 \
      "${LINK_EXTRA[@]}" -Wl,-Bstatic -lpthread -Wl,-Bdynamic -o "$DIST/reggie-player-avx2.exe"
    # (the copy with symbols stays in $WORK, for the crash report's stack: llvm-symbolizer --obj=... 0x<offset>)
    cp "$DIST/reggie-player-avx2.exe" "$WORK/reggie-player-avx2-debug$SUFFIX.exe"
    x86_64-w64-mingw32-strip "$DIST/reggie-player-avx2.exe"
  fi
  # The DLLs it loads, found by walking the import tables from the exe.
  objdump_dlls() { x86_64-w64-mingw32-objdump -p "$1" | awk '/DLL Name:/ {print $3}'; }
  todo=("$DIST/reggie-player.exe") seen=" "
  while [ ${#todo[@]} -gt 0 ]; do
    f="${todo[0]}"; todo=("${todo[@]:1}")
    for d in $(objdump_dlls "$f"); do
      src="$WINDEPS/mingw64/bin/$d"
      [ -f "$src" ] || continue  # a Windows system DLL
      case "$seen" in *" $d "*) continue ;; esac
      seen="$seen$d "
      cp "$src" "$DIST/"
      todo+=("$src")
    done
  done
  # The app people start: the site in a WebView2 window, which starts the player for games (client/launcher/launcher.c).
  "${CC[@]}" -O2 -Wall -Wno-unknown-pragmas -municode -mwindows -I"$WINDEPS/webview2/include" "$HERE/launcher/launcher.c" \
    -fuse-ld=lld -lole32 -lshell32 -o "$TOP/ReggiesClient.exe"
  cp "$WINDEPS/webview2/WebView2Loader.dll" "$DIST/"
  # The WebGPU renderer (host/webgpu.c loads it at run time; without it the player draws with GL).
  cp "$WINDEPS/wgpu/wgpu_native.dll" "$DIST/"
  # ANGLE loads its D3D compiler at run time; Windows 10 and 11 ship d3dcompiler_47.dll.
  # The engine's content files (fonts, textures, sounds, shaders) beside the exe: the player reads them from
  # webclient\ instead of downloading them every time (anything missing still comes from the site).
  SRC="$HERE/../engine/webclient"
  mkdir -p "$DIST/webclient"
  cp "$SRC/WebClient.fsindex.txt" "$DIST/webclient/"
  for d in content ExtraContent PlatformContent shaders; do cp -r "$SRC/$d" "$DIST/webclient/"; done
  x86_64-w64-mingw32-strip -o "$DIST/reggie-player.exe.stripped" "$DIST/reggie-player.exe"
  mv "$DIST/reggie-player.exe" "$WORK/reggie-player-debug$SUFFIX.exe"  # with symbols, for crash reports
  mv "$DIST/reggie-player.exe.stripped" "$DIST/reggie-player.exe"
  ZIP="$WORK/ReggiesClient-windows$SUFFIX.zip"
  (cd "$TOP" && rm -f "$ZIP" && zip -qr9 "$ZIP" .)
  echo "built $DIST/reggie-player.exe with:$seen"
  echo "zip: $ZIP ($(du -h "$ZIP" | cut -f1))"
else
  clang -fuse-ld=lld "$WORK"/obj/*.o "$OUT"/*.o -lcurl -lSDL2 -lEGL -lGLESv2 -lm -lpthread -ldl -o "$WORK/reggie-player"
  echo "built $WORK/reggie-player (put libwgpu_native.so beside it for the WebGPU renderer)"
fi
