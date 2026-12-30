// Compares the stock join reply in a capture (made with roblox-capture.user.js)
// with the join script this server builds, field by field. Secret-looking
// values (tokens, tickets, keys, signatures) are shown only as their length.
//   node tools/capture/compare-join.mjs <capture.bin>
import { readFileSync } from "node:fs";
import { parseCapture } from "./decode-capture.mjs";
import { buildJoinScript } from "../../gameserver/join.mjs";

const SECRET = /token|ticket|key|signature|secret|cookie|auth|session/i;
const show = (key, value) => {
  if (value === undefined) return "(absent)";
  if (typeof value === "string" && SECRET.test(key) && value.length) return `<${value.length} chars>`;
  const text = JSON.stringify(value);
  return text.length > 100 ? text.slice(0, 100) + "…" : text;
};
const tryJson = (text) => { try { return JSON.parse(text); } catch { return undefined; } };

const file = process.argv[2];
if (!file) { console.log("usage: node tools/capture/compare-join.mjs <capture.bin>"); process.exit(1); }
const http = parseCapture(readFileSync(file)).filter((r) => r.kind === 10)
  .map((r) => tryJson(r.bytes.toString("utf8"))).filter(Boolean);
const join = http.find((h) => /\/v1\/join-game(\?|$)/.test(String(h.url).split("#")[0]) && h.responseBody);
if (!join) { console.log("no join-game response in this capture"); process.exit(2); }
const stock = tryJson(join.responseBody);
console.log(`stock join-game: status ${join.status}, top-level keys: ${Object.keys(stock ?? {}).join(", ")}`);
const stockScript = stock?.joinScript ?? tryJson(stock?.joinScript ?? "");
const ours = buildJoinScript({});

function compare(a, b, path = "") {
  const keys = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].sort();
  for (const key of keys) {
    const name = path + key;
    let x = a?.[key], y = b?.[key];
    // Some fields hold JSON in a string (NetStackConfig): compare inside.
    if (typeof x === "string" && x.startsWith("{")) x = tryJson(x) ?? x;
    if (typeof y === "string" && y.startsWith("{")) y = tryJson(y) ?? y;
    if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x)) { compare(x, y, name + "."); continue; }
    const same = JSON.stringify(x) === JSON.stringify(y);
    const bothSecret = SECRET.test(key) && typeof x === "string" && typeof y === "string";
    if (same) continue;
    const mark = x === undefined ? "only ours " : y === undefined ? "only stock" : bothSecret ? "secret    " : "differs   ";
    console.log(`${mark} ${name}: stock ${show(key, x)} | ours ${show(key, y)}`);
  }
}
compare(stockScript, ours);

// Flags: the settings the stock client downloaded vs our snapshot.
const settings = http.find((h) => /settings\/application\/WebClientApp/.test(h.url) && h.responseBody);
if (settings) {
  const live = tryJson(settings.responseBody);
  const snap = JSON.parse(readFileSync(new URL("../../../client/engine/client-settings/application-WebClientApp.json", import.meta.url)));
  const A = snap.applicationSettings ?? snap, B = live?.applicationSettings ?? live ?? {};
  const diff = Object.keys(B).filter((k) => String(A[k]) !== String(B[k]));
  console.log(`settings: stock client has ${Object.keys(B).length} flags, ${diff.length} differ from our snapshot`);
}
