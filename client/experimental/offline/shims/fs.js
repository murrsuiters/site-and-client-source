// A file system in memory: what build.mjs packed, the place that was opened,
// and what the game saves (data/, kept by the page: onSave).
import { Buffer } from "buffer";
const files = new Map(), dirs = new Set(["/r"]), open = new Map();
let nextFd = 3, clock = 1, onSave = null;
const at = (path) => (path instanceof URL ? decodeURIComponent(path.pathname) : String(path)).replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
const error = (code, path) => Object.assign(new Error(`${code}: no such file or it cannot be used, '${path}'`), { code });
const entry = (path) => { const f = files.get(at(path)); if (!f) throw error("ENOENT", at(path)); return f; };
export function put(path, bytes) {
  path = at(path);
  files.set(path, { bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length), at: ++clock });
  for (let d = path; (d = d.slice(0, d.lastIndexOf("/"))); ) dirs.add(d);
}
export const saves = (f) => { onSave = f; };
export const existsSync = (path) => files.has(at(path)) || dirs.has(at(path));
export function readFileSync(path, options) { const { bytes } = entry(path), how = options?.encoding ?? options; return typeof how === "string" ? bytes.toString(how) : bytes; }
export function writeFileSync(path, data) { put(path, typeof data === "string" ? Buffer.from(data) : data); saved(at(path)); }
export function appendFileSync() {}
function saved(path) { if (path.startsWith("/r/server/data/") && !/\.(tmp|lock)$/.test(path)) onSave?.(path, files.get(path).bytes); }
export function renameSync(from, to) { const f = entry(from); files.delete(at(from)); put(to, f.bytes); saved(at(to)); }
export function unlinkSync(path) { entry(path); files.delete(at(path)); }
export const mkdirSync = (path) => { dirs.add(at(path)); };
export function statSync(path) {
  const f = files.get(at(path)), dir = !f && dirs.has(at(path));
  if (!f && !dir) throw error("ENOENT", at(path));
  return { size: f?.bytes.length ?? 0, mtimeMs: f?.at ?? 0, isFile: () => Boolean(f), isDirectory: () => dir };
}
export function readdirSync(path, { withFileTypes = false } = {}) {
  const base = `${at(path)}/`, found = new Map();
  if (!dirs.has(at(path))) throw error("ENOENT", at(path));
  for (const [list, isDir] of [[files.keys(), false], [dirs, true]]) for (const p of list) if (p.startsWith(base) && !p.slice(base.length).includes("/")) found.set(p.slice(base.length), isDir);
  const names = [...found.keys()].sort();
  return withFileTypes ? names.map((name) => ({ name, isDirectory: () => found.get(name), isFile: () => !found.get(name) })) : names;
}
export function openSync(path, flags = "r") {
  path = at(path);
  if (flags === "wx" && files.has(path)) throw error("EEXIST", path);
  if (flags[0] === "w") put(path, new Uint8Array(0)); else entry(path);
  open.set(nextFd, path);
  return nextFd++;
}
export const closeSync = (fd) => { open.delete(fd); };
export const fstatSync = (fd) => statSync(open.get(fd));
export function readSync(fd, into, offset = 0, length = into.length - offset, position = 0) {
  const part = entry(open.get(fd)).bytes.subarray(position ?? 0, (position ?? 0) + length);
  into.set(part, offset);
  return part.length;
}
export function writeSync() { throw error("EINVAL", "write"); }
export const promises = {
  readFile: async (...a) => readFileSync(...a), writeFile: async (...a) => writeFileSync(...a), stat: async (...a) => statSync(...a), mkdir: async (...a) => mkdirSync(...a), appendFile: async () => {}
};
export const { readFile, writeFile, stat, mkdir, appendFile } = promises;
export default { existsSync, readFileSync, writeFileSync, promises };
