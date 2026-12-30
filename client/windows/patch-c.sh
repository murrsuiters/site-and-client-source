#!/usr/bin/env bash
# Speeds up wasm2c's output for the client's shared memory (run once on the C files, before compiling).
#
#   client/windows/patch-c.sh <dir with rbxclient-impl.h and rbxclient_*.c>
#
# wasm2c caches the memory's base address in a local variable in every function, but only for unshared memory.
# For shared memory each load and store goes instance -> memory -> data first: three dependent loads before every
# access, which the compiler can't hoist (the accesses are volatile atomics). Our shared memory never moves (one
# reservation with guard pages that grows in place), so the base read once at function entry stays valid:
#   - each function's  uint8_t* const wasm_rt_local_memory_base = NULL;  reads instance->w2c_env_memory->data
#   - the shared load/store/atomic helpers in rbxclient-impl.h address wasm_rt_local_memory_base[addr]
# The accesses keep their volatile atomic semantics.
# Also the TextBox patch at the end. Idempotent.
set -euo pipefail
DIR="$1"
H="$DIR/rbxclient-impl.h"
if ! grep -q "reggie: local memory base for shared memory" "$H"; then
  n=$(grep -c '&mem->data\[addr\]' "$H")
  [ "$n" -eq 11 ] || { echo "patch-c: expected 11 shared accesses in rbxclient-impl.h, found $n (new wabt?)"; exit 1; }
  sed -i 's/&mem->data\[addr\]/\&wasm_rt_local_memory_base[addr]/g' "$H"
  printf '%s\n' "// reggie: local memory base for shared memory (client/windows/patch-c.sh)" >> "$H"
fi
# (only the files still to do, so a second run leaves the others' dates and build-c.sh doesn't recompile them)
{ grep -l 'uint8_t\* const wasm_rt_local_memory_base = NULL;' "$DIR"/rbxclient_*.c || true; } | xargs -r -P "${JOBS:-$(nproc)}" -I{} \
  sed -i 's/uint8_t\* const wasm_rt_local_memory_base = NULL;/uint8_t* const wasm_rt_local_memory_base = instance->w2c_env_memory->data;/' {}
left=$(cat "$DIR"/rbxclient_*.c | grep -c 'wasm_rt_local_memory_base = NULL;' || true)
[ "$left" -eq 0 ] || { echo "patch-c: $left functions still without a memory base"; exit 1; }
# Plain loads and stores. wasm2c makes every ordinary load and store on shared memory a volatile relaxed atomic, and
# each load also feeds an empty asm statement (so a load whose value is unused still traps out of bounds). Both stop
# the C compiler from keeping a loaded value in a register, merging repeated loads, dropping stores that are
# overwritten, or vectorising: it must do every access exactly as written. The client was compiled from C++, where
# an unsynchronised plain access already promises no ordering, and LLVM optimised it as such before it was wasm;
# its real atomics (wasm's atomic loads, stores, read-modify-writes, wait and notify) stay as they are. So the plain
# ones become ordinary memcpy accesses here, and the reads that only checked bounds may go
# (WASM_RT_NONCONFORMING_ALLOW_OOB_READ_ELIMINATION; out-of-bounds accesses that are used still fault in the guard
# pages as before).
if ! grep -q "reggie: plain loads and stores" "$H"; then
  python3 - "$H" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
load = ("    t1 result = atomic_load_explicit((_Atomic volatile t1*)&wasm_rt_local_memory_base[addr],  \\\n"
        "                                     memory_order_relaxed);                   \\\n")
store = ("    atomic_store_explicit((_Atomic volatile t1*)&wasm_rt_local_memory_base[addr], wrapped,    \\\n"
         "                          memory_order_relaxed);                              \\\n")
if s.count(load) != 1 or s.count(store) != 1:
    sys.exit("patch-c: the shared load/store definitions in rbxclient-impl.h are not the expected ones (new wabt?)")
s = s.replace(load, "    t1 result;                                                                \\\n"
                    "    wasm_rt_memcpy(&result, &wasm_rt_local_memory_base[addr], sizeof(t1));    \\\n")
s = s.replace(store, "    wasm_rt_memcpy(&wasm_rt_local_memory_base[addr], &wrapped, sizeof(t1));   \\\n")
s = "#define WASM_RT_NONCONFORMING_ALLOW_OOB_READ_ELIMINATION 1\n" + s
s += "// reggie: plain loads and stores (client/windows/patch-c.sh)\n"
open(p, "w").write(s)
PY
fi

# A focused TextBox's text. In the browser the engine hides it (TextBox byte +2038, set by one small setter from
# the TextBox's OverlayNativeInput) and the page shows an HTML field on top instead. The native player has no
# such field, so the setter is made to always store 0 and the engine draws the typing, caret and selection
# itself. The setter is found by its shape: compare byte +2038 with the new value, store it, redraw.
python3 - "$DIR" <<'PY'
import glob, re, sys
pat = re.compile(r"(void w2c_rbxclient_f\d+\(w2c_rbxclient\* instance, u32 var_p0, u32 var_p1\) \{\n  FUNC_PROLOGUE;\n"
                 r"(?:.*\n){4}  u32 var_i0, var_i1, var_i2;\n)"
                 r"(  var_i0 = var_p0;\n  var_i0 = i32_load8_u_shared_default32\([^\n]*\(var_i0\) \+ 2038u\);\n"
                 r"  var_i1 = var_p1;\n  var_i0 = var_i0 == var_i1;\n)")
mark = "  var_p1 = 0u;  // reggie: the engine draws focused TextBox text (patch-c.sh)\n"
done = found = 0
for f in sorted(glob.glob(sys.argv[1] + "/rbxclient_*.c")):
    s = open(f).read()
    if "2038u" not in s: continue
    if mark in s: done += 1; continue
    s2, n = pat.subn(lambda m: m.group(1) + mark + m.group(2), s)
    if n: open(f, "w").write(s2); found += n
if found + done != 1:
    sys.exit(f"patch-c: expected one TextBox overlay setter, found {found + done} (new client?)")
PY
echo "patch-c: done"
