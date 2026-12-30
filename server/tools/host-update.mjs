// Updates of the host PC's program files through the site, so a new version
// does not need the full zip (tools/host-online.mjs, "Host Online.bat").
//
// A release is a manifest { version, published, restart, files: { path: { sha256, size } } } of every program file, signed with
// HMAC-SHA-256 under a key made from the host key ("update:" + key). The site (website/src/host.js /__host/update) stores it and
// the files (R2, by SHA-256) but never has that key, so this PC only installs a release published by someone holding
// cloudflare-host-key.txt (website/tools/publish-update.mjs).
//
// On this PC (root: the folder that holds client/, server/ and website/):
//   stage()  downloads the files whose SHA-256 differs from the file here into server/data/update/ (checked against the manifest's hash)
//   apply()  at the start of Host Online, before any server runs: moves the staged files into place (a running .exe is renamed to
//            .old first, which Windows allows), and records the version in server/data/update/installed.json
// Never touched: the host key, data/, assets/, places/, logs/, and "Host Online.bat" (cmd reads a running .bat as it goes).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";

const PROTECTED = /^(server\/(data|assets|places|logs)|\.git)(\/|$)|^server\/(cloudflare-host-key\.txt|Host Online\.bat)$/i;
export const MAX_FILE = 90 * 1024 * 1024; // the site takes files up to this size

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const signingKey = (hostKey) => createHash("sha256").update(`update:${hostKey}`).digest();
export const sign = (manifestText, hostKey) => createHmac("sha256", signingKey(hostKey)).update(manifestText).digest("hex");

/** A path from a manifest, checked: relative, inside the folder, not one of the protected ones. */
export function safePath(path) {
  if (typeof path !== "string" || !path || path.includes("\\") || path.includes("\0") || isAbsolute(path)) return null;
  const clean = normalize(path).split(sep).join("/");
  if (clean !== path || clean.startsWith("../") || clean === ".." || PROTECTED.test(clean)) return null;
  return clean;
}

/** The manifest the site has, checked against the host key; null when none is published. */
export async function fetchRelease(site, key) {
  const response = await fetch(`${site}/__host/update`, { headers: { "X-Reggie-Key": key }, signal: AbortSignal.timeout(30000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`the site answered HTTP ${response.status}`);
  const { manifest, signature } = await response.json();
  const expected = Buffer.from(sign(manifest, key), "hex");
  const given = Buffer.from(String(signature), "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error("the update's signature is wrong (not published with this PC's host key); ignored");
  const release = JSON.parse(manifest);
  for (const path of Object.keys(release.files ?? {})) if (!safePath(path)) throw new Error(`the update names a file it may not change (${path}); ignored`);
  return release;
}

function updateDir(root) { return join(root, "server", "data", "update"); }
export function installedVersion(root) {
  try { return JSON.parse(readFileSync(join(updateDir(root), "installed.json"), "utf8")).version ?? null; } catch { return null; }
}
function staged(root) {
  try { return JSON.parse(readFileSync(join(updateDir(root), "staged.json"), "utf8")); } catch { return null; }
}

// SHA-256 of the files here, remembered by size and modification time (server/data/update/hashes.json) so a check reads only changed files.
function localHashes(root, paths) {
  const cacheFile = join(updateDir(root), "hashes.json");
  let cache = {};
  try { cache = JSON.parse(readFileSync(cacheFile, "utf8")); } catch {}
  const out = {};
  for (const path of paths) {
    const full = join(root, path);
    let st;
    try { st = statSync(full); } catch { continue; }
    const seen = cache[path];
    if (seen && seen.size === st.size && seen.mtime === st.mtimeMs) { out[path] = seen.sha256; continue; }
    const hash = sha256(readFileSync(full));
    cache[path] = { size: st.size, mtime: st.mtimeMs, sha256: hash };
    out[path] = hash;
  }
  mkdirSync(updateDir(root), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(cache));
  return out;
}

/**
 * Downloads what differs from this PC for the site's release into server/data/update/files/ (nothing is replaced yet).
 * Returns { version, files: [paths], restart } when something is waiting to be installed, else null.
 */
export async function stage(root, site, key, say = () => {}) {
  const release = await fetchRelease(site, key);
  if (!release) return null;
  const ready = staged(root);
  if (ready?.version === release.version) return ready;
  if (installedVersion(root) === release.version) return null;
  const here = localHashes(root, Object.keys(release.files));
  const changed = Object.entries(release.files).filter(([path, e]) => here[path] !== e.sha256);
  const dir = join(updateDir(root), "files");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (!changed.length) {
    writeFileSync(join(updateDir(root), "installed.json"), JSON.stringify({ version: release.version, at: new Date().toISOString() }));
    return null;
  }
  const total = changed.reduce((sum, [, e]) => sum + e.size, 0);
  say(`update ${release.version}: downloading ${changed.length} changed file(s), ${(total / 1e6).toFixed(1)} MB ...`);
  // Eight downloads at a time (a new server's first install fetches every file).
  let next = 0;
  const worker = async () => {
    while (next < changed.length) {
      const [path, e] = changed[next++];
      if (existsSync(join(dir, e.sha256))) continue;
      let bytes = null;
      for (let attempt = 1; attempt <= 4 && !bytes; attempt++) {
        try {
          const response = await fetch(`${site}/__host/update-file/${e.sha256}`, { headers: { "X-Reggie-Key": key }, signal: AbortSignal.timeout(120000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const got = Buffer.from(await response.arrayBuffer());
          if (sha256(got) !== e.sha256) throw new Error("the download doesn't match its hash");
          bytes = got;
        } catch (error) {
          if (attempt === 4) throw new Error(`${path}: ${error.message}`);
          await new Promise((r) => setTimeout(r, attempt * 2000));
        }
      }
      writeFileSync(join(dir, e.sha256), bytes);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const ready2 = { version: release.version, restart: release.restart ?? "when-empty", notes: release.notes ?? "", files: changed.map(([path, e]) => ({ path, sha256: e.sha256, exec: Boolean(e.exec) })) };
  writeFileSync(join(updateDir(root), "staged.json"), JSON.stringify(ready2));
  return ready2;
}

/** Moves a staged update into place. Only while no server runs (the start of Host Online). Returns the paths changed. */
export function apply(root, say = () => {}) {
  // Leftovers of the last update: .old files a running program kept open then (server/data/update/old.json).
  const oldList = join(updateDir(root), "old.json");
  let left = [];
  try { left = JSON.parse(readFileSync(oldList, "utf8")); } catch {}
  left = left.filter((file) => { try { unlinkSync(file); return false; } catch (error) { return error.code !== "ENOENT"; } });
  mkdirSync(updateDir(root), { recursive: true });
  writeFileSync(oldList, JSON.stringify(left));
  const ready = staged(root);
  if (!ready) return [];
  const dir = join(updateDir(root), "files");
  const done = [];
  for (const { path, sha256: hash, exec } of ready.files) {
    const clean = safePath(path);
    const source = join(dir, hash);
    if (!clean || !existsSync(source)) continue;
    const target = join(root, clean);
    mkdirSync(dirname(target), { recursive: true });
    if (existsSync(target)) {
      try { rmSync(`${target}.old`, { force: true }); renameSync(target, `${target}.old`); } catch {}
    }
    writeFileSync(target, readFileSync(source));
    if (exec && process.platform !== "win32") chmodSync(target, 0o755); // programs (the game server, luau-host, rbxcompile)
    // A program still running from the old file (a game server .exe) keeps the .old until the next start.
    try { rmSync(`${target}.old`, { force: true }); } catch { left.push(`${target}.old`); }
    done.push(clean);
  }
  writeFileSync(oldList, JSON.stringify(left));
  writeFileSync(join(updateDir(root), "installed.json"), JSON.stringify({ version: ready.version, at: new Date().toISOString(), files: done.length }));
  rmSync(join(updateDir(root), "staged.json"), { force: true });
  rmSync(dir, { recursive: true, force: true });
  say(`installed update ${ready.version} (${done.length} file(s))${ready.notes ? `: ${ready.notes}` : ""}`);
  return done;
}
