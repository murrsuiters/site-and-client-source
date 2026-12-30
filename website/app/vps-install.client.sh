#!/bin/bash
# Reggie's Client: installs the game host on a Linux server (Ubuntu 24.04 or Debian 12, x86-64), as root.
# Served by the site at /install/<one-time code> (website/src/host.js); run it with
#   curl -fsSL https://reggies-client.com/install/<code> | sudo bash
# What it does: Node.js 24 into /usr/local, a "reggie" system user, the program files from the site's latest signed release into
# /opt/reggie, the host key (decrypted here with the one-time code), the game saves the last host handed over, and a systemd
# service "reggie" that runs Host Online (server/tools/host-online.mjs) at boot and restarts it if it stops. Nothing is opened to the
# internet: players reach the games through a Cloudflare tunnel, as on the PC. Running it again repairs or updates an install.
set -euo pipefail
SITE="__SITE__"
CODE="__CODE__"
IV="__IV__"
DATA="__DATA__"
DIR=${REGGIE_DIR:-/opt/reggie}
# REGGIE_TEST=1: only the files (no packages, Node.js, swap, user or service), for trying the install out.
TEST=${REGGIE_TEST:-}
say() { printf '\n\033[1;35m== %s\033[0m\n' "$*"; }

[ -n "$TEST" ] || [ "$(id -u)" = 0 ] || { echo "Run it as root: curl -fsSL $SITE/install/$CODE | sudo bash" >&2; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "This needs an x86-64 (amd64) server." >&2; exit 1; }

if [ -z "$TEST" ]; then
say "1/7 System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates xz-utils >/dev/null

say "2/7 Node.js 24"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  SUMS=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt)
  FILE=$(echo "$SUMS" | grep -o 'node-v[0-9.]*-linux-x64.tar.xz' | head -1)
  curl -fsSL "https://nodejs.org/dist/latest-v24.x/$FILE" -o "/tmp/$FILE"
  echo "$SUMS" | grep " $FILE\$" | (cd /tmp && sha256sum -c --quiet -)
  tar -xJf "/tmp/$FILE" -C /usr/local --strip-components=1
  rm -f "/tmp/$FILE"
fi
node --version

say "3/7 Memory: a 4 GB swap file (only if there is no swap)"
if [ "$(swapon --show --noheadings | wc -l)" = 0 ] && [ ! -e /swapfile ]; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap -q /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
free -h | head -2
fi

say "4/7 The host key"
[ -n "$TEST" ] || id reggie >/dev/null 2>&1 || useradd --system --home-dir "$DIR" --shell /usr/sbin/nologin reggie
mkdir -p "$DIR/server/data"
KEY=$(node -e '
  const c = require("node:crypto");
  const [code, iv, data] = process.argv.slice(1);
  const key = c.createHash("sha256").update("install:" + code).digest();
  const sealed = Buffer.from(data, "base64");
  const d = c.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  process.stdout.write(Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]).toString());
' "$CODE" "$IV" "$DATA")
umask 077
printf '%s' "$KEY" > "$DIR/server/cloudflare-host-key.txt"
umask 022

say "5/7 Program files from $SITE (the first time about 350 MB)"
[ -n "$TEST" ] || systemctl stop reggie 2>/dev/null || true
cd "$DIR"
SITE="$SITE" node --input-type=module -e '
  import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
  import { createHash } from "node:crypto";
  const site = process.env.SITE, root = process.cwd();
  const key = readFileSync("server/cloudflare-host-key.txt", "utf8").trim();
  const H = { "X-Reggie-Key": key };
  // The updater itself comes first (its hash from the release, checked); it fetches the rest and checks the signature.
  const r = await fetch(`${site}/__host/update`, { headers: H });
  if (!r.ok) throw new Error(`the site has no release for this key (HTTP ${r.status})`);
  const release = JSON.parse((await r.json()).manifest);
  const entry = release.files["server/tools/host-update.mjs"];
  const bytes = Buffer.from(await (await fetch(`${site}/__host/update-file/${entry.sha256}`, { headers: H })).arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw new Error("server/tools/host-update.mjs: hash mismatch");
  mkdirSync("server/tools", { recursive: true });
  writeFileSync("server/tools/host-update.mjs", bytes);
  const update = await import(`${root}/server/tools/host-update.mjs`);
  await update.stage(root, site, key, console.log);
  update.apply(root, console.log);
'
npm install --omit=dev --no-audit --no-fund --loglevel=error
node client/engine/mirror.mjs

say "6/7 Game saves"
SITE="$SITE" node --input-type=module -e '
  import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
  import { join } from "node:path";
  const key = readFileSync("server/cloudflare-host-key.txt", "utf8").trim();
  const r = await fetch(`${process.env.SITE}/__host/saves`, { headers: { "X-Reggie-Key": key } });
  if (r.status === 404) { console.log("no saves were handed over (a new host: the games start with empty saves)"); process.exit(0); }
  if (!r.ok) throw new Error(`saves: HTTP ${r.status}`);
  const saves = await r.json();
  mkdirSync("server/data/datastores", { recursive: true });
  let n = 0;
  for (const [name, b64] of Object.entries(saves.files ?? {})) {
    if (!/^[\w.() -]+$/.test(name)) continue;
    const file = join("server/data/datastores", name);
    if (existsSync(file)) writeFileSync(`${file}.before-install`, readFileSync(file));
    writeFileSync(file, Buffer.from(b64, "base64"));
    n++;
  }
  console.log(`${n} save file(s) from ${saves.from ?? "the last host"}, ${saves.at}`);
'
[ -n "$TEST" ] || chown -R reggie:reggie "$DIR"
chmod 600 "$DIR/server/cloudflare-host-key.txt"

if [ -n "$TEST" ]; then say "Test install done in $DIR (no service)"; exit 0; fi
say "7/7 The service"
cat > /etc/systemd/system/reggie.service <<UNIT
[Unit]
Description=Reggie's Client game host (Host Online)
After=network-online.target
Wants=network-online.target

[Service]
User=reggie
WorkingDirectory=$DIR
ExecStart=/usr/local/bin/node server/tools/host-online.mjs
Restart=always
RestartSec=5
KillSignal=SIGINT
TimeoutStopSec=90
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
UNIT
cat > /usr/local/bin/reggie <<'CLI'
#!/bin/bash
# reggie <command>: talks to the running host (update, update now, restart, status); "reggie log" shows its output.
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"   # the log and the host's files need root
case "${1:-help}" in
  log|logs) exec journalctl -u reggie -f -n 100 ;;
  start|stop) exec systemctl "$1" reggie ;;
  help) echo "reggie status | update | update now | restart | saves | load saves | log | stop | start"; exit 0 ;;
esac
echo "$*" > /opt/reggie/server/data/command.txt
chown reggie:reggie /opt/reggie/server/data/command.txt 2>/dev/null || true
sleep 3
journalctl -u reggie -n 8 --no-pager -o cat
CLI
chmod 755 /usr/local/bin/reggie
systemctl daemon-reload
systemctl enable -q reggie
systemctl restart reggie

KEYFILE="$DIR/server/cloudflare-host-key.txt" SITE="$SITE" CODE="$CODE" node -e '
  const c = require("node:crypto"), fs = require("node:fs");
  const id = c.createHash("sha256").update("install-id:" + process.env.CODE).digest("hex");
  fetch(process.env.SITE + "/__host/install-done", { method: "POST", headers: { "X-Reggie-Key": fs.readFileSync(process.env.KEYFILE, "utf8").trim(), "Content-Type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => {});
'
say "Done"
echo "The games are starting (about a minute). Follow them with:   reggie log"
echo "Other commands:   reggie status   reggie update   reggie update now   reggie restart"
echo "Close Host Online on your laptop now (type stop in its window): only one PC can host the site at a time."
