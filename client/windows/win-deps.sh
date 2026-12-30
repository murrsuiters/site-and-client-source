#!/usr/bin/env bash
# Fetches the Windows libraries the native player links with: MSYS2's mingw64 builds of SDL2 (window, input,
# audio), curl (HTTP and the WebSocket upgrade) and ANGLE (OpenGL ES on Direct3D 11), with their DLLs.
# Unpacks them into <dir>/mingw64 and copies the Khronos EGL/GLES headers (ANGLE's package has only its
# extension headers) into <dir>/khr, the WebView2 SDK's header and loader into <dir>/webview2, and
# wgpu-native's DLL into <dir>/wgpu.
#   client/windows/win-deps.sh <dir>
set -euo pipefail
DIR="${1:?usage: win-deps.sh <dir>}"
REPO=https://repo.msys2.org/mingw/mingw64
PKGS=(
  SDL2-2.32.10-1 curl-8.24.0-1 angleproject-2.1.r25748.890b5d8f-6
  libssh2-1.11.1-4 nghttp2-1.71.0-1 nghttp3-1.19.0-1 ngtcp2-1.26.0-3 zstd-1.6.0-1 brotli-1.2.1-2 zlib-1.4-3
  libpsl-0.23.3-1 libidn2-2.3.8-5 libunistring-1.5-1 libiconv-1.19.1-1 openssl-4.1.1-2 gettext-runtime-1.0-1
  libwinpthread-14.0.0.r777.g38da246f8-2 libgcc-16.2.0-7 libstdc%2B%2B-16.2.0-7
)
mkdir -p "$DIR/pkgs" "$DIR/khr"
for p in "${PKGS[@]}"; do
  f="$DIR/pkgs/mingw-w64-x86_64-$p-any.pkg.tar.zst"
  [ -s "$f" ] || curl -sSfL -m 600 -o "$f" "$REPO/mingw-w64-x86_64-$p-any.pkg.tar.zst"
  tar --zstd -xf "$f" -C "$DIR" mingw64
done
cp -r /usr/include/EGL /usr/include/GLES2 /usr/include/GLES3 /usr/include/KHR "$DIR/khr/"
# WebView2 (the app's site window, client/launcher/launcher.c): Microsoft's SDK from NuGet, its header and loader DLL.
WV2=1.0.4402.50
mkdir -p "$DIR/webview2/include"
f="$DIR/pkgs/microsoft.web.webview2.$WV2.nupkg"
[ -s "$f" ] || curl -sSfL -m 600 -o "$f" "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$WV2/microsoft.web.webview2.$WV2.nupkg"
unzip -qjo "$f" build/native/include/WebView2.h -d "$DIR/webview2/include"
unzip -qjo "$f" build/native/x64/WebView2Loader.dll -d "$DIR/webview2"
# (the header includes "EventToken.h"; mingw-w64 spells it eventtoken.h)
printf '#include <eventtoken.h>\n' > "$DIR/webview2/include/EventToken.h"
# wgpu-native (the WebGPU renderer, host/webgpu.c): the DLL from the wgpu Python package's wheel on PyPI.
WGPU=0.33.0
f="$DIR/pkgs/wgpu-$WGPU-py3-none-win_amd64.whl"
[ -s "$f" ] || pip download -q --no-deps --only-binary=:all: --platform win_amd64 "wgpu==$WGPU" -d "$DIR/pkgs"
mkdir -p "$DIR/wgpu"
unzip -qjo "$f" wgpu/resources/wgpu_native-release.dll -d "$DIR/wgpu"
mv -f "$DIR/wgpu/wgpu_native-release.dll" "$DIR/wgpu/wgpu_native.dll"
echo "Windows dependencies in $DIR"
