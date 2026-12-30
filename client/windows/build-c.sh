#!/usr/bin/env bash
# Turns the web client's WebClient.wasm into C with wasm2c and compiles it.
#
#   client/windows/build-c.sh [work-dir]          (default: client/windows/build)
#
# Steps:
#   1. clone wabt at the pinned commit and apply wabt-wasm2c.patch (wasm2c had no memory.atomic.wait/notify and
#      no SIMD loads/stores on shared memory; the client uses both)
#   2. build wasm2c
#   3. wasm2c the client into 64 C files (about 2.3 GB of C)
#   4. patch-c.sh: each function keeps the shared memory's base in a local (as wasm2c does for unshared memory)
#   5. compile them with clang -O2 for x86-64-v2 (SSE4.2: the SIMD library's wasm vector ops map to real
#      instructions) into objects (about 30 minutes on 4 cores)
# Set TARGET=x86_64-w64-windows-gnu to compile the objects for Windows instead of this machine.
# MARCH=x86-64-v3 (AVX2, FMA, BMI2) compiles a second set into obj-v3/ for newer processors; build-host.sh links it as
# reggie-player-avx2.exe when that folder is there, and the launcher starts it on processors that have AVX2.
# OBJ_NAME=<folder> and EXTRA_CFLAGS=<flags> build another set beside those, e.g. for the AVX2 engine:
#   OBJ_NAME=obj-v3-pgogen EXTRA_CFLAGS=-fprofile-generate   (counts which code runs; build-host.sh PGO_GEN=1)
#   OBJ_NAME=obj-v3-lto EXTRA_CFLAGS="-flto=thin -fprofile-use=<merged.profdata>"   (build-host.sh AVX2_OBJ=obj-v3-lto LTO=1)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
WORK="${1:-$HERE/build}"
WABT_COMMIT=4fdb5de2550cb2816fbeb2c84de5d7b55d469257
WASM="$ROOT/engine/webclient/WebClient.wasm"
JOBS="${JOBS:-$(nproc)}"
mkdir -p "$WORK"

if [ ! -d "$WORK/wabt/.git" ]; then
  git clone -q https://github.com/WebAssembly/wabt "$WORK/wabt"
  git -C "$WORK/wabt" checkout -q "$WABT_COMMIT"
  git -C "$WORK/wabt" submodule update -q --init --depth 1 third_party/simde third_party/picosha2
  git -C "$WORK/wabt" apply "$HERE/wabt-wasm2c.patch"
fi
if [ ! -x "$WORK/wabt-build/wasm2c" ]; then
  cmake -S "$WORK/wabt" -B "$WORK/wabt-build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTS=OFF -DBUILD_LIBWASM=OFF >/dev/null
  ninja -C "$WORK/wabt-build" wasm2c >/dev/null
fi

MARCH="${MARCH:-x86-64-v2}"
OBJ="$WORK/obj"
[ "$MARCH" = x86-64-v2 ] || OBJ="$WORK/obj-${MARCH#x86-64-}"
[ -n "${OBJ_NAME:-}" ] && OBJ="$WORK/$OBJ_NAME"
mkdir -p "$WORK/c" "$OBJ"
if [ ! -f "$WORK/c/rbxclient.h" ] || [ "$WASM" -nt "$WORK/c/rbxclient.h" ]; then
  rm -f "$WORK/c/"*
  "$WORK/wabt-build/wasm2c" --enable-threads --num-outputs=64 -n rbxclient "$WASM" -o "$WORK/c/rbxclient.c"
fi
"$HERE/patch-c.sh" "$WORK/c"  # memory base in a local for the shared memory

TARGET_FLAGS=()
[ -n "${TARGET:-}" ] && TARGET_FLAGS=(--target="$TARGET")
export WABT="$WORK/wabt" HOSTINC="$HERE/host" WORK OBJ MARCH EXTRA_CFLAGS="${EXTRA_CFLAGS:-}"
ls "$WORK/c/"*.c | xargs -P "$JOBS" -I{} sh -c '
  f={}; o="$OBJ/$(basename "$f" .c).o"
  [ -f "$o" ] && [ "$o" -nt "$f" ] && exit 0
  clang '"${TARGET_FLAGS[*]:-}"' -c -O2 -march="$MARCH" $EXTRA_CFLAGS -w -I"$WABT/wasm2c" -I"$WABT/third_party/simde" -include "$HOSTINC/wasm2c-extra.h" "$f" -o "$o" || echo "FAILED $f"'
echo "objects in $OBJ"
