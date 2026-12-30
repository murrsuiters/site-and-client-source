#!/usr/bin/env bash
# Builds server.wasm and compiler.wasm. Same needs as client/experimental/luau/build.sh:
#   LUAU=<luau source> SYS=<root of the unpacked packages> client/experimental/offline/luau/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; lite="$here/../../luau"
: "${LUAU:?the luau source folder}"
SYS="${SYS:-}"; OUT="${OUT:-$(mktemp -d)}"
mkdir -p "$OUT/s" "$OUT/c"
cp "$LUAU/Bytecode/src/BytecodeBuilder.cpp" "$OUT/BytecodeBuilder.cpp"
python3 - "$OUT/BytecodeBuilder.cpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = "    for (uint32_t insn : insns)\n        writeInt(ss, insn);\n"
assert s.count(a) == 1, "BytecodeBuilder.cpp has changed"
s = s.replace(a, """    for (size_t i = 0; i < insns.size();)
    {
        uint8_t op = LUAU_INSN_OP(insns[i]);
        int length = getOpLength(LuauOpcode(op));
        for (int k = 0; k < length; ++k)
            writeInt(ss, k == 0 && ::gRbxEncodeOpcodes ? (insns[i + k] & ~0xffu) | uint8_t(op * 227) : insns[i + k]);
        i += length;
    }
""")
s = s.replace("namespace Luau\n{", "bool gRbxEncodeOpcodes = false;\nnamespace Luau\n{", 1)
open(p, "w").write(s)
PY
base=(--target=wasm32-wasi -O2 -ffunction-sections -fdata-sections -fvisibility=hidden -DNDEBUG)
inc=(-nostdinc++ -isystem "$SYS/usr/lib/llvm-18/include/wasm32-wasi/c++/v1" -I"$LUAU/VM/include" -I"$LUAU/VM/src" -I"$LUAU/Common/include" -I"$LUAU/Compiler/include" -I"$LUAU/Compiler/src" -I"$LUAU/Bytecode/include" -I"$LUAU/Ast/include")
c=(-isystem "$SYS/usr/include/wasm32-wasi")
sj=(-DLUA_USE_LONGJMP=1 -mexception-handling -mllvm -wasm-enable-sjlj -I"$lite")
run() { printf '%s\0' "$@" | xargs -0 -P4 -I{} bash -c "$CMD"; }
q() { printf '%q ' "$@"; }
CMD="clang++-18 $(q "${base[@]}" "${sj[@]}" -std=c++17 -fno-exceptions -fno-rtti "${inc[@]}" "${c[@]}") -c {} -o $OUT/s/\$(basename {}).o" run "$LUAU"/VM/src/*.cpp "$here/server.cpp"
clang-18 "${base[@]}" "${sj[@]}" "${c[@]}" -c "$lite/setjmp.c" -o "$OUT/s/setjmp.o"
CMD="clang++-18 $(q "${base[@]}" -std=c++17 -fignore-exceptions "${inc[@]}" "${c[@]}") -c {} -o $OUT/c/\$(basename {}).o" run "$LUAU"/Ast/src/*.cpp "$LUAU"/Compiler/src/*.cpp $(ls "$LUAU"/Bytecode/src/*.cpp | grep -v BytecodeBuilder.cpp) $(ls "$LUAU"/Common/src/*.cpp 2>/dev/null) "$OUT/BytecodeBuilder.cpp" "$here/compiler.cpp"
lib="$SYS/usr/lib/wasm32-wasi"; rt="$SYS/usr/lib/llvm-18/lib/clang/18/lib/wasi/libclang_rt.builtins-wasm32.a"
for m in s:server c:compiler; do
  wasm-ld --no-entry --gc-sections --strip-all --export=_initialize -z stack-size=1048576 -o "$here/${m#*:}.wasm" "$lib/crt1-reactor.o" "$OUT/${m%%:*}"/*.o -L"$lib" -lc++ -lc++abi -lc "$rt"
done
ls -l "$here"/*.wasm
