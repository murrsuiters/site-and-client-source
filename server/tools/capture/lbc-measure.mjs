// Walks a Luau v12+ chunk the way lvmload.cpp's lazy loader does and reports
// where the data ends versus the file size. Prints numbers and string text only.
//   node tools/capture/lbc-measure.mjs file.luauc [--strings]
import { readFileSync } from "node:fs";

export function measure(buf) {
  let o = 0;
  const u8 = () => { if (o >= buf.length) throw new Error(`EOF at ${o}`); return buf[o++]; };
  const varint = () => { let r = 0, s = 0, b; do { b = u8(); r |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return r >>> 0; };
  const version = u8();
  if (version === 0) return { version, error: buf.subarray(1).toString("latin1").slice(0, 120) };
  const types = version >= 4 ? u8() : 0;
  if (version < 12) return { version, types, note: "pre-v12, no size prefixes" };
  const strings = [];
  const n = varint();
  for (let i = 0; i < n; i++) { const l = varint(); strings.push(buf.subarray(o, o + l).toString("latin1")); o += l; }
  const afterStrings = o;
  const remap = [];
  if (types === 3) { let idx = u8(); while (idx !== 0) { remap.push([idx, varint()]); idx = u8(); } }
  const protoCount = varint();
  const protos = [];
  for (let i = 0; i < protoCount; i++) { const sz = varint(); protos.push(sz); o += sz; }
  const mainid = varint();
  return { size: buf.length, version, types, stringCount: n, afterStrings, remap, protoCount, protos, mainid,
    end: o, trailer: buf.length - o, strings };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const f of process.argv.slice(2).filter((a) => !a.startsWith("--"))) {
    try {
      const r = measure(readFileSync(f));
      const { strings, ...rest } = r;
      console.log(f.split("/").pop(), JSON.stringify(rest));
      if (process.argv.includes("--strings") && strings) console.log("  strings:", JSON.stringify(strings).slice(0, 600));
    } catch (e) { console.log(f.split("/").pop(), "ERR", e.message); }
  }
}
