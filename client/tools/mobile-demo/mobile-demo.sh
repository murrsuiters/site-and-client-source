#!/bin/bash
# mobile-demo.sh <label> <seconds> [place]: the local server (Rust game server), a phone-sized Chromium in a 2 GB memory cgroup, a video of its screen.
R="$(cd "$(dirname "$0")/../../.." && pwd)"; S=${S:-/tmp/mobile-demo}
D=$S/mobile/$1; mkdir -p $D; SECS=$2; PLACE=${3:-1}
W=${PHONE_W:-916}; H=${PHONE_H:-412}
G=/sys/fs/cgroup/memory/mobile2g
echo 17179869184 > $G/memory.memsw.limit_in_bytes 2>/dev/null; echo $((${MEM_MB:-2048}*1024*1024)) > $G/memory.limit_in_bytes; echo 0 > $G/memory.max_usage_in_bytes; echo 0 > $G/memory.failcnt
pkill -f "server.mjs" 2>/dev/null; pkill -f reggie-game 2>/dev/null; pkill Xvfb 2>/dev/null; pkill -9 -f chrome 2>/dev/null; sleep 1
cd "$R/server"
RUST_PLACES=1 GAME_PROCESSES=1 JOIN_DUMP=0 PORT=8083 GAME_PORT=53643 node --max-old-space-size=8000 server.mjs > $D/server.log 2>&1 &
SERVER=$!
for i in $(seq 1 120); do curl -s -o /dev/null localhost:8083/ && break; sleep 1; done
Xvfb :77 -screen 0 ${W}x$((H+88))x24 >/dev/null 2>&1 &
XVFB=$!; sleep 2
export DISPLAY=:77
ffmpeg -v error -y -f x11grab -framerate 12 -video_size ${W}x$((H+88)) -i :77 -vf crop=${W}:${H}:0:88 -c:v libx264 -preset veryfast -crf 26 -pix_fmt yuv420p $D/phone.mp4 &
FF=$!
( while sleep 10; do echo "$(date +%T) cgroup $(( $(cat $G/memory.usage_in_bytes) / 1048576 )) MB | $(ps -eo rss,args --sort=-rss | grep "[c]hrome" | head -4 | awk '{t="browser"; for(i=2;i<=NF;i++) if ($i ~ /^--type=/) {t=substr($i,8)}; printf "%s %d MB; ", t, $1/1024}')"; done > $D/mem.txt ) &
SAMPLER=$!
( echo $BASHPID > $G/cgroup.procs; exec node "$R/client/tools/mobile-demo/mobile-demo.cjs" "http://localhost:8083/play/$PLACE$QS" $D $SECS ) > $D/driver.out 2>&1
kill $SAMPLER 2>/dev/null; kill -INT $FF; sleep 2
echo "peak memory of the browser (cgroup): $(( $(cat $G/memory.max_usage_in_bytes) / 1048576 )) MB; limit hits: $(cat $G/memory.failcnt)"
kill $SERVER $XVFB 2>/dev/null; sleep 1; pkill -f reggie-game; pkill -9 -f "server.mjs" 2>/dev/null
cat $D/driver.out | tail -12
