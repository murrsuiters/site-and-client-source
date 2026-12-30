// Reads place files with the Node.js reader (tools/rust/place-dump.mjs) and
// with rbx-place (native/place's `place-dump`) and compares the two dumps
// line by line.
//
//   node tools/rust/compare-place.mjs [sets and files] [--data <dir>] [--show N] [--measure]
//
// Sets: --places (places/*.rbxl and vendor/places/Crossroads.rbxl), --rigs
// (client/engine/webclient/content/avatar), --vendor (every model and place under
// client/engine/webclient), --xml-assets N and --bin-assets N (N XML / binary
// models from assets/blobs, chosen evenly by size). --data: the checkout
// whose places/ and assets/ to use (default this one).
// A line with "+" before the property name is something only rbx-place
// reads (the Node.js reader leaves it out): counted as "Rust only", not as
// a difference. Exit code 1 when any file differs.
// --measure: no dumps; time and memory of both readers per file.
// --timeout S: a file's readers are stopped after S seconds (default 900).
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, existsSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUST = join(ROOT, "native", "target", "release", process.platform === "win32" ? "place-dump.exe" : "place-dump");
const NODE_DUMP = join(ROOT, "tools", "rust", "place-dump.mjs");

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const data = option("--data", ROOT);
const show = Number(option("--show", 8));
const measure = args.includes("--measure");

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.rbx[ml]x?$/i.test(name)) out.push(path);
  }
  return out.sort();
}
function head(path, n = 8) {
  const fd = openSync(path, "r"); const b = Buffer.alloc(n); const k = readSync(fd, b, 0, n, 0); closeSync(fd);
  return b.toString("latin1", 0, k);
}
function assets(kind, count) {
  const index = JSON.parse(readFileSync(join(data, "assets", "index.json"), "utf8"));
  const seen = new Set();
  const found = [];
  for (const entry of Object.values(index.ids)) {
    if (!entry?.hash || seen.has(entry.hash)) continue;
    seen.add(entry.hash);
    const path = join(data, "assets", "blobs", entry.hash);
    if (!existsSync(path)) continue;
    const h = head(path);
    const xml = h.startsWith("<roblox") && !h.startsWith("<roblox!");
    if (kind === "xml" ? xml : h === "<roblox!") found.push({ path, size: entry.size ?? statSync(path).size });
  }
  found.sort((a, b) => a.size - b.size || (a.path < b.path ? -1 : 1));
  if (found.length <= count) return found.map((f) => f.path);
  const out = [];
  for (let i = 0; i < count; i++) out.push(found[Math.floor((i * (found.length - 1)) / (count - 1))].path);
  return [...new Set(out)];
}

const files = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--places") {
    files.push(...readdirSync(join(data, "places")).filter((n) => /\.rbxlx?$/.test(n)).sort().map((n) => join(data, "places", n)));
    files.push(join(ROOT, "vendor", "places", "Crossroads.rbxl"));
  } else if (a === "--rigs") files.push(...walk(join(ROOT, "..", "client", "engine", "webclient", "content", "avatar")));
  else if (a === "--vendor") files.push(...walk(join(ROOT, "..", "client", "engine", "webclient")));
  else if (a === "--xml-assets") files.push(...assets("xml", Number(args[++i])));
  else if (a === "--bin-assets") files.push(...assets("bin", Number(args[++i])));
  else if (a === "--data" || a === "--show" || a === "--timeout") i++;
  else if (!a.startsWith("--")) files.push(a);
}
if (!files.length) { console.error("no files (see the header of tools/rust/compare-place.mjs)"); process.exit(2); }
if (!existsSync(RUST)) { console.error(`${RUST} is missing: cd native && cargo build --release`); process.exit(2); }

/** The dump's lines, grouped by instance: yields [id, Map(key -> line)] in order. */
async function* instances(iterator, counts) {
  const lines = { [Symbol.asyncIterator]: () => iterator };
  let id = null, group = new Map();
  for await (const line of lines) {
    counts.lines++;
    if (line.startsWith(".roots\t")) { yield [".roots", new Map([[".roots", line]])]; continue; }
    const t1 = line.indexOf("\t"), t2 = line.indexOf("\t", t1 + 1), t3 = line.indexOf("\t", t2 + 1);
    const lineId = line.slice(0, t1);
    if (lineId !== id) { if (id !== null) yield [id, group]; id = lineId; group = new Map(); }
    const key = line.slice(t2 + 1, t3);
    if (key.startsWith("+")) { counts.rustOnly++; if (counts.rustOnlyKinds.size < 50) counts.rustOnlyKinds.add(`${line.slice(t1 + 1, t2)}.${key.slice(1)} ${line.split("\t")[3]}`); continue; }
    group.set(key, line);
  }
  if (id !== null) yield [id, group];
}

function run(command, argv, label) {
  const child = spawn(command, argv, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => { if (stderr.length < 4000) stderr += d; });
  const done = new Promise((resolve) => child.on("close", (code) => resolve({ code, stderr, label })));
  return { child, done };
}

const numeric = (id) => (id === ".roots" ? -1 : Number(id));

async function compare(file) {
  const node = run(process.execPath, ["--max-old-space-size=12000", NODE_DUMP, file], "node");
  const rust = run(RUST, [file], "rust");
  const nc = { lines: 0, rustOnly: 0, rustOnlyKinds: new Set() }, rc = { lines: 0, rustOnly: 0, rustOnlyKinds: new Set() };
  // Both outputs are read from the start: a line iterator made later misses
  // what was read before it (and the end of a stream that has already ended).
  const lines = (child) => createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const a = instances(lines(node.child), nc);
  const b = instances(lines(rust.child), rc);
  const timer = setTimeout(() => { node.child.kill(); rust.child.kill(); }, Number(option("--timeout", 900)) * 1000);
  const differences = [];
  let count = 0;
  const differ = (text) => { count++; if (differences.length < show) differences.push(text); };
  let x = await a.next(), y = await b.next();
  while (!x.done || !y.done) {
    if (y.done || (!x.done && numeric(x.value[0]) < numeric(y.value[0]))) { differ(`only Node: instance ${x.value[0]} (${x.value[1].size} lines)`); x = await a.next(); continue; }
    if (x.done || numeric(y.value[0]) < numeric(x.value[0])) { differ(`only Rust: instance ${y.value[0]} (${y.value[1].size} lines)`); y = await b.next(); continue; }
    const [ga, gb] = [x.value[1], y.value[1]];
    for (const [key, line] of ga) {
      const other = gb.get(key);
      if (other === undefined) differ(`only Node: ${line.slice(0, 300)}`);
      else if (other !== line) differ(`Node: ${line.slice(0, 300)}\n    Rust: ${other.slice(0, 300)}`);
    }
    for (const [key, line] of gb) if (!ga.has(key)) differ(`only Rust: ${line.slice(0, 300)}`);
    x = await a.next(); y = await b.next();
  }
  const [nd, rd] = await Promise.all([node.done, rust.done]);
  clearTimeout(timer);
  return { file, count, differences, node: nd, rust: rd, nodeLines: nc.lines, rustLines: rc.lines, rustOnly: rc.rustOnly, rustOnlyKinds: rc.rustOnlyKinds };
}

function measureFile(file) {
  const r = spawnSync(RUST, [file, "--measure"], { encoding: "utf8" });
  const n = spawnSync(process.execPath, ["--expose-gc", "--max-old-space-size=12000", NODE_DUMP, file, "--measure"], { encoding: "utf8" });
  const parse = (out) => { try { return JSON.parse(out.stdout.trim().split("\n").pop()); } catch { return { error: (out.stderr || out.stdout).slice(0, 200) }; } };
  return { file, rust: parse(r), node: parse(n) };
}

let failed = 0, totalDiffs = 0, totalRustOnly = 0;
const kinds = new Set();
const started = Date.now();
for (const file of files) {
  if (measure) {
    const m = measureFile(file);
    const f = (x) => (x.error ? `error ${x.error}` : `${x.seconds} s, peak ${x.peakMb} MB, after ${x.rssAfterMb} MB${x.heapMb !== undefined ? ` (JS heap ${x.heapMb} MB)` : ""}${x.storageMb !== undefined ? `, storage ${x.storageMb} MB (strings ${x.stringsMb} of ${x.stringsRawMb}, columns ${x.columnsMb}, instances ${x.instancesMb}; on disk ${x.spilledMb} MB)` : ""}`);
    console.log(`${basename(file)}\n  node: ${f(m.node)}\n  rust: ${f(m.rust)}`);
    continue;
  }
  const r = await compare(file);
  const nodeFailed = r.node.code !== 0, rustFailed = r.rust.code !== 0;
  let status;
  if (nodeFailed && rustFailed) status = "both fail to read it";
  else if (nodeFailed || rustFailed) status = `${nodeFailed ? "Node" : "Rust"} fails: ${(nodeFailed ? r.node : r.rust).stderr.trim().split("\n").slice(-2).join(" / ").slice(0, 300)}`;
  else status = r.count ? `${r.count} differences` : "same";
  const bad = (nodeFailed !== rustFailed) || (!nodeFailed && r.count > 0);
  if (bad) failed++;
  totalDiffs += nodeFailed || rustFailed ? 0 : r.count;
  totalRustOnly += r.rustOnly;
  for (const k of r.rustOnlyKinds) kinds.add(k);
  console.log(`${bad ? "DIFF" : "ok  "} ${basename(file)}: ${status} (${r.nodeLines} Node lines, ${r.rustLines - r.rustOnly} Rust lines + ${r.rustOnly} Rust only)`);
  for (const d of r.differences) console.log(`    ${d}`);
}
if (!measure) {
  console.log(`\n${files.length} files, ${failed} with differences, ${totalDiffs} differences, ${totalRustOnly} Rust-only values (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  if (kinds.size) console.log(`Rust only (some): ${[...kinds].slice(0, 20).join("; ")}`);
}
process.exit(failed ? 1 : 0);
