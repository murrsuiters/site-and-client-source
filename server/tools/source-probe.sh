#!/usr/bin/env bash
# Runs one headless join per type-47 wire layout and reports how the client reacted.
#   tools/source-probe.sh [mode] [layout...]     e.g. tools/source-probe.sh probe varint u32le
set -u
cd "$(dirname "$0")/.."
mode=${1:-probe}; shift || true
layouts=${*:-varint u32le flag0 flag1}
for layout in $layouts; do
  pkill -f "node server.mjs" 2>/dev/null; sleep 1
  CANARY=1 SCRIPT_SOURCE_FIELD=${FIELD:-source} SCRIPT_SOURCE=$mode SCRIPT_SOURCE_ONLY=Canary SHARED_HASH=${HASH:-md5} node server.mjs > logs-server.txt 2>&1 &
  sleep 2
  out=logs/probe-$mode-$layout-${HASH:-md5}
  node tools/e2e.mjs --url "/?placeId=1818&renderer=webgl&flog=ScriptContext,Output${FLAGS:+&flags=$FLAGS}" --wait 25 --out "$out" > /dev/null 2>&1
  if grep -q "Lost connection\|processing packet" "$out/console.txt"; then result=FAIL; else result=OK; fi
  echo "== $mode/$layout/${HASH:-md5} $result"
  grep -E "Invalid property|processing packet|Lost connection|SOURCE-PROBE|canary|Canary|bytecode|defaultLoadingScreenRemoved" "$out/console.txt" \
    | sed -E 's/2083-[^,]*,[^,]*,[^,]*,//' | grep -v "Bad packet" | cut -c1-220 | head -8
done
pkill -f "node server.mjs" 2>/dev/null
