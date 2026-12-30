#!/usr/bin/env bash
# Builds client/web/lite/luau.wasm: Luau's virtual machine (the version of the
# engine, 0.748, from the luau0-src crate) with clang for wasm32-wasi.
# Needs clang 18, wasm-ld and the Ubuntu packages wasi-libc,
# libc++-18-dev-wasm32, libc++abi-18-dev-wasm32, libclang-rt-18-dev-wasm32,
# installed or unpacked (dpkg -x) into $SYS.
#   LUAU=<luau source> SYS=<root of the unpacked packages, default /> client/experimental/luau/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${LUAU:?the luau source folder}"
SYS="${SYS:-}"
OUT="${OUT:-$(mktemp -d)}"
mkdir -p "$OUT/VM"
cp -r "$LUAU/VM/src" "$OUT/VM/"
# The opcodes arrive multiplied by 227 (script-codec.mjs); 203 undoes it.
python3 - "$OUT/VM/src/lvmload.cpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = "    p->codeentry = p->code;\n"
assert s.count(a) == 1, "lvmload.cpp has changed"
s = s.replace(a, """        for (int j = 0; j < p->sizecode;)
        {
            uint32_t op = ((p->code[j] & 0xff) * 203) & 0xff;
            p->code[j] = (p->code[j] & ~0xffu) | op;
            j += Luau::getOpLength(LuauOpcode(op));
        }

""" + a)
s = s.replace('#include "lvm.h"\n', '#include "lvm.h"\n#include "Luau/BytecodeUtils.h"\n', 1)
open(p, "w").write(s)

# Tables whose metatable carries the mark (safeenv, host.cpp wire()) are Roblox's own types: userdata to type(), named by __type to typeof().
def patch(name, old, new):
    p = sys.argv[1].replace("lvmload.cpp", name); s = open(p).read()
    assert s.count(old) == 1, name + " has changed"
    open(p, "w").write(s.replace(old, new))
patch("ltm.cpp", "    // Tagged lightuserdata can be named using lua_setlightuserdataname\n    if (ttislightuserdata(o))", """    if (ttistable(o) && hvalue(o)->metatable && hvalue(o)->metatable->safeenv)
    {
        const TValue* type = luaH_getstr(hvalue(o)->metatable, L->global->tmname[TM_TYPE]);
        if (ttisstring(type))
            return tsvalue(type);
    }

    if (ttislightuserdata(o))""")
patch("lbuiltins.cpp", "        int tt = ttype(arg0);\n        TString* ttname = L->global->ttname[tt];\n\n        setsvalue(L, res, ttname);", """        int tt = ttype(arg0);
        if (tt == LUA_TTABLE && hvalue(arg0)->metatable && hvalue(arg0)->metatable->safeenv)
            tt = LUA_TUSERDATA;
        TString* ttname = L->global->ttname[tt];

        setsvalue(L, res, ttname);""")
patch("lbaselib.cpp", "    lua_pushstring(L, lua_typename(L, lua_type(L, 1)));\n    return 1;", """    int tt = lua_type(L, 1);
    if (tt == LUA_TTABLE && lua_getmetatable(L, 1))
    {
        if (hvalue(L->top - 1)->safeenv)
            tt = LUA_TUSERDATA;
        lua_pop(L, 1);
    }
    lua_pushstring(L, lua_typename(L, tt));
    return 1;""")
PY
flags=(--target=wasm32-wasi -O2 -ffunction-sections -fdata-sections -fvisibility=hidden -DLUA_USE_LONGJMP=1 -DNDEBUG
  -mexception-handling -mllvm -wasm-enable-sjlj -I"$here")
c=(-isystem "$SYS/usr/include/wasm32-wasi") # after the C++ headers, which wrap these
cxx=(-std=c++17 -fno-exceptions -fno-rtti -nostdinc++ -isystem "$SYS/usr/lib/llvm-18/include/wasm32-wasi/c++/v1" -I"$LUAU/VM/include" -I"$LUAU/Common/include" -I"$OUT/VM/src")
pids=()
for f in "$OUT"/VM/src/*.cpp "$here/host.cpp"; do clang++-18 "${flags[@]}" "${cxx[@]}" "${c[@]}" -c "$f" -o "$OUT/$(basename "$f").o" & pids+=($!); [ ${#pids[@]} -ge 4 ] && { wait "${pids[0]}"; pids=("${pids[@]:1}"); }; done
for p in "${pids[@]}"; do wait "$p"; done
clang-18 "${flags[@]}" "${c[@]}" -c "$here/setjmp.c" -o "$OUT/setjmp.o"
lib="$SYS/usr/lib/wasm32-wasi"
wasm-ld --no-entry --gc-sections --strip-all --export=_initialize -z stack-size=1048576 -o "$here/../../public/lite/luau.wasm" "$lib/crt1-reactor.o" "$OUT"/*.o -L"$lib" -lc++ -lc++abi -lc \
  "$SYS/usr/lib/llvm-18/lib/clang/18/lib/wasi/libclang_rt.builtins-wasm32.a"
ls -l "$here/../../public/lite/luau.wasm"
