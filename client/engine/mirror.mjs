/*
 * mirror.mjs — puts the Roblox WebClient this server is built for into server/vendor/.
 *
 * The server is pinned to one build (PINNED below): its replication schema,
 * settings snapshot and CoreScript fixes are for that build, so the mirror
 * never follows Roblox's live version. Roblox also deletes old builds from
 * its CDN, so the files come from, in order:
 *
 *   1. this repository: every file is in git except WebClient.wasm, which is
 *      in client/engine/webclient-wasm-parts/ (split under GitHub's 100 MB limit)
 *      and joined back here;
 *   2. the public build archive (github.com/setup-rbxcdn/webclient-archive,
 *      one release zip per build): always downloaded when anything is still
 *      missing or wrong, then the needed files are extracted from it;
 *   3. Roblox's CDN (setup.rbxcdn.com), only for files the archive lacks.
 *
 * Every file is checked against WebClient.fsindex.txt sizes (and the wasm
 * against its sha256), so a re-run repairs a partial or damaged mirror.
 *
 * Env:
 *   RBX_UPLOAD=version-...   mirror another build (unsupported by this server)
 *   MIRROR_ARCHIVE=0         skip the archive (repository, then CDN)
 *   MIRROR_FORCE_ARCHIVE=1   download the archive zip even if nothing is missing
 *
 * Output: client/engine/webclient/* (fsindex paths, leading / stripped),
 * client/engine/stub.js, client/engine/manifest.json. The archive zip is cached in
 * client/engine/.cache/ (gitignored).
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { inflateRawSync } from "node:zlib";

const VENDOR = dirname(fileURLToPath(import.meta.url));
const WC = join(VENDOR, "webclient");
const PARTS = join(VENDOR, "webclient-wasm-parts");
const CACHE = join(VENDOR, ".cache");

const PINNED = {
  upload: "version-1ef59424f70d4932",
  engineVersion: "0.748.0.7481526",
  playBase: "https://play.roblox.com/4cf83f8627d9609709ef5165081e6f27acdfe5d8/assets/webclient",
  archiveZip: "0.748.0.7481526-version-1ef59424f70d4932-2026-11-18T125351.zip",
  archiveSha256: "29262fdcec8fd796fb3dcec25975cbd28929bd9838f1fc076684747bf7e67cd7",
  wasmSize: 102268042,
  wasmSha256: "be370a4446dcfce62635f7e6d271526b15e2099507fb7250b2d3360eacd4a61f"
};
const ARCHIVE_REPO = "setup-rbxcdn/webclient-archive";
const CORE = ["WasmPlayer.js", "WebClient.js", "WebClient.wasm", "WebClient.fsindex.txt", "audio-processor-fast.js"];

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const CONCURRENCY = Number(process.env.MIRROR_CONCURRENCY || 8);

async function get(url, headers = {}) {
  const res = await fetch(url, { headers: { "user-agent": UA, ...headers } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res;
}

async function sizeOf(path) {
  try { return (await stat(path)).size; } catch { return -1; }
}

async function sha256File(path) {
  const hash = createHash("sha256");
  hash.update(await readFile(path));
  return hash.digest("hex");
}

async function download(url, dest, { progress = false } = {}) {
  await mkdir(dirname(dest), { recursive: true });
  const res = await get(url);
  const total = Number(res.headers.get("content-length")) || 0;
  let got = 0, last = 0;
  const body = Readable.fromWeb(res.body);
  if (progress) body.on("data", (chunk) => {
    got += chunk.length;
    if (got - last > 4 * 1048576 || got === total) {
      last = got;
      process.stdout.write(`\r      ${(got / 1048576).toFixed(1)}${total ? ` / ${(total / 1048576).toFixed(1)}` : ""} MB`);
    }
  });
  const tmp = `${dest}.part`;
  await pipeline(body, createWriteStream(tmp));
  if (progress) process.stdout.write("\n");
  await rename(tmp, dest);
}

function parseFsIndex(buf) {
  const HDR = "rbxfsindex 1\n";
  const dec = new TextDecoder();
  if (dec.decode(buf.subarray(0, HDR.length)) !== HDR) throw new Error("WebClient.fsindex.txt: unsupported header");
  let pos = HDR.length;
  let cur = "";
  const entries = [];
  while (pos < buf.length) {
    const t1 = buf.indexOf(9, pos);
    const t2 = t1 < 0 ? -1 : buf.indexOf(9, t1 + 1);
    const nl = t2 < 0 ? -1 : buf.indexOf(10, t2 + 1);
    if (t1 < 0 || t2 < 0 || nl < 0) break;
    const off = Number(dec.decode(buf.subarray(pos, t1)));
    const path = dec.decode(buf.subarray(t1 + 1, t2));
    const size = Number(dec.decode(buf.subarray(t2 + 1, nl)));
    cur = cur.slice(0, off) + path;
    entries.push({ path: cur, size });
    pos = nl + 1;
  }
  return entries;
}

// ---- zip reading (central directory; stored and deflated entries) --------
function readAt(fd, position, length) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, position + done);
    if (!n) throw new Error("zip: unexpected end of file");
    done += n;
  }
  return buf;
}

function zipEntries(fd, fileSize) {
  const tailLength = Math.min(fileSize, 65557);
  const tail = readAt(fd, fileSize - tailLength, tailLength);
  const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("zip: no end of central directory");
  const count = tail.readUInt16LE(eocd + 10);
  const dirSize = tail.readUInt32LE(eocd + 12);
  const dirOffset = tail.readUInt32LE(eocd + 16);
  const dir = readAt(fd, dirOffset, dirSize);
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error("zip: bad central directory");
    const method = dir.readUInt16LE(p + 10);
    const compressed = dir.readUInt32LE(p + 20);
    const size = dir.readUInt32LE(p + 24);
    const nameLength = dir.readUInt16LE(p + 28), extraLength = dir.readUInt16LE(p + 30), commentLength = dir.readUInt16LE(p + 32);
    const local = dir.readUInt32LE(p + 42);
    const name = dir.toString("utf8", p + 46, p + 46 + nameLength);
    if (!name.endsWith("/")) entries.set(name, { method, compressed, size, local });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function zipRead(fd, entry) {
  const header = readAt(fd, entry.local, 30);
  const start = entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  const raw = readAt(fd, start, entry.compressed);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRawSync(raw);
  throw new Error(`zip: compression method ${entry.method} not supported`);
}

// ---- sources --------------------------------------------------------------
async function joinWasmParts(dest) {
  let meta;
  try { meta = JSON.parse(await readFile(join(PARTS, "parts.json"), "utf8")); } catch { return false; }
  if (meta.upload !== upload) return false;
  const chunks = [];
  for (const part of meta.parts) {
    const path = join(PARTS, part.name);
    if (!existsSync(path)) return false;
    chunks.push(await readFile(path));
  }
  const whole = Buffer.concat(chunks);
  if (whole.length !== meta.size || createHash("sha256").update(whole).digest("hex") !== meta.sha256) {
    console.log("      WebClient.wasm parts in the repository do not match parts.json; skipped");
    return false;
  }
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, whole);
  return true;
}

async function archiveZipUrl() {
  const tag = `webclient-${upload}`;
  if (upload === PINNED.upload) {
    return { url: `https://github.com/${ARCHIVE_REPO}/releases/download/${tag}/${PINNED.archiveZip}`, name: PINNED.archiveZip, sha256: PINNED.archiveSha256 };
  }
  const res = await get(`https://api.github.com/repos/${ARCHIVE_REPO}/releases/tags/${tag}`, { accept: "application/vnd.github+json" });
  const asset = (await res.json()).assets?.find((a) => a.name.endsWith(".zip"));
  if (!asset) throw new Error(`no zip in archive release ${tag}`);
  return { url: asset.browser_download_url, name: asset.name, sha256: null };
}

async function fetchArchive() {
  const { url, name, sha256 } = await archiveZipUrl();
  const path = join(CACHE, name);
  if (existsSync(path) && (!sha256 || (await sha256File(path)) === sha256)) {
    console.log(`      cached ${name}`);
    return path;
  }
  console.log(`      downloading ${name}`);
  await download(url, path, { progress: true });
  if (sha256 && (await sha256File(path)) !== sha256) throw new Error(`archive zip checksum mismatch (${name})`);
  return path;
}

// ---- main ---------------------------------------------------------------------
const upload = process.env.RBX_UPLOAD || PINNED.upload;
const engineBase = `https://setup.rbxcdn.com/webclient/${upload}-RobloxWebClient`;

async function main() {
  await mkdir(WC, { recursive: true });
  if (upload !== PINNED.upload) console.log(`warning: ${upload} is not the build this server supports (${PINNED.upload})`);
  console.log(`[1/4] build ${upload}`);

  console.log("[2/4] WebClient.wasm from the repository");
  const wasm = join(WC, "WebClient.wasm");
  if (upload === PINNED.upload && (await sizeOf(wasm)) === PINNED.wasmSize && (await sha256File(wasm)) === PINNED.wasmSha256) {
    console.log("      present");
  } else if (await joinWasmParts(wasm)) {
    console.log("      joined from client/engine/webclient-wasm-parts");
  } else {
    console.log("      not available here");
  }

  // What is still missing or the wrong size.
  const missing = async () => {
    const out = [];
    for (const name of CORE) if ((await sizeOf(join(WC, name))) <= 0) out.push({ path: `/${name}`, size: null });
    if ((await sizeOf(join(WC, "WebClient.fsindex.txt"))) > 0) {
      const entries = parseFsIndex(new Uint8Array(await readFile(join(WC, "WebClient.fsindex.txt"))));
      for (const e of entries) if ((await sizeOf(join(WC, e.path.replace(/^\/+/, "")))) !== e.size) out.push(e);
      return { out, entries };
    }
    return { out, entries: null };
  };

  console.log("[3/4] archive (github.com/" + ARCHIVE_REPO + ")");
  let { out: todo } = await missing();
  if (process.env.MIRROR_ARCHIVE === "0") {
    console.log("      skipped (MIRROR_ARCHIVE=0)");
  } else if (!todo.length && process.env.MIRROR_FORCE_ARCHIVE !== "1") {
    console.log("      nothing missing");
  } else {
    try {
      const zipPath = await fetchArchive();
      const fd = openSync(zipPath, "r");
      try {
        const entries = zipEntries(fd, statSync(zipPath).size);
        const prefix = `${upload}/`;
        let written = 0;
        // Core files first (the fsindex decides the rest), then every content file.
        for (const name of CORE) {
          const entry = entries.get(prefix + name);
          if (entry && (await sizeOf(join(WC, name))) !== entry.size) { await writeFile(join(WC, name), zipRead(fd, entry)); written++; }
        }
        ({ out: todo } = await missing());
        for (const e of todo) {
          const entry = entries.get(prefix + e.path.replace(/^\/+/, ""));
          if (!entry) continue;
          const dest = join(WC, e.path.replace(/^\/+/, ""));
          await mkdir(dirname(dest), { recursive: true });
          await writeFile(dest, zipRead(fd, entry));
          written++;
        }
        console.log(`      extracted ${written} files`);
      } finally {
        closeSync(fd);
      }
    } catch (err) {
      console.log(`      archive unavailable: ${err.message}`);
    }
  }

  console.log("[4/4] Roblox CDN for anything still missing");
  ({ out: todo } = await missing());
  for (const name of ["WasmLoader.js", "stub.js"]) {
    if ((await sizeOf(join(WC, name))) <= 0) todo.push({ path: `/${name}`, size: null, play: true });
  }
  let failed = 0, index = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, async () => {
    while (index < todo.length) {
      const e = todo[index++];
      const url = e.play ? `${PINNED.playBase}${e.path}` : `${engineBase}${e.path}`;
      try { await download(url, join(WC, e.path.replace(/^\/+/, ""))); }
      catch (err) { failed++; console.error(`      [fail] ${e.path}: ${err.message}`); }
    }
  }));
  console.log(todo.length ? `      ${todo.length - failed} downloaded, ${failed} failed` : "      nothing missing");
  if ((await sizeOf(join(VENDOR, "stub.js"))) <= 0 && (await sizeOf(join(WC, "stub.js"))) > 0) {
    await writeFile(join(VENDOR, "stub.js"), await readFile(join(WC, "stub.js")));
  }

  const { out: left, entries } = await missing();
  const totalBytes = (entries ?? []).reduce((s, e) => s + e.size, 0);
  const manifest = {
    mirroredAt: new Date().toISOString(),
    upload,
    engineBase,
    playBase: PINNED.playBase,
    files: (entries?.length ?? 0) + 7,
    bytes: totalBytes
  };
  await writeFile(join(VENDOR, "manifest.json"), JSON.stringify(manifest, null, 2));
  if (left.length) {
    console.error(`\nmirror incomplete: ${left.length} files still missing (first: ${left[0].path})`);
    process.exit(1);
  }
  console.log(`\ndone. ${upload}, ${entries.length} content files (${(totalBytes / 1048576).toFixed(1)} MB) in client/engine/`);
}

main().catch((err) => {
  console.error("\nmirror failed:", err.message);
  process.exit(1);
});
