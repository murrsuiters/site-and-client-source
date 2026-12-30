// Puts the files a game server reads (what GET /__host/index lists: union
// geometry, models, clothing, accessories) into a few big parts on the
// site, so a host's first run downloads 3 files instead of 1,400.
//
//   node website/tools/server-pack.mjs
//
// Needs the files in assets/ on this PC (they are what the site has) and
// cloudflare-host-key.txt. Run it again after many new items were added;
// files that came later still arrive one by one.
//
// Pack: "RPK1", u32 manifest length, manifest JSON
//   { blobs: [{ hash, size }], ids: { assetId: { hash, assetTypeId, size } } },
// then the blobs one after another in that order; cut into parts of at
// most PART_BYTES (16 MB).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Small parts: a download that has to start again costs little.
const PART_BYTES = 16 * 1024 * 1024;
const site = (process.env.PUBLIC_ORIGIN || JSON.parse(readFileSync(join(ROOT, "website", "site.json"), "utf8")).url).replace(/\/+$/, "");
const key = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "server", "cloudflare-host-key.txt"), "utf8").trim();

const listed = await (await fetch(`${site}/__host/index`, { headers: { "X-Reggie-Key": key } })).json();
const ids = {}, blobs = [], seen = new Set(), data = [];
let missing = 0;
for (const [id, e] of Object.entries(listed.ids ?? {})) {
  const file = join(ROOT, "server", "assets", "blobs", e.hash);
  if (!existsSync(file)) { missing++; continue; }
  ids[id] = { hash: e.hash, assetTypeId: e.assetTypeId, size: e.size };
  if (seen.has(e.hash)) continue;
  seen.add(e.hash);
  const bytes = readFileSync(file);
  blobs.push({ hash: e.hash, size: bytes.length });
  data.push(bytes);
}
const manifest = Buffer.from(JSON.stringify({ blobs, ids }));
const head = Buffer.alloc(8);
head.write("RPK1", 0, "latin1");
head.writeUInt32LE(manifest.length, 4);
const pack = Buffer.concat([head, manifest, ...data]);
console.log(`${Object.keys(ids).length} files (${blobs.length} different), ${(pack.length / 1e6).toFixed(0)} MB${missing ? `; ${missing} listed files are not on this PC and stay out` : ""}`);

const parts = [];
for (let at = 0; at < pack.length; at += PART_BYTES) {
  const part = pack.subarray(at, Math.min(pack.length, at + PART_BYTES));
  const hash = createHash("sha256").update(part).digest("hex").slice(0, 32);
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${site}/__host/blob/${hash}`, { method: "PUT", headers: { "X-Reggie-Key": key, "Content-Type": "application/octet-stream" }, body: part, signal: AbortSignal.timeout(600_000) }).catch((error) => ({ ok: false, status: error.message }));
    if (response.ok) break;
    if (attempt >= 3) throw new Error(`part ${parts.length + 1}: ${response.status}`);
  }
  parts.push({ hash, size: part.length });
  console.log(`part ${parts.length}: ${(part.length / 1e6).toFixed(0)} MB sent`);
}
const response = await fetch(`${site}/__host/pack`, { method: "POST", headers: { "X-Reggie-Key": key, "Content-Type": "application/json" },
  body: JSON.stringify({ parts, files: Object.keys(ids).length, bytes: pack.length }) });
console.log(response.ok ? `the site's pack is now these ${parts.length} parts` : `the site refused the pack: ${response.status} ${await response.text()}`);
