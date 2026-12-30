// Sends the ETC2 representations made by etc2-reps.mjs to the public site (rows in asset_reps, files in R2).
//
//   node tools/assets/etc2-upload.mjs --ids-file <file of "assetId type" lines> --site https://reggies-client.com --key-file cloudflare-host-key.txt [--dry]
//
// Only the listed ids' ETC2 representations are sent (index.ids is NOT sent, so the site does not take over this machine's other
// assets); a file is sent only when R2 lacks it (POST /__host/assets answers which).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { etc2Fidelity } from "./etc2-reps.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const idsFile = opt("ids-file", null), site = opt("site", null), keyFile = opt("key-file", null), dry = args.includes("--dry");
if (!idsFile || !site || !keyFile) { console.error("usage: node tools/assets/etc2-upload.mjs --ids-file <file> --site <url> --key-file <file> [--dry]"); process.exit(2); }
const key = readFileSync(keyFile, "utf8").trim();
const index = JSON.parse(readFileSync(join(ROOT, "assets", "index.json"), "utf8"));

async function call(method, path, body, type = "application/json") {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(site + path, { signal: AbortSignal.timeout(120_000), method, headers: { "Content-Type": type, "X-Reggie-Key": key }, body: type === "application/json" ? JSON.stringify(body) : body });
      if (response.ok) return response.json();
      if (attempt >= 4 || response.status === 403) throw new Error(`${path}: ${response.status}`);
    } catch (error) { if (attempt >= 4) throw error; }
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

// The ETC2 representations of the listed ids (a representation is ETC2 when its fidelity is a BC one's with the flag set).
const rows = [];
for (const line of readFileSync(idsFile, "utf8").split("\n")) {
  const [id, t] = line.trim().split(/\s+/);
  const type = Number(t);
  const reps = index.reps?.[id];
  if (!reps || (type !== 1 && type !== 63)) continue;
  const mine = {};
  for (const [repKey, rep] of Object.entries(reps)) {
    const fidelity = repKey.split("/").slice(2).join("/");
    // The flagged one is there, and so is the BC one it comes from.
    const bytes = Buffer.from(fidelity, "base64");
    const flagged = (type === 1 && bytes.length === 5 && (bytes[4] & 0x10)) || (type === 63 && bytes.length === 2 && (bytes[0] & 0x08));
    if (!flagged || !existsSync(join(ROOT, "assets", "blobs", rep.hash))) continue;
    mine[repKey] = rep;
  }
  if (Object.keys(mine).length) rows.push([id, mine]);
}
const repCount = rows.reduce((n, [, r]) => n + Object.keys(r).length, 0);
const hashes = new Set(rows.flatMap(([, r]) => Object.values(r).map((x) => x.hash)));
console.log(`${repCount} ETC2 representations of ${rows.length} assets, ${hashes.size} files`);
void etc2Fidelity;
if (dry) process.exit(0);

const missing = new Set();
for (let i = 0; i < rows.length; i += 400) {
  const reps = Object.fromEntries(rows.slice(i, i + 400));
  const answer = await call("POST", "/__host/assets", { ids: {}, hashes: {}, reps });
  for (const hash of answer.missing ?? []) missing.add(hash);
  process.stdout.write(`\rrows sent for ${Math.min(i + 400, rows.length)} of ${rows.length} assets`);
}
const todo = [...missing].filter((hash) => existsSync(join(ROOT, "assets", "blobs", hash)));
console.log(`\n${todo.length} files to send`);
let done = 0, failed = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  while (todo.length) {
    const hash = todo.shift();
    try { await call("PUT", `/__host/blob/${hash}`, readFileSync(join(ROOT, "assets", "blobs", hash)), "application/octet-stream"); done++; }
    catch (error) { failed++; console.log(`\n${hash}: ${error.message}`); }
    if ((done + failed) % 200 === 0) process.stdout.write(`\r${done} sent, ${failed} failed`);
  }
}));
console.log(`\nfiles sent: ${done}, failed: ${failed}`);
