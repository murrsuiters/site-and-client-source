#!/bin/bash
# Cross-compiles rbxcompile.exe and luau-host.exe (Windows x64) with zig
# (pip install ziglang), plus Linux builds from the same checkout to compare
# (rbxcompile output must match the committed Linux build byte for byte).
#   LUAU=<checkout> tools/build-windows.sh  then copy the .exe files into place
set -e
L=${LUAU:?set LUAU to a luau-lang/luau checkout with tools/rbxcompile/luau-opcode-encoding.patch applied}
R="$(cd "$(dirname "$0")/.." && pwd)"
OUT=${OUT:-$R/tools/winbuild}
mkdir -p $OUT
INC="-I$L/VM/include -I$L/Compiler/include -I$L/Ast/include -I$L/Common/include -I$L/Bytecode/include"
SRC_COMPILER="$(ls $L/Compiler/src/*.cpp $L/Ast/src/*.cpp $L/Bytecode/src/*.cpp $L/Common/src/*.cpp 2>/dev/null | tr '\n' ' ')"
SRC_VM="$(ls $L/VM/src/*.cpp | tr '\n' ' ')"
ZIG="python3 -m ziglang"
$ZIG c++ -target x86_64-windows-gnu -std=c++17 -O2 $INC $R/tools/rbxcompile/rbxcompile.cpp $SRC_COMPILER -o $OUT/rbxcompile.exe
$ZIG c++ -target x86_64-windows-gnu -std=c++17 -O2 $INC $R/tools/luau-host/luau-host.cpp $SRC_COMPILER $SRC_VM -o $OUT/luau-host.exe
$ZIG c++ -target x86_64-linux-gnu -std=c++17 -O2 $INC $R/tools/rbxcompile/rbxcompile.cpp $SRC_COMPILER -o $OUT/rbxcompile-linux
$ZIG c++ -target x86_64-linux-gnu -std=c++17 -O2 $INC -DLUAU_HOST_THREAD_INPUT $R/tools/luau-host/luau-host.cpp $SRC_COMPILER $SRC_VM -o $OUT/luau-host-linux-threaded
ls -la $OUT | awk '{print $5, $9}'
