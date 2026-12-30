#!/usr/bin/env bash
# Spawns the character in the air with a canary that prints the root part's
# height at 0 s and 3 s, once per NetworkOwnerV3 value. "none" leaves it unset.
#   tools/owner-probe.sh none 1 0 2
set -u
cd "$(dirname "$0")/.."
for owner in "$@"; do
  pkill -f "node server.mjs" 2>/dev/null; sleep 1
  env CANARY=1 CANARY_FILE=tools/canaries/fall.luau SCRIPT_SOURCE=compiled SCRIPT_SOURCE_ONLY=Canary \
    BYTECODE_DEBUG=0 DROP_HEIGHT=${DROP_HEIGHT:-8} $([ "$owner" != none ] && echo CHARACTER_OWNER=$owner) \
    node server.mjs > logs-server.txt 2>&1 &
  sleep 2
  out=logs/owner-$owner
  node tools/e2e.mjs --url "/?placeId=1818&renderer=webgl&flog=ScriptContext,Output" --wait 30 --out "$out" > /dev/null 2>&1
  sleep 1
  heights=$(grep -oE "CreatorOutput\] f[03] [-0-9.e]+" "$out/console.txt" | sed 's/CreatorOutput\] //' | tr '\n' ' ')
  errors=$(grep -E "Error: |Lost connection" "$out/console.txt" | sed -E 's/.*(Error: |Warning \[FLog::Network\] )//' | head -2 | tr '\n' ' ')
  dgrams=$(grep -c "rna datagram" logs-server.txt)
  echo "owner=$owner heights: ${heights:-none} datagrams-from-client=$dgrams ${errors}"
done
pkill -f "node server.mjs" 2>/dev/null
