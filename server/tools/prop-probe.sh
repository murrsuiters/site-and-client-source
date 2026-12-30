#!/usr/bin/env bash
# Sends PROBE_HEX payloads (after 0xF1) 3 s after the join, with a canary that
# prints Lighting.Brightness at 0 s and 7 s.   tools/prop-probe.sh <hex> ...
set -u
cd "$(dirname "$0")/.."
for hex in "$@"; do
  pkill -f "node server.mjs" 2>/dev/null; sleep 1
  SERVER_SCRIPTS=0 CANARY=1 CANARY_FILE=${CANARY_FILE:-tools/canaries/brightness.luau} SCRIPT_SOURCE=compiled SCRIPT_SOURCE_ONLY=Canary \
    BYTECODE_DEBUG=0 PROBE_DELAY=500 PROBE_HEX=$hex node server.mjs > logs-server.txt 2>&1 &
  sleep 2
  out=logs/prop-$hex
  node tools/e2e.mjs --url "/?placeId=1818&renderer=webgl&flog=${FLOGS:-Output}" --wait 25 --linger ${LINGER:-8} --out "$out" > /dev/null 2>&1
  sleep 6
  b=$(grep -oE "CreatorOutput\] [a-z][0-9] .*" "$out/console.txt" | sed 's/CreatorOutput\] //' | tr '\n' ' ')
  e=$(grep -hE "CreatorOutput\] Error while processing packet" "$out/console.txt" | sed -E 's/.*packet: //; s/ \(packet id: [0-9]+, packet length: [0-9]+, / (/; s/, schema.*/)/' | head -1)
  echo "$hex => ${b:-no prints} ${e}"
done
pkill -f "node server.mjs" 2>/dev/null
