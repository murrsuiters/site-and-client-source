// The rest of Node's modules, as far as the server uses them here.
import { Buffer } from "buffer";
import { decompress } from "fzstd";
import { deflateSync, inflateSync, gunzipSync as gunzip } from "fflate";
import { compile } from "../compiler.js";
export { spawn } from "../child.js";
const own = (u) => Buffer.from(u.buffer, u.byteOffset, u.length);
export const constants = { ZSTD_c_compressionLevel: 100 };
export const zstdDecompressSync = (data) => own(decompress(data));
/** A zstd frame of stored blocks: nothing leaves the phone, so there is nothing to gain from making it small. */
export function zstdCompressSync(data) {
  if (typeof data === "string") data = Buffer.from(data);
  const MOST = 128 * 1024, blocks = Math.max(1, Math.ceil(data.length / MOST)), out = Buffer.alloc(9 + blocks * 3 + data.length);
  out.set([0x28, 0xb5, 0x2f, 0xfd, 0xa0]);
  out.writeUInt32LE(data.length, 5);
  let o = 9;
  for (let i = 0; i < blocks; i++) {
    const part = data.subarray(i * MOST, (i + 1) * MOST), head = (part.length << 3) | (i === blocks - 1 ? 1 : 0);
    out[o++] = head & 255; out[o++] = (head >> 8) & 255; out[o++] = head >> 16;
    out.set(part, o); o += part.length;
  }
  return out;
}
export const deflateRawSync = (data, { level = 6 } = {}) => own(deflateSync(data, { level }));
export const inflateRawSync = (data) => own(inflateSync(data));
export const gunzipSync = (data) => own(gunzip(data));
export const fileURLToPath = (url) => decodeURIComponent(new URL(url).pathname);
export const pathToFileURL = (path) => new URL(`file://${path}`);
const tidy = (path) => { const out = []; for (const p of path.split("/")) { if (p === "..") out.pop(); else if (p && p !== ".") out.push(p); } return `/${out.join("/")}`; };
export const join = (...parts) => tidy(parts.join("/"));
export const resolve = (...parts) => tidy(parts.reduce((all, p) => (p.startsWith("/") ? p : `${all}/${p}`), "/r"));
export const dirname = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
export const basename = (path) => path.slice(path.lastIndexOf("/") + 1);
export const tmpdir = () => "/tmp";
export const randomBytes = (n) => own(crypto.getRandomValues(new Uint8Array(n)));
export const createHash = () => { throw new Error("not in the page"); };
export const createRequire = () => () => { throw new Error("not in the page"); };
export const performance = globalThis.performance;
export const createInterface = ({ input }) => ({ on(_event, f) { input.line = f; } });
export function execFileSync(_file, flags, { input }) { return compile(input, { client: !flags.includes("--raw"), debug: Number(flags.find((f) => f.startsWith("-g"))?.slice(2) ?? 1) }); }
export const createSocket = () => { throw new Error("not in the page"); };
export default Object.assign(function assert(ok, text) { if (!ok) throw new Error(text ?? "assertion failed"); }, { ok(v, text) { if (!v) throw new Error(text ?? "assertion failed"); }, createSocket, randomUUID: () => crypto.randomUUID(), randomBytes });
