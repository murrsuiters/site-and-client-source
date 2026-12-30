// A place's DataStores in one JSON file that several game servers (each in
// its own process, server-pool.mjs) use at the same time.
//
// Before, each server read the file once and later wrote its whole copy
// back: the last server to save erased what the others had saved, and a
// player who moved to another server could read old data. Here:
//   - every value carries the time it was written;
//   - a save takes a lock file, reads the file again, keeps the newer value
//     of each key, and writes the result (a deletion is kept as a marker so
//     an older value doesn't come back);
//   - a read first takes in the file if another server changed it.
// Saves happen SAVE_DELAY_MS after a change, and on exit.
//
// File: { "version": 2, "stores": { "<kind>/<name>/<scope>": { key: { "t": ms, "v": value } | { "t": ms, "d": 1 } } } }.
// Files from before (no version: { id: { key: value } }) are read as written at time 0.
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const SAVE_DELAY_MS = Number(process.env.DATASTORE_SAVE_MS ?? 200);
const LOCK_STALE_MS = 10_000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => Atomics.wait(sleeper, 0, 0, ms);

export class DataStoreFile {
  /** file: the JSON file, or null to keep everything in memory. */
  constructor(file, { log = console.log } = {}) {
    this.file = file;
    this.log = log;
    this.stores = new Map(); // id -> Map(key -> { t, v } | { t, d: 1 })
    this.dirty = new Set(); // "id\u0000key" written here and not saved yet
    this.seen = null; // the file's mtime and size when last read or written
    this.clock = 0;
    this.timer = null;
    this.#refresh();
  }

  /** A time for a new write: never earlier than one already seen. */
  #now() {
    this.clock = Math.max(Date.now(), this.clock + 1);
    return this.clock;
  }

  #stamp() {
    try { const s = statSync(this.file); return `${s.mtimeMs}:${s.size}`; } catch { return null; }
  }

  /** Takes in what is on disk if the file changed since we last looked. */
  #refresh() {
    if (!this.file) return;
    const stamp = this.#stamp();
    if (!stamp || stamp === this.seen) return;
    this.#merge(this.#read());
    this.seen = stamp;
  }

  #read() {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      if (data && data.version === 2 && data.stores) return data.stores;
      // The format from before: plain values, as if written at time 0.
      const out = {};
      for (const [id, entries] of Object.entries(data ?? {})) {
        out[id] = {};
        for (const [key, value] of Object.entries(entries ?? {})) out[id][key] = { t: 0, v: value };
      }
      return out;
    } catch (error) {
      if (existsSync(this.file)) this.log(`[datastore] could not read ${this.file}: ${error.message}`);
      return {};
    }
  }

  /** Keeps the newer entry of each key. */
  #merge(stores) {
    for (const [id, entries] of Object.entries(stores)) {
      const store = this.stores.get(id) ?? this.stores.set(id, new Map()).get(id);
      for (const [key, entry] of Object.entries(entries ?? {})) {
        if (!entry || typeof entry.t !== "number") continue;
        const mine = store.get(key);
        if (!mine || entry.t > mine.t) store.set(key, entry);
        if (entry.t > this.clock) this.clock = entry.t;
      }
    }
  }

  get(id, key) {
    this.#refresh();
    const entry = this.stores.get(id)?.get(key);
    return entry && !entry.d ? entry.v : undefined;
  }

  /** [key, value] of every key of a store that has a value. */
  entries(id) {
    this.#refresh();
    const out = [];
    for (const [key, entry] of this.stores.get(id) ?? []) if (!entry.d) out.push([key, entry.v]);
    return out;
  }

  /** value null or undefined removes the key. */
  set(id, key, value) {
    this.#refresh();
    const store = this.stores.get(id) ?? this.stores.set(id, new Map()).get(id);
    store.set(key, value === null || value === undefined ? { t: this.#now(), d: 1 } : { t: this.#now(), v: value });
    this.dirty.add(`${id}\u0000${key}`);
    if (this.file && !this.timer) {
      this.timer = setTimeout(() => this.save(), SAVE_DELAY_MS);
      this.timer.unref?.();
    }
  }

  /** Writes what changed here, merged with what other servers saved meanwhile. */
  save() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file || !this.dirty.size) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const lock = this.#lock();
    try {
      this.#merge(this.#read());
      const out = {};
      for (const [id, store] of this.stores) {
        if (!store.size) continue;
        out[id] = Object.fromEntries(store);
      }
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 2, stores: out }));
      renameSync(tmp, this.file);
      this.seen = this.#stamp();
      this.dirty.clear();
    } finally {
      if (lock) try { unlinkSync(lock); } catch {}
    }
  }

  /** A lock file only one process can create; a stale one (a crashed server) is taken over. */
  #lock() {
    const lock = `${this.file}.lock`;
    const until = Date.now() + 3000;
    for (;;) {
      try { closeSync(openSync(lock, "wx")); return lock; } catch (error) {
        if (error.code !== "EEXIST") return null;
        try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) { unlinkSync(lock); continue; } } catch { continue; }
        if (Date.now() > until) { this.log(`[datastore] ${lock} is held; saving without it`); return null; }
        sleep(15);
      }
    }
  }
}
