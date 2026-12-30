// The public site's data key (Worker secret DATA_KEY, website/src/crypto.js),
// derived from the host key, so cloudflare-host-key.txt is also its backup:
//   DATA_KEY = base64(HKDF-SHA-256(host key, salt "reggies-client", info "data-key", 32 bytes))
//
//   node website/tools/data-key.mjs <output file>   writes it to a file (mode 600)
//   node website/tools/data-key.mjs --secrets <output file>   writes { HOST_KEY_HASH, DATA_KEY } for "wrangler secret bulk" (HOST-IT-YOURSELF.md)
//
// Anyone with this key and a copy of the site's database can read accounts,
// outfits, friends and the catalog: keep both files private. Changing the
// host key changes this key; the site's records would then need encrypting
// again with the new one.
import { createHash, hkdfSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export function dataKey(hostKey) {
  return Buffer.from(hkdfSync("sha256", Buffer.from(hostKey, "utf8"), Buffer.from("reggies-client"), Buffer.from("data-key"), 32)).toString("base64");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const secrets = process.argv[2] === "--secrets", out = process.argv[secrets ? 3 : 2];
  if (!out) { console.error("usage: node website/tools/data-key.mjs [--secrets] <output file>"); process.exit(2); }
  const hostKey = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "server", "cloudflare-host-key.txt"), "utf8").trim();
  const hash = createHash("sha256").update(`register:${hostKey}`).digest("hex");
  writeFileSync(out, secrets ? JSON.stringify({ HOST_KEY_HASH: hash, DATA_KEY: dataKey(hostKey) }) : dataKey(hostKey), { mode: 0o600 });
  console.log(`${secrets ? "secrets" : "data key"} written to ${out}`);
}
