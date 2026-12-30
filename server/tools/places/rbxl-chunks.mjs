// Reading a binary place file's chunks (shared by the inspect and strip tools).
//   header: "<roblox!" 89 ff 0d 0a 1a 0a, u16 version, i32 classes, i32 instances, 8 reserved
//   chunk:  4-byte name, u32 compressed length, u32 length, u32 reserved, data
//           (compressed length 0: raw; zstd if it starts 28 b5 2f fd; else LZ4 block)
import { zstdDecompressSync } from "node:zlib";

export function lz4Block(src, outLen) {
  const out = Buffer.alloc(outLen);
  let i = 0, o = 0;
  while (i < src.length) {
    const token = src[i++];
    let lit = token >> 4;
    if (lit === 15) { let b; do { b = src[i++]; lit += b; } while (b === 255); }
    src.copy(out, o, i, i + lit); i += lit; o += lit;
    if (i >= src.length) break;
    const offset = src[i] | (src[i + 1] << 8); i += 2;
    let len = token & 15;
    if (len === 15) { let b; do { b = src[i++]; len += b; } while (b === 255); }
    len += 4;
    for (let k = 0; k < len; k++) { out[o] = out[o - offset]; o++; }
  }
  if (o !== outLen) throw new Error(`lz4: ${o} of ${outLen} bytes`);
  return out;
}

export function readChunks(file) {
  if (file.subarray(0, 8).toString("latin1") !== "<roblox!") throw new Error("not a binary place file");
  const header = file.subarray(0, 32);
  const chunks = [];
  let at = 32;
  while (at < file.length) {
    const name = file.subarray(at, at + 4).toString("latin1");
    const clen = file.readUInt32LE(at + 4), len = file.readUInt32LE(at + 8);
    const start = at + 16, end = start + (clen || len);
    const raw = file.subarray(at, end); // the whole chunk as stored
    let data;
    if (clen === 0) data = file.subarray(start, end);
    else if (file.readUInt32BE(start) === 0x28b52ffd) data = zstdDecompressSync(file.subarray(start, end));
    else data = lz4Block(file.subarray(start, end), len);
    chunks.push({ name, raw, data });
    at = end;
    if (name === "END\0") break;
  }
  return { header, chunks, tail: file.subarray(at) };
}

// One stored chunk, uncompressed.
export function writeChunk(name, data) {
  const head = Buffer.alloc(16);
  head.write(name, 0, "latin1");
  head.writeUInt32LE(0, 4);
  head.writeUInt32LE(data.length, 8);
  return Buffer.concat([head, data]);
}

export const readString = (buf, at) => { const n = buf.readUInt32LE(at); return [buf.subarray(at + 4, at + 4 + n).toString("latin1"), at + 4 + n]; };

// Interleaved arrays: byte j of value i sits at j * count + i.
export function deinterleave(buf, at, count, width) {
  const values = [];
  for (let i = 0; i < count; i++) { const v = Buffer.alloc(width); for (let j = 0; j < width; j++) v[j] = buf[at + j * count + i]; values.push(v); }
  return values;
}
export function interleave(values, width) {
  const out = Buffer.alloc(values.length * width);
  values.forEach((v, i) => { for (let j = 0; j < width; j++) out[j * values.length + i] = v[j]; });
  return out;
}
// Referent arrays: interleaved big-endian zigzag i32, each a delta from the one before.
const unzig = (u) => (u >>> 1) ^ -(u & 1);
const zig = (n) => ((n << 1) ^ (n >> 31)) >>> 0;
export function readReferents(buf, at, count) {
  let acc = 0;
  return deinterleave(buf, at, count, 4).map((v) => (acc += unzig(v.readUInt32BE(0))));
}
export function writeReferents(refs) {
  let prev = 0;
  return interleave(refs.map((r) => { const v = Buffer.alloc(4); v.writeUInt32BE(zig(r - prev)); prev = r; return v; }), 4);
}

// LZ4 block compression (greedy, 64 K window), the format Roblox writes.
// The last 5 bytes are always literals and no match starts in the last 12.
export function lz4Compress(src) {
  const n = src.length;
  const out = Buffer.alloc(n + Math.ceil(n / 255) + 64);
  let o = 0, anchor = 0, i = 0;
  const table = new Int32Array(1 << 16).fill(-1);
  const length = (extra) => { while (extra >= 255) { out[o++] = 255; extra -= 255; } out[o++] = extra; };
  const emit = (litEnd, offset, matchLen) => {
    const lit = litEnd - anchor;
    const token = o++;
    out[token] = (Math.min(lit, 15) << 4) | (matchLen ? Math.min(matchLen - 4, 15) : 0);
    if (lit >= 15) length(lit - 15);
    src.copy(out, o, anchor, litEnd); o += lit;
    if (!matchLen) return;
    out[o++] = offset & 255; out[o++] = offset >> 8;
    if (matchLen - 4 >= 15) length(matchLen - 4 - 15);
  };
  const limit = n - 12;
  while (i < limit) {
    const v = src.readUInt32LE(i);
    const h = (Math.imul(v, 2654435761) >>> 16) & 0xffff;
    const ref = table[h];
    table[h] = i;
    if (ref >= 0 && i - ref <= 65535 && src.readUInt32LE(ref) === v) {
      let len = 4;
      while (i + len < n - 5 && src[ref + len] === src[i + len]) len++;
      emit(i, i - ref, len);
      i += len; anchor = i;
    } else i++;
  }
  emit(n, 0, 0);
  return out.subarray(0, o);
}
