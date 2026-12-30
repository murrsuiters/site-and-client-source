#!/usr/bin/env bash
# Builds tools/luau-host/luau-host against the same Luau checkout as rbxcompile
# (see tools/rbxcompile/build.sh); also needs the Luau.VM target built:
#   cmake --build $LUAU/build --target Luau.VM Luau.Compiler -j4
#   LUAU=$LUAU tools/luau-host/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
LUAU=${LUAU:?set LUAU to the luau checkout}
g++ -std=c++17 -O2 -I"$LUAU/VM/include" -I"$LUAU/Compiler/include" -I"$LUAU/Ast/include" -I"$LUAU/Common/include" \
  "$here/luau-host.cpp" "$LUAU/build/libLuau.Compiler.a" "$LUAU/build/libLuau.Bytecode.a" \
  "$LUAU/build/libLuau.Ast.a" "$LUAU/build/libLuau.VM.a" "$LUAU/build/libLuau.Common.a" -o "$here/luau-host"
echo "built $here/luau-host"
