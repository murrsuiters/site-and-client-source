// ETC2 versions of the images and texture packs the store already holds in BC (iOS texture formats).
//
//   node tools/assets/etc2-reps.mjs --ids-file <file of "assetId type" lines> [--limit N]
//   node tools/assets/etc2-reps.mjs --all [--types 63]     every image / texture pack in assets/index.json (this PC)
//
// With the alt's cookie (roblox-cookie.txt, "Set Cookie.bat", or ROBLOX_COOKIE) the ones Roblox only gives to a signed-in account
// come too: most of the site's texture packs and many images say NOT_AUTHENTICATED without it.
//
// A GPU without BC texture compression (every iPhone before the 15 Pro, most Androids) asks the asset store for the same
// textures with one more bit in the fidelity: images (type 1) have 0x10 in the last of their 5 bytes ("/////AE=" -> "/////BE="),
// texture packs (type 63) 0x08 in the first of their 2 ("IEA=" -> "KEA="). Seen with client/tools/mobile-demo NO_BC=1 and
// ASSET_REP_LOG. Roblox serves those files (no cookie needed for public ones), so for each BC representation in assets/index.json
// of the listed ids this fetches the ETC2 one from assetdelivery and stores it as assets/blobs/<hash> + index.reps, as extract.mjs
// does. tools/assets/etc2-upload.mjs sends them to the site.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { robloxCookie } from "./cookie.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIR = join(ROOT, "assets");
const INDEX = join(DIR, "index.json");

/** The ETC2 fidelity of a BC one (base64 of the bytes), or null when it already is one / the length is unknown. */
export function etc2Fidelity(type, fidelity) {
  const bytes = Buffer.from(fidelity, "base64");
  if (type === 1 && bytes.length === 5) { if (bytes[4] & 0x10) return null; bytes[4] |= 0x10; }
  else if (type === 63 && bytes.length === 2) { if (bytes[0] & 0x08) return null; bytes[0] |= 0x08; }
  else return null;
  return bytes.toString("base64");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
  const idsFile = opt("ids-file", null);
  const all = args.includes("--all");
  const types = new Set((opt("types", "1,63") ?? "1,63").split(",").map(Number));
  const limit = Number(opt("limit", 0)) || Infinity;
  if (!idsFile && !all) { console.error("usage: node tools/assets/etc2-reps.mjs --ids-file <file> | --all [--types 1,63] [--limit N]"); process.exit(2); }
  const COOKIE = robloxCookie();
  console.log(COOKIE ? "with the cookie" : "no cookie: only what Roblox gives without a login");

  const index = JSON.parse(readFileSync(INDEX, "utf8"));
  index.reps ??= {};
  const save = () => { writeFileSync(INDEX + ".tmp", JSON.stringify(index, null, 1)); renameSync(INDEX + ".tmp", INDEX); };
  mkdirSync(join(DIR, "blobs"), { recursive: true });

  const wanted = [];
  const lines = all ? Object.entries(index.ids).filter(([, e]) => types.has(e.assetTypeId)).map(([id, e]) => `${id} ${e.assetTypeId}`) : readFileSync(idsFile, "utf8").split("\n");
  for (const line of lines) {
    const [id, t] = line.trim().split(/\s+/);
    const type = Number(t);
    if (!id || (type !== 1 && type !== 63) || !types.has(type)) continue;
    const reps = index.reps[id];
    if (!reps) continue;
    for (const [key, rep] of Object.entries(reps)) {
      const m = /^(ktx2)\/(\d+)\/(.*)$/.exec(key);
      if (!m) continue;
      const fidelity = etc2Fidelity(type, m[3]);
      if (!fidelity) continue;
      const etcKey = `ktx2/${m[2]}/${fidelity}`;
      if (reps[etcKey]) continue;
      wanted.push({ id, type, format: "ktx2", majorVersion: m[2], fidelity, key: etcKey });
    }
  }
  const todo = wanted.slice(0, limit);
  console.log(`${wanted.length} ETC2 representations to fetch${todo.length < wanted.length ? ` (first ${todo.length})` : ""}`);

  let done = 0, failed = 0;
  const failures = {};
  for (let i = 0; i < todo.length; i += 50) {
    const chunk = todo.slice(i, i + 50);
    const body = { assets: chunk.map((r, n) => ({ requestId: String(n), asset: { assetId: Number(r.id) }, version: { stable: {} },
      assetType: r.type === 63 ? "TexturePack" : "Image",
      representation: { priorityList: [{ format: r.format, majorVersion: r.majorVersion, fidelity: r.fidelity }], doNotFallbackToBaseline: true } })) };
    let answers = [];
    for (let attempt = 1; attempt <= 4 && !answers.length; attempt++) {
      try {
        const headers = { "Content-Type": "application/json", "User-Agent": "Roblox/WinInet" };
        if (COOKIE) headers.Cookie = `.ROBLOSECURITY=${COOKIE}`;
        const response = await fetch("https://assetdelivery.roblox.com/v3/assets/batch", { method: "POST", headers, body: JSON.stringify(body) });
        if (response.status === 429) { await new Promise((r) => setTimeout(r, 3000 * attempt)); continue; }
        answers = response.ok ? (await response.json()).assets ?? [] : [];
      } catch { await new Promise((r) => setTimeout(r, 1000 * attempt)); }
    }
    await Promise.all(chunk.map(async (r, n) => {
      const answer = answers.find((a) => a.requestId === String(n));
      if (!answer?.location || answer.errors?.length) { failed++; const why = answer?.errors?.[0]?.code ?? "no answer"; failures[why] = (failures[why] ?? 0) + 1; return; }
      try {
        const response = await fetch(answer.location);
        if (!response.ok) { failed++; failures[`http ${response.status}`] = (failures[`http ${response.status}`] ?? 0) + 1; return; }
        let data = Buffer.from(await response.arrayBuffer());
        if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data);
        const hash = /\/([0-9a-f]{32})(?:\?|$)/i.exec(answer.location)?.[1] ?? createHash("md5").update(data).digest("hex");
        writeFileSync(join(DIR, "blobs", hash), data);
        (index.reps[r.id] ??= {})[r.key] = { hash, size: data.length, specifier: answer.contentRepresentationSpecifier ?? { format: r.format, majorVersion: r.majorVersion, fidelity: r.fidelity } };
        done++;
      } catch { failed++; failures.error = (failures.error ?? 0) + 1; }
    }));
    if ((i / 50) % 10 === 9) { save(); process.stdout.write(`\r${done} stored, ${failed} failed of ${todo.length}`); }
  }
  save();
  process.stdout.write(`\n${done} ETC2 representations stored, ${failed} failed${failed ? " " + JSON.stringify(failures) : ""}\n`);
}
