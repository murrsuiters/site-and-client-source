#!/usr/bin/env bash
# Builds tools/rbxcompile/rbxcompile against a luau-lang/luau checkout.
#   git clone --depth 1 https://github.com/luau-lang/luau.git $LUAU
#   (cd $LUAU && git apply <repo>/tools/rbxcompile/luau-opcode-encoding.patch)
#   cmake -S $LUAU -B $LUAU/build -DCMAKE_BUILD_TYPE=Release -DLUAU_BUILD_TESTS=OFF
#   cmake --build $LUAU/build --target Luau.Compiler -j4
#   LUAU=$LUAU tools/rbxcompile/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
LUAU=${LUAU:?set LUAU to the patched luau checkout}
g++ -std=c++17 -O2 -I"$LUAU/Compiler/include" -I"$LUAU/Ast/include" -I"$LUAU/Common/include" -I"$LUAU/Bytecode/include" \
  "$here/rbxcompile.cpp" "$LUAU/build/libLuau.Compiler.a" "$LUAU/build/libLuau.Bytecode.a" \
  "$LUAU/build/libLuau.Ast.a" "$LUAU/build/libLuau.Common.a" -o "$here/rbxcompile"
echo "built $here/rbxcompile"
