// Bytes a game server keeps on disk instead of in memory (K.5, K.8): union
// geometry, packed ServerStorage blobs. They are written once to a file of
// this process (in the system's temporary folder, removed with the
// process) and read back when needed; the system's file cache keeps the
// ones in use at hand without counting them as this process's memory.
// SPILL=memory keeps everything in memory.
import { openSync, closeSync, unlinkSync, writeSync, readSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

let file = undefined;
function spillFile() {
  if (file !== undefined) return file;
  file = null;
  if (process.env.SPILL === "memory") return file;
  try {
    const path = join(tmpdir(), `rblx-spill-${process.pid}-${randomBytes(6).toString("hex")}.bin`);
    const fd = openSync(path, "w+");
    // Linux: gone at once (kept while open); Windows: when the process exits.
    let unlinked = false;
    try { unlinkSync(path); unlinked = true; } catch {}
    if (!unlinked) process.once("exit", () => { try { closeSync(fd); unlinkSync(path); } catch {} });
    file = { fd, size: 0, written: 0 };
  } catch (error) {
    console.log(`[spill] kept in memory: ${error.message}`);
  }
  return file;
}

/** Where some bytes are in the spill file. */
export class StoredBytes {
  constructor(at, length) { this.at = at; this.length = length; }
  /** The bytes, read from the file. */
  read() {
    const out = Buffer.allocUnsafe(this.length);
    readSync(file.fd, out, 0, this.length, this.at);
    return out;
  }
}

/** The bytes kept on disk (a StoredBytes), or the bytes themselves if there is no spill file or they are small. */
export function spill(bytes, minimum = 4096) {
  const f = spillFile();
  if (!f || bytes.length < minimum) return bytes;
  writeSync(f.fd, bytes, 0, bytes.length, f.size);
  const stored = new StoredBytes(f.size, bytes.length);
  f.size += bytes.length;
  return stored;
}

/** A Buffer for bytes that may be stored. */
export const bytesOf = (value) => (value instanceof StoredBytes ? value.read() : value);

/** How much is on disk (MEMORY_REPORT). */
export const spilled = () => file?.size ?? 0;
