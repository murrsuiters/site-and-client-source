// Publishes this checkout's program files as an update for the host PC (server/tools/host-update.mjs): uploads the files the site doesn't
// have yet (R2, by SHA-256) and the signed manifest. Host Online downloads it within 10 minutes (or at once on "update") and
// installs it at its next restart: when nobody is playing, or at once with --now.
//
//   node website/tools/publish-update.mjs [--now] [--notes "what changed"] [--dry-run]
//
// Needs git (the files are the tracked ones) and cloudflare-host-key.txt.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_FILE, safePath, sign } from "../../server/tools/host-update.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const site = JSON.parse(readFileSync(join(ROOT, "website", "site.json"), "utf8"));
const SITE = (process.env.PUBLIC_ORIGIN || site.url).replace(/\/+$/, "");
const key = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "server", "cloudflare-host-key.txt"), "utf8").trim();

// What the PC runs: the tracked files, without what only the build machine uses (the Rust sources: the .exe and the Linux binary
// are tracked) and the test recordings. server/vendor/ is in; the npm packages are not (Setup.bat and the server install get them with npm); a
// file over MAX_FILE (WebClient.wasm) is left out: mirror.mjs joins it from client/engine/webclient-wasm-parts/.
const SKIP = /^server\/(native|logs|places|tools\/winbuild)\/|^client\/(docs|windows|launcher|tools)\/|^website\/dist\//;
// git ls-files -s: "<mode> <object> <stage>\t<path>"; 100755 = a program.
const listing = execFileSync("git", ["ls-files", "-s", "-z"], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }).toString().split("\0").filter(Boolean);
const executable = new Set(listing.filter((line) => line.startsWith("100755")).map((line) => line.split("\t")[1]));
const tracked = listing.map((line) => line.split("\t")[1]);
const files = {};
const tooBig = [];
for (const path of tracked) {
  if (SKIP.test(path) || !safePath(path)) continue;
  let st;
  try { st = statSync(join(ROOT, path)); } catch { continue; }
  if (!st.isFile()) continue;
  if (st.size > MAX_FILE) { tooBig.push(path); continue; }
  files[path] = { sha256: createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex"), size: st.size, ...(executable.has(path) ? { exec: true } : {}) };
}
const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT }).toString().trim() ? "+" : "";
const now = new Date();
// The version names the moment, the commit and the files' contents (two releases never share it).
const contents = createHash("sha256").update(Object.entries(files).map(([p, e]) => `${p}\t${e.sha256}`).sort().join("\n")).digest("hex").slice(0, 8);
const version = `${now.toISOString().slice(0, 19).replace(/[-:T]/g, "")}-${commit}${dirty}-${contents}`;
const release = { version, published: now.toISOString(), restart: flag("--now") ? "now" : "when-empty", notes: value("--notes") ?? "", files };
const manifest = JSON.stringify(release);
console.log(`update ${version}: ${Object.keys(files).length} files, ${(Object.values(files).reduce((s, e) => s + e.size, 0) / 1e6).toFixed(1)} MB${tooBig.length ? `; left out (over ${MAX_FILE / 1048576} MB): ${tooBig.join(", ")}` : ""}`);
if (flag("--dry-run")) process.exit(0);

const H = { "X-Reggie-Key": key };
// Which files the site lacks: POST the manifest first (409 lists them), upload those, post again.
async function post() {
  const response = await fetch(`${SITE}/__host/update`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ manifest, signature: sign(manifest, key) }) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
let answer = await post();
if (answer.status === 409) {
  const missing = new Set(answer.body.missing ?? []);
  const byHash = new Map(Object.entries(files).map(([path, e]) => [e.sha256, path]));
  console.log(`uploading ${missing.size} file(s) the site doesn't have ...`);
  const queue = [...missing];
  let done = 0;
  // Eight uploads at a time.
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let hash = queue.shift(); hash; hash = queue.shift()) {
      const path = byHash.get(hash);
      for (let attempt = 1; ; attempt++) {
        const response = await fetch(`${SITE}/__host/update-file/${hash}`, { method: "PUT", headers: H, body: readFileSync(join(ROOT, path)) }).catch((e) => ({ ok: false, status: e.message }));
        if (response.ok) break;
        if (attempt === 4) throw new Error(`${path}: HTTP ${response.status}`);
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
      if (++done % 500 === 0) console.log(`  ${done}/${missing.size}`);
    }
  }));
  answer = await post();
}
if (answer.status !== 200) throw new Error(`the site refused the update: HTTP ${answer.status} ${JSON.stringify(answer.body)}`);
console.log(`published update ${version} (${release.restart === "now" ? "the PC restarts its servers as soon as it has it" : "the PC restarts its servers when nobody is playing"})`);
