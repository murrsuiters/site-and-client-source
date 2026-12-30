// Uploads the public site's static assets (website/dist/cloudflare/files.tsv, from
// website/tools/build.mjs) into a Workers assets upload session.
//
//   node website/tools/upload.mjs <account id> <file with the upload JWT> [<file with hashes to send>]
//
// The JWT comes from POST .../workers/scripts/<name>/assets-upload-session
// (website/README.md); it only allows this upload, for an hour. Without a
// hashes file every asset is sent. Prints the completion JWT's file, for the
// Worker version's assets.jwt.
import { readFileSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";
import { mimeOf } from "./mime.mjs";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, "website", "dist", "cloudflare");
const [account, jwtFile, hashesFile] = process.argv.slice(2);
if (!account || !jwtFile) {
  console.error("usage: node website/tools/upload.mjs <account id> <jwt file> [hashes file]");
  process.exit(2);
}
const jwt = readFileSync(jwtFile, "utf8").trim();
const wanted = hashesFile ? new Set(readFileSync(hashesFile, "utf8").split(/\s+/).filter(Boolean)) : null;

const files = readFileSync(join(OUT, "files.tsv"), "utf8").trim().split("\n").map((line) => {
  const [path, size, hash, source, offset] = line.split("\t");
  return { path, size: Number(size), hash, source: join(ROOT, source), offset: Number(offset) };
}).filter((f) => !wanted || wanted.has(f.hash));

function bytesOf(file) {
  const buffer = Buffer.alloc(file.size);
  const fd = openSync(file.source, "r");
  try { readSync(fd, buffer, 0, file.size, file.offset); } finally { closeSync(fd); }
  return buffer;
}

// Batches of up to 30 MB (before base64) and 500 files.
const batches = [];
let batch = [], bytes = 0;
for (const file of files) {
  if (batch.length && (bytes + file.size > 30e6 || batch.length >= 500)) { batches.push(batch); batch = []; bytes = 0; }
  batch.push(file);
  bytes += file.size;
}
if (batch.length) batches.push(batch);

let completion = null, sent = 0, done = 0;
async function upload(list) {
  const form = new FormData();
  for (const file of list) {
    // Pieces of a big file are served by the Worker, which sets the type.
    form.append(file.hash, new Blob([bytesOf(file).toString("base64")], { type: file.path.startsWith("/__big/") ? "application/octet-stream" : mimeOf(file.path) }), file.hash);
  }
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/assets/upload?base64=true`, {
      method: "POST", headers: { Authorization: `Bearer ${jwt}` }, body: form
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      if (body.result?.jwt) completion = body.result.jwt;
      sent += list.reduce((sum, f) => sum + f.size, 0);
      console.log(`batch ${++done}/${batches.length} ok (${list.length} files, ${(sent / 1e6).toFixed(1)} MB sent)`);
      return;
    }
    if (attempt >= 4) throw new Error(`upload failed: HTTP ${response.status} ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
    console.log(`batch retry ${attempt} after HTTP ${response.status}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

// Three at a time; the last one's answer carries the completion JWT.
const queue = [...batches];
await Promise.all([1, 2, 3].map(async () => { while (queue.length) await upload(queue.shift()); }));
if (!completion) throw new Error("No completion token came back: was every file of the session sent?");
writeFileSync(join(OUT, "completion.jwt"), completion);
console.log(`all ${files.length} files sent; completion token in website/dist/cloudflare/completion.jwt`);
