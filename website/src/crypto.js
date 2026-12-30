// Encryption of the site's records in D1 (accounts, outfits, friends, the
// catalog, players in game). Cloudflare stores D1 encrypted on disk; this
// adds a layer above it, so the database itself, as the dashboard, the API
// or an export show it, holds only ciphertext.
//
// The key is the Worker secret DATA_KEY (32 bytes, base64). It is derived
// from the host's cloudflare-host-key.txt (website/tools/data-key.mjs),
// so that file is also its backup. From it, with HKDF:
//   "records"  AES-256-GCM for records: "v1:" + base64(iv | ciphertext), with
//              the record's place ("accounts:1001") as associated data, so a
//              record can't be moved to another row
//   "lookup"   HMAC-SHA-256 for lookups that need equality only (usernames,
//              session tokens): the value itself is never stored
const PREFIX = "v1:";
const text = (value) => new TextEncoder().encode(value);
let cached = null; // { source, enc, mac } per isolate

async function keys(env) {
  if (cached && cached.source === env.DATA_KEY) return cached;
  if (!env.DATA_KEY) throw new Error("The site's DATA_KEY secret is not set: records can't be read or written.");
  const raw = Uint8Array.from(atob(env.DATA_KEY), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error("DATA_KEY must be 32 bytes, base64.");
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const derive = (info, algorithm, usages) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: text("reggies-client"), info: text(info) }, base, algorithm, false, usages);
  cached = {
    source: env.DATA_KEY,
    enc: await derive("records", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]),
    mac: await derive("lookup", { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign"])
  };
  return cached;
}

const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

/** A JSON value, encrypted for its place (e.g. "accounts:1001"). */
export async function seal(env, place, value) {
  const { enc } = await keys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: text(place) }, enc, text(JSON.stringify(value))));
  const out = new Uint8Array(12 + data.length);
  out.set(iv);
  out.set(data, 12);
  return PREFIX + b64(out);
}

/** The value seal() stored for this place; throws if it was changed or moved. */
export async function open(env, place, sealed) {
  if (typeof sealed !== "string" || !sealed.startsWith(PREFIX)) throw new Error(`not an encrypted record (${place})`);
  const { enc } = await keys(env);
  const raw = Uint8Array.from(atob(sealed.slice(PREFIX.length)), (c) => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: text(place) }, enc, raw.subarray(12));
  return JSON.parse(new TextDecoder().decode(plain));
}
export const isSealed = (value) => typeof value === "string" && value.startsWith(PREFIX);

/** A keyed hash for equality lookups (hex). */
export async function lookupKey(env, kind, value) {
  const { mac } = await keys(env);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", mac, text(`${kind}\n${value}`)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}
