// Extracts the HTTP exchanges (kind 10), context notes (kind 9) and console
// lines (kind 11; the game's "[test]" output) from a
// capture made with roblox-capture.user.js, into a JSON file.
//   node tools/capture/capture-http.mjs <capture.bin> <out.json>
// Prints one short line per request (method, status, size, URL without query).
import { readFileSync, writeFileSync } from "node:fs";
import { parseCapture } from "./decode-capture.mjs";

const [file, out] = process.argv.slice(2);
if (!file || !out) {
  console.log("usage: node tools/capture/capture-http.mjs <capture.bin> <out.json>");
  process.exit(1);
}
const records = parseCapture(readFileSync(file));
const http = [];
const notes = [];
const consoleLines = [];
for (const r of records) {
  if (r.kind === 9) notes.push(r.bytes.toString("utf8"));
  if (r.kind === 11) consoleLines.push(r.bytes.toString("utf8"));
  if (r.kind !== 10) continue;
  try { http.push({ t: r.t, ...JSON.parse(r.bytes.toString("utf8")) }); } catch {}
}
// "[test]" lines relayed by the test place's LogRelay RemoteEvent: plain text
// in the send stream (client lines, "C ...") and receive stream ("S ...").
const testLines = [];
const t0 = records[0]?.t ?? 0;
for (const r of records) {
  if (r.kind !== 1 && r.kind !== 2) continue;
  for (const m of r.bytes.toString("latin1").matchAll(/[CS] \[test\][\x20-\x7e]*/g)) {
    testLines.push(`${((r.t - t0) / 1000).toFixed(1).padStart(6)}s ${m[0]}`);
  }
}
writeFileSync(out, JSON.stringify({ notes, console: consoleLines, testLines, http }, null, 1));
for (const h of http) {
  const url = String(h.url).split("?")[0];
  console.log(`${String(h.method).padEnd(6)} ${String(h.status ?? "-").padStart(3)} ${String(h.responseBody?.length ?? 0).padStart(8)}  ${url}`);
}
for (const line of testLines) console.log(line.slice(0, 160));
console.log(`${http.length} requests, ${notes.length} context notes, ${consoleLines.length} console lines, ${testLines.length} [test] lines -> ${out}`);
