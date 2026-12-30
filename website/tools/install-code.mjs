// Makes a one-time install command for a new Linux server (website/app/vps-install.client.sh), valid 24 hours:
//
//   node website/tools/install-code.mjs
//   -> curl -fsSL https://reggies-client.com/install/<code> | sudo bash
//
// The host key travels encrypted under the code (AES-256-GCM, key sha256("install:" + code)); the site stores only that and
// sha256("install-id:" + code), so neither the site nor anyone without the code can read it. The install removes it when done.
import { createCipheriv, createHash, randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = JSON.parse(readFileSync(join(ROOT, "website", "site.json"), "utf8"));
const SITE = (process.env.PUBLIC_ORIGIN || site.url).replace(/\/+$/, "");
const key = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "server", "cloudflare-host-key.txt"), "utf8").trim();

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const code = Array.from({ length: 28 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
const iv = randomBytes(12);
const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(`install:${code}`).digest(), iv);
const data = Buffer.concat([cipher.update(key, "utf8"), cipher.final(), cipher.getAuthTag()]);
const id = createHash("sha256").update(`install-id:${code}`).digest("hex");
const response = await fetch(`${SITE}/__host/install-code`, { method: "POST", headers: { "X-Reggie-Key": key, "Content-Type": "application/json" },
  body: JSON.stringify({ id, iv: iv.toString("base64"), data: data.toString("base64") }) });
if (!response.ok) throw new Error(`the site refused: HTTP ${response.status} ${await response.text()}`);
console.log(`curl -fsSL ${SITE}/install/${code} | sudo bash`);
