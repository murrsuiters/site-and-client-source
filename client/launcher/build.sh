#!/bin/bash
# Builds the launcher. On any PC with Go and the Wails CLI (go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.2):
#   client/launcher/build.sh            this system's program (Windows: build/bin/ReggiesClient.exe)
#   client/launcher/build.sh windows    a Windows program (works from Linux and macOS too: the Windows build needs no C compiler)
# macOS and Linux programs have to be built on macOS and Linux (they link the system's web view: WebKitGTK 4.0 and GTK 3 on Linux).
set -e
cd "$(dirname "$0")"
export PATH="$PATH:$HOME/go/bin"
target="${1:-}"
args=(-clean -skipbindings -s)
[ "$target" = windows ] && args+=(-platform windows/amd64)
wails build "${args[@]}"
ls -la build/bin
