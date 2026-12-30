#!/usr/bin/env bash
# Sends one 0xF1 item per id after the join and prints how the client reacted.
#   tools/item-probe.sh 0x70 0x71 ...
set -u
cd "$(dirname "$0")/.."
for id in "$@"; do
  pkill -f "node server.mjs" 2>/dev/null; sleep 1
  SERVER_SCRIPTS=0 PROBE_ITEM=$id node server.mjs > logs-server.txt 2>&1 &
  sleep 2
  out=logs/item-$id
  node tools/e2e.mjs --url "/?placeId=1818&renderer=webgl" --wait 20 --out "$out" > /dev/null 2>&1
  sleep 4
  r=$(grep -hE "CreatorOutput\] Error while processing packet" "$out/console.txt" 2>/dev/null \
    | sed -E 's/.*Error while processing packet: //; s/ \(packet id: [0-9]+, packet length: [0-9]+, / (/; s/, schema.*/)/' | head -1)
  echo "$id: ${r:-no error}"
done
pkill -f "node server.mjs" 2>/dev/null
