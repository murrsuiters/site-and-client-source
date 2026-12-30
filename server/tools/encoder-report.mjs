// Encoder coverage report: loads each place on a fresh
// server and lists the properties the client never gets, most common first.
//   node tools/encoder-report.mjs [placeId ...]     (default: every known place)
// Output: logs/encoder-report.txt (and logs/encoder-report-<placeId>.txt).
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { readFileSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
let places = process.argv.slice(2).filter((a) => /^\d+$/.test(a));
if (!places.length) {
  places = ["1818"];
  try { places.push(...Object.keys(JSON.parse(readFileSync(join(ROOT, "places", "places.json"), "utf8")))); } catch {}
}
try {
  await fetch("http://localhost:8080/", { signal: AbortSignal.timeout(1000) });
  console.log("port 8080 is already in use; stop the running host first");
  process.exit(1);
} catch {}
const server = spawn("node", ["server.mjs"], { cwd: ROOT, stdio: ["ignore", openSync(join(ROOT, "logs", "encoder-report-server.log"), "w"), "ignore"] });
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch("http://localhost:8080/")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  for (const placeId of places) {
    const response = await fetch(`http://localhost:8080/api/prepare?placeId=${placeId}`);
    console.log(`place ${placeId}: ${response.status}`);
  }
} finally { server.kill(); }
const last = join(ROOT, "logs", `encoder-report-${places.at(-1)}.txt`);
if (existsSync(last)) {
  const text = readFileSync(last, "utf8");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(ROOT, "logs", "encoder-report.txt"), text.replace(/\(place \d+, all places loaded so far\)/, `(places ${places.join(", ")})`));
  console.log(text.split("\n").slice(0, 40).join("\n"));
}
