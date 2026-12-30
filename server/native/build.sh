#!/bin/bash
# Builds the Rust game server (reggie-game) for this Linux PC and for
# Windows x64 (the laptop), cross-compiled with zig as tools/build-windows.sh
# does for the C++ tools. Needs: rustup target add x86_64-pc-windows-gnu,
# pip install ziglang cargo-zigbuild. The Windows build is copied to
# tools/game-server/reggie-game.exe, where Host Online looks for it.
#   native/build.sh            both
#   native/build.sh linux      only this PC's
set -e
cd "$(dirname "$0")"
cargo build --release
ls -la target/release/reggie-game | awk '{print $5, $9}'
# The Linux build for a Linux host (the VPS install, website/app/vps-install.client.sh), next to the Windows one.
mkdir -p ../tools/game-server
cp target/release/reggie-game ../tools/game-server/reggie-game
[ "$1" = linux ] && exit 0
cargo zigbuild --release --target x86_64-pc-windows-gnu
mkdir -p ../tools/game-server
cp target/x86_64-pc-windows-gnu/release/reggie-game.exe ../tools/game-server/
ls -la ../tools/game-server/reggie-game.exe | awk '{print $5, $9}'
