#!/usr/bin/env bash
# Builds compiler-rt's profile library for Windows (libclang_rt.profile-x86_64.a), which the profiling player
# (build-host.sh PGO_GEN=1) links; Ubuntu's clang has no Windows copy of it.
#   client/windows/build-profrt.sh <work-dir>      → <work-dir>/profrt-win/libclang_rt.profile-x86_64.a
set -euo pipefail
WORK="${1:?work dir}"
VER="llvmorg-$(clang --version | sed -n 's/.*clang version \([0-9.]*\).*/\1/p' | head -1)"
SRC="$WORK/llvm-rt"
if [ ! -d "$SRC/compiler-rt/lib/profile" ]; then
  git clone -q --depth 1 --branch "$VER" --filter=blob:none --sparse https://github.com/llvm/llvm-project "$SRC"
  git -C "$SRC" sparse-checkout set compiler-rt/lib/profile compiler-rt/include/profile
fi
P="$SRC/compiler-rt/lib/profile" O="$WORK/profrt-win"
mkdir -p "$O"
for f in InstrProfiling InstrProfilingBuffer InstrProfilingFile InstrProfilingInternal InstrProfilingMerge \
  InstrProfilingMergeFile InstrProfilingNameVar InstrProfilingPlatformWindows InstrProfilingUtil InstrProfilingValue \
  InstrProfilingVersionVar InstrProfilingWriter WindowsMMap GCDAProfiling; do
  clang --target=x86_64-w64-mingw32 -O2 -w -c -I"$SRC/compiler-rt/include" -DCOMPILER_RT_HAS_ATOMICS=1 "$P/$f.c" -o "$O/$f.o"
done
clang++ --target=x86_64-w64-mingw32 -O2 -w -c -fno-exceptions -fno-rtti -I"$SRC/compiler-rt/include" \
  "$P/InstrProfilingRuntime.cpp" -o "$O/InstrProfilingRuntime.o"
rm -f "$O/libclang_rt.profile-x86_64.a"
llvm-ar rcs "$O/libclang_rt.profile-x86_64.a" "$O"/*.o
echo "$O/libclang_rt.profile-x86_64.a"
