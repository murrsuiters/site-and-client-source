// A join on the Node.js and on the Rust game server, record by record
//: both engines are started through the real server pool
// for each place (join-capture.mjs), the same players join (same tickets'
// data: userId, name, avatar), and every record the server sends on the
// reply stream is compared byte for byte. Where two records differ, both are
// decoded (gameserver/dump.mjs: classes, properties, shared strings; zstd
// blocks decompressed) to show the first difference.
//
//   node tools/rust/join-compare.mjs [--places 1818,9000001] [--players 2] [--keep <dir>]
//   node tools/rust/join-compare.mjs --files a.bin b.bin      (two captures)
//   node tools/rust/join-compare.mjs --describe a.bin         (one capture, decoded)
//   node tools/rust/join-compare.mjs --scripts [--engines node,rust] [--places ...]
//
// Both run with SERVER_SCRIPTS=0 unless --scripts. Without scripts the join
// is deterministic in Node.js (two captures of one place are the same
// bytes). With --scripts the join also carries what the scripts built
// (live replication's catch-up), whose timing can differ between runs: then
// besides the records that are the same byte for byte, the decoded items
// (instances with their properties, property changes) are compared as a
// whole, in any order ("items only in ..."); --engines node,node measures
// how much two Node.js runs differ.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPTS = process.argv.includes("--scripts");
if (!SCRIPTS) process.env.SERVER_SCRIPTS = "0";
else {
  delete process.env.SERVER_SCRIPTS;
  // The raw players send nothing after joining: they must not time out
  // (a player leaving changes what a later join gets).
  process.env.SESSION_TIMEOUT ??= "600000";
}
process.env.JOIN_DUMP ??= "0";
const { decodePacket, schemaIndex } = await import(`${ROOT}/gameserver/dump.mjs`);
const { readDescriptors } = await import(`${ROOT}/gameserver/world-replication.mjs`);
const schema = schemaIndex(readDescriptors(readFileSync(`${ROOT}/gameserver/schema/version-1ef59424f70d4932.bin`)));

export function readCapture(file) {
  const b = readFileSync(file), out = [];
  for (let at = 0; at < b.length;) { const n = b.readUInt32LE(at); out.push(b.subarray(at + 4, at + 4 + n)); at += 4 + n; }
  return out;
}

/** A packet's 0x8D blocks decompressed (the rest as it is), to tell compression from content. */
function inflate(packet) {
  if (packet[0] !== 0xf1) return packet;
  const parts = [packet.subarray(0, 1)];
  let at = 1;
  while (at < packet.length) {
    const item = packet[at];
    if (item === 0x8d && at + 13 <= packet.length) {
      const count = packet.readUInt32LE(at + 1), size = packet.readUInt32LE(at + 5);
      parts.push(Buffer.of(0x8d), packet.subarray(at + 1, at + 5), zstdDecompressSync(packet.subarray(at + 13, at + 13 + size)));
      at += 13 + size;
    } else { parts.push(packet.subarray(at)); break; }
  }
  return Buffer.concat(parts);
}

function describe(packet) {
  let lines;
  try { lines = decodePacket(packet, schema); } catch (error) { lines = [{ kind: "error", error: error.message }]; }
  return lines.map((l) => JSON.stringify(l));
}

const name = (p) => p[0] === 0xf1 ? `F1 ${p[1].toString(16)}` : p[0].toString(16);

/** Compares two captures; returns { same, lines } (lines: what differs). */
export function compareCaptures(a, b, { labels = ["node", "rust"], limit = 6 } = {}) {
  const lines = [];
  let differences = 0, same = 0;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    if (x && y && x.equals(y)) { same++; continue; }
    differences++;
    if (differences > limit) continue;
    if (!x || !y) { lines.push(`record ${i}: only ${x ? labels[0] : labels[1]} has it (${name(x ?? y)}, ${(x ?? y).length} bytes)`); continue; }
    const ix = inflate(x), iy = inflate(y);
    const sameContent = ix.equals(iy);
    lines.push(`record ${i} (${name(x)} ${x.length} bytes / ${name(y)} ${y.length} bytes): ${sameContent ? "same content, compressed differently" : "content differs"}`);
    if (sameContent) continue;
    const dx = describe(x), dy = describe(y);
    for (let k = 0; k < Math.max(dx.length, dy.length); k++) {
      if (dx[k] === dy[k]) continue;
      lines.push(`  line ${k} ${labels[0]}: ${(dx[k] ?? "(none)").slice(0, 600)}`);
      lines.push(`  line ${k} ${labels[1]}: ${(dy[k] ?? "(none)").slice(0, 600)}`);
      if (dx[k] && dy[k]) {
        // The first differing property.
        try {
          const px = JSON.parse(dx[k]).properties ?? {}, py = JSON.parse(dy[k]).properties ?? {};
          for (const key of new Set([...Object.keys(px), ...Object.keys(py)])) {
            if (JSON.stringify(px[key]) !== JSON.stringify(py[key])) lines.push(`    ${key}: ${JSON.stringify(px[key])} vs ${JSON.stringify(py[key])}`);
          }
        } catch {}
      }
      break;
    }
  }
  return { same: differences === 0, sameRecords: same, differences, total: n, lines };
}

/**
 * Two captures' decoded items as multisets (order left out): how many of
 * each side's items the other has. Instances are named by their path
 * (parent names and their own, from the records), not their ids: what
 * scripts make is numbered in creation order, which timing changes.
 */
export function compareContent(a, b, { labels = ["node", "rust"], limit = 8 } = {}) {
  const items = (records) => {
    const decoded = [];
    for (const r of records) {
      try { decoded.push(...decodePacket(r, schema)); } catch (error) { decoded.push({ kind: "error", error: error.message }); }
    }
    const info = new Map();
    for (const l of decoded) if (l.kind === "record" && l.id !== undefined) info.set(l.id, { name: l.name ?? l.className, parent: l.parent });
    const path = (id, depth = 0) => {
      const i = info.get(id);
      if (!i || depth > 64) return `#${id}`;
      return i.parent === undefined || i.parent === null || !info.has(i.parent) ? `${i.name}` : `${path(i.parent, depth + 1)}/${i.name}`;
    };
    const refs = (v) => {
      if (Array.isArray(v)) return v.map(refs);
      if (v && typeof v === "object") {
        if ("ref" in v && Object.keys(v).length === 1) return { ref: v.ref === null || v.ref === undefined ? null : path(v.ref) };
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, refs(x)]));
      }
      return v;
    };
    const counts = new Map();
    for (const l of decoded) {
      const n = { ...l };
      if (n.id !== undefined) n.id = path(n.id);
      if (n.parent !== undefined && n.parent !== null) n.parent = path(n.parent);
      if (n.properties) n.properties = refs(n.properties);
      if (n.value !== undefined) n.value = refs(n.value);
      const k = JSON.stringify(n);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  };
  const x = items(a), y = items(b);
  const only = (p, q) => { const out = []; let n = 0; for (const [k, c] of p) { const d = c - (q.get(k) ?? 0); if (d > 0) { n += d; if (out.length < limit) out.push(k.slice(0, 400)); } } return { n, out }; };
  const ox = only(x, y), oy = only(y, x);
  let total = 0; for (const c of x.values()) total += c;
  return { total, onlyA: ox.n, onlyB: oy.n, lines: [...ox.out.map((l) => `only ${labels[0]}: ${l}`), ...oy.out.map((l) => `only ${labels[1]}: ${l}`)] };
}

const arg = (k, fallback) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : fallback; };
if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes("--describe")) {
    const records = readCapture(arg("describe"));
    records.forEach((r, i) => {
      const d = describe(r);
      console.log(`#${i} ${name(r)} ${r.length} bytes: ${d.length} lines; ${d.slice(0, Number(arg("lines", 3))).join(" | ").slice(0, 400)}`);
    });
    process.exit(0);
  }
  if (process.argv.includes("--files")) {
    const i = process.argv.indexOf("--files");
    const result = compareCaptures(readCapture(process.argv[i + 1]), readCapture(process.argv[i + 2]));
    console.log(`${result.same ? "SAME" : "DIFFERENT"}: ${result.sameRecords}/${result.total} records identical`);
    for (const line of result.lines) console.log(line);
    process.exit(result.same ? 0 : 1);
  }
  const { captureJoins } = await import("./join-capture.mjs");
  const places = arg("places", "1818,9000001,9000002,9000003").split(",");
  const count = Number(arg("players", "2"));
  const keep = arg("keep", null);
  if (keep) mkdirSync(keep, { recursive: true });
  const players = Array.from({ length: count }, (_, i) => ({ userId: i + 1, userName: i ? `Player${i + 1}` : "local" }));
  // Two engines (node,rust), or more (node,node,rust: every pair compared).
  const engines = arg("engines", "node,rust").split(",");
  const labels = engines.map((e, i) => engines.filter((x) => x === e).length > 1 ? `${e}#${engines.slice(0, i + 1).filter((x) => x === e).length}` : e);
  let failed = 0;
  for (const place of places) {
    const runs = [];
    // With scripts, places whose scripts never go quiet are captured until 5 s after the completion tags.
    for (const engine of engines) runs.push(await captureJoins({ engine, place, players, ...(SCRIPTS ? { afterCompleteMs: 5000 } : {}) }));
    console.log(`place ${place}: ready ${runs.map((r, i) => `${labels[i]} ${r.readyMs} ms`).join(", ")}`);
    for (let p = 0; p < count; p++) {
      if (keep) runs.forEach((run, i) => {
        writeFileSync(join(keep, `${labels[i]}-${place}-p${p + 1}.bin`), Buffer.concat(run.players[p].records.flatMap((r) => { const n = Buffer.alloc(4); n.writeUInt32LE(r.length); return [n, r]; })));
      });
      for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
        const pair = [labels[i], labels[j]];
        const a = runs[i].players[p].records, b = runs[j].players[p].records;
        const result = compareCaptures(a, b, { labels: pair });
        const bytes = (x) => x.reduce((s, r) => s + r.length, 0);
        console.log(`  player ${p + 1} ${pair.join(" / ")}: ${result.same ? "SAME" : "DIFFERENT"} ${result.sameRecords}/${result.total} records identical (${bytes(a)} / ${bytes(b)} bytes; join ${runs[i].players[p].ms} / ${runs[j].players[p].ms} ms, complete at ${runs[i].players[p].completeMs} / ${runs[j].players[p].completeMs} ms)`);
        if (SCRIPTS) {
          const content = compareContent(a, b, { labels: pair });
          console.log(`    items: ${content.total} from ${pair[0]}; only ${pair[0]} ${content.onlyA}, only ${pair[1]} ${content.onlyB}`);
          for (const line of content.lines) console.log(`    ${line}`);
        } else for (const line of result.lines) console.log(`    ${line}`);
        if (!result.same) failed++;
      }
    }
  }
  console.log(failed ? `${failed} joins differ` : "every join is the same, byte for byte");
  process.exit(failed ? 1 : 0);
}
