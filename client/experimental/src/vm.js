// Luau (client/experimental/luau, built from its open source) in the page: starts it, and
// carries values between the scripts and the page (host.cpp has the other half).
import { T, Val } from "./api.js";
import { unzip } from "./wire.js";

const decoder = new TextDecoder(), encoder = new TextEncoder();

export class Vm {
  /** page: { get(id, name), set(id, name, value), call(op, values), source(id), held(id, by), find(id), print(text) } */
  constructor(page) {
    this.page = page; this.names = []; this.at = 0; this.base = 0; this.cap = 0; this.stopped = null;
    this.buffer = null; this.u = null; this.v = null;
  }
  async load(bytes) {
    let x;
    const text = (p, n) => decoder.decode(new Uint8Array(x.memory.buffer, p, n)), view = () => new DataView(x.memory.buffer);
    const name = (p, n, atom) => (atom < 0 ? text(p, n) : this.names[atom] ??= text(p, n));
    // An error thrown by the page becomes the script's error.
    const guard = (f) => { try { return f(); } catch (error) { this.begin(); this.string(String(error?.message ?? error)); if (error?.name !== "Error") console.warn("[scripts] page error", error); return -1; } };
    const host = {
      print: (p, n) => this.page.print(text(p, n)),
      get: (id, p, n, atom) => guard(() => { const v = this.page.get(id >>> 0, name(p, n, atom)); if (typeof v === "symbol") return v === EVENT ? 1 : 2; this.begin(); this.put(v); return 0; }),
      set: (id, p, n, atom) => guard(() => { this.begin(); this.page.set(id >>> 0, name(p, n, atom), this.take()); return 0; }),
      call: (op, count) => guard(() => {
        this.begin();
        const args = []; for (let i = 0; i < count; i++) args.push(this.take());
        const out = this.page.call(op, args);
        this.begin();
        if (out === undefined) return 0;
        if (out instanceof Many) { for (const v of out.list) this.put(v); return out.list.length; }
        this.put(out); return 1;
      }),
      held: (id, by) => this.page.held(id >>> 0, by),
      source: (id, size) => {
        const code = this.page.source(id >>> 0);
        if (!code) return 0;
        const p = x.vm_alloc(code.length); new Uint8Array(x.memory.buffer, p, code.length).set(code); view().setUint32(size, code.length, true);
        return p;
      },
    };
    // The few system calls wasi-libc makes.
    const wasi = {
      clock_time_get: (_id, _precision, out) => { view().setBigUint64(out, BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6)), true); return 0; },
      clock_res_get: (_id, out) => { view().setBigUint64(out, 1000n, true); return 0; },
      fd_write: (_fd, list, count, out) => {
        let n = 0, s = "";
        for (let i = 0; i < count; i++) { const p = view().getUint32(list + i * 8, true), l = view().getUint32(list + i * 8 + 4, true); s += text(p, l); n += l; }
        this.page.print(s); view().setUint32(out, n, true); return 0;
      },
      proc_exit: (code) => { throw new Error(`Luau stopped (${code})`); },
    };
    const module = await WebAssembly.compile(bytes), imports = { host, wasi_snapshot_preview1: {} };
    for (const { module: m, name: n } of WebAssembly.Module.imports(module)) if (m === "wasi_snapshot_preview1") imports[m][n] = wasi[n] ?? (() => 52); // 52: not supported
    this.x = x = (await WebAssembly.instantiate(module, imports)).exports;
    x._initialize?.();
    if (!x.vm_new()) throw new Error("Luau could not start");
    this.word = x.vm_alloc(256);
    return this;
  }
  prelude(code) { const p = this.x.vm_alloc(code.length); new Uint8Array(this.x.memory.buffer, p, code.length).set(code); const r = this.x.vm_prelude(p, code.length); this.x.vm_free(p); if (r) throw new Error("the prelude failed"); }
  /** Tells the scripts about an event of an instance (id 0: one of the prelude's own). */
  fire(id, event, args = []) {
    if (this.stopped) return;
    this.begin();
    for (const v of args) this.put(v);
    const n = encoder.encodeInto(event, new Uint8Array(this.x.memory.buffer, this.word, 256)).written;
    try { this.x.vm_fire(id, this.word, n, args.length); }
    catch (error) { this.stopped = error; this.page.print(`[scripts] stopped: ${error?.message ?? error}`); console.error(error); }
  }
  get used() { return this.x?.vm_memory() ?? 0; }

  // ---- values ----
  begin() {
    const p = this.x.vm_io(0);
    if (this.buffer !== this.x.memory.buffer || p !== this.base) { this.buffer = this.x.memory.buffer; this.base = p; this.u = new Uint8Array(this.buffer, p); this.v = new DataView(this.buffer, p); this.cap = 0; }
    if (!this.cap) this.cap = 65536;
    this.at = 0;
  }
  room(n) {
    if (this.at + n <= this.cap) return;
    this.cap = (this.at + n) * 2;
    const p = this.x.vm_io(this.cap);
    this.buffer = this.x.memory.buffer; this.base = p; this.u = new Uint8Array(this.buffer, p); this.v = new DataView(this.buffer, p);
  }
  f32(a) { for (let i = 0; i < a.length; i++) { this.v.setFloat32(this.at, a[i], true); this.at += 4; } }
  raw(s) {
    const n = s.length; this.room(4 + n * 3);
    if (n < 48) {
      let i = 0; const { u } = this, o = this.at + 4;
      for (; i < n; i++) { const c = s.charCodeAt(i); if (c > 127) break; u[o + i] = c; }
      if (i === n) { this.v.setUint32(this.at, n, true); this.at += 4 + n; return; }
    }
    const { written } = encoder.encodeInto(s, this.u.subarray(this.at + 4, this.at + 4 + n * 3));
    this.v.setUint32(this.at, written, true); this.at += 4 + written;
  }
  string(s) { this.raw(s); }
  put(v) {
    this.room(64);
    const { u } = this;
    switch (typeof v) {
      case "undefined": u[this.at++] = T.NIL; return;
      case "boolean": u[this.at++] = v ? T.YES : T.NO; return;
      case "number": u[this.at++] = T.NUMBER; this.v.setFloat64(this.at, v, true); this.at += 8; return;
      case "string": u[this.at++] = T.STRING; this.raw(v); return;
    }
    if (v === null) { u[this.at++] = T.NIL; return; }
    if (v.className !== undefined) { this.page.push?.(v); u[this.at++] = T.INSTANCE; this.v.setUint32(this.at, v.id, true); this.at += 4; return; }
    if (v instanceof Val) { this.val(v); return; }
    if (v instanceof Uint8Array) { this.room(8 + v.length); this.u[this.at++] = T.BUFFER; this.v.setUint32(this.at, v.length, true); this.u.set(v, this.at + 4); this.at += 4 + v.length; return; }
    const list = Array.isArray(v);
    const entries = list ? v : v instanceof Map ? [...v] : Object.entries(v);
    u[this.at++] = list ? T.ARRAY : T.DICT;
    this.v.setUint32(this.at, entries.length, true); this.at += 4;
    if (list) for (const e of entries) this.put(e); else for (const [k, e] of entries) { this.put(k); this.put(e); }
  }
  val({ t, v, e }) {
    if (t === T.INSTANCE) { this.put(v ? this.page.find(v) : null); return; }
    if (t === T.NIL || v === null || v === undefined) { this.u[this.at++] = T.NIL; return; }
    this.u[this.at++] = t;
    switch (t) {
      case T.VECTOR: case T.COLOR: case T.CFRAME: case T.UDIM: case T.VECTOR2: case T.RANGE: case T.RECT: this.f32(v); return;
      case T.UDIM2: this.f32(v[0]); this.f32(v[1]); return;
      case T.BRICK: this.v.setUint32(this.at, v, true); this.at += 4; return;
      case T.ENUM: this.v.setUint16(this.at, e, true); this.v.setInt32(this.at + 2, v, true); this.at += 6; return;
      case T.FONT: this.raw(v.family); this.v.setUint16(this.at, v.weight, true); this.v.setUint16(this.at + 2, v.style, true); this.at += 4; return;
      case T.NUMBERS: case T.COLORS: this.v.setUint32(this.at, v.length, true); this.at += 4; for (const k of v) { this.room(16); this.f32(k); } return;
    }
    throw new Error(`no value of type ${t}`);
  }
  floats(n) { const a = new Array(n); for (let i = 0; i < n; i++) { a[i] = this.v.getFloat32(this.at, true); this.at += 4; } return a; }
  text() { const n = this.v.getUint32(this.at, true), s = decoder.decode(this.u.subarray(this.at + 4, this.at + 4 + n)); this.at += 4 + n; return s; }
  take() {
    const t = this.u[this.at++];
    switch (t) {
      case T.NIL: return null;
      case T.NO: return false;
      case T.YES: return true;
      case T.NUMBER: { const v = this.v.getFloat64(this.at, true); this.at += 8; return v; }
      case T.STRING: return this.text();
      case T.INSTANCE: { const id = this.v.getUint32(this.at, true); this.at += 4; return this.page.find(id); }
      case T.VECTOR: case T.COLOR: return new Val(t, this.floats(3));
      case T.CFRAME: return new Val(t, this.floats(12));
      case T.UDIM: case T.VECTOR2: case T.RANGE: return new Val(t, this.floats(2));
      case T.RECT: return new Val(t, this.floats(4));
      case T.UDIM2: return new Val(t, [this.floats(2), this.floats(2)]);
      case T.BRICK: { const v = this.v.getUint32(this.at, true); this.at += 4; return new Val(t, v); }
      case T.ENUM: { const e = this.v.getUint16(this.at, true), v = this.v.getInt32(this.at + 2, true); this.at += 6; return new Val(t, v, e); }
      case T.FONT: { const family = this.text(), weight = this.v.getUint16(this.at, true), style = this.v.getUint16(this.at + 2, true); this.at += 4; return new Val(t, { family, weight, style }); }
      case T.NUMBERS: case T.COLORS: { const n = this.v.getUint32(this.at, true); this.at += 4; return new Val(t, Array.from({ length: n }, () => this.floats(t === T.NUMBERS ? 3 : 4))); }
      case T.BUFFER: { const n = this.v.getUint32(this.at, true), b = this.u.slice(this.at + 4, this.at + 4 + n); this.at += 4 + n; return b; }
      case T.ARRAY: { const n = this.v.getUint32(this.at, true); this.at += 4; const a = []; for (let i = 0; i < n; i++) a.push(this.take()); return a; }
      case T.DICT: { const n = this.v.getUint32(this.at, true); this.at += 4; const m = {}; for (let i = 0; i < n; i++) { const k = this.take(); m[k?.className ? k.id : k] = this.take(); } return m; }
    }
    throw new Error(`no value of type ${t}`);
  }
}
/** What get() answers for an event and for a method. */
export const EVENT = Symbol("event"), METHOD = Symbol("method");
/** Several results of one call. */
export class Many { constructor(...list) { this.list = list; } }

/** A script's code as the server packs it (server/gameserver/script-codec.mjs): "RSB1", its size, zstd; every byte turned with a key the first four give away. */
export function unpack(bytes) {
  const key = [0, 1, 2, 3].map((i) => ((bytes[i] ^ "RSB1".charCodeAt(i)) - i * 41) & 0xff), plain = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) plain[i] = bytes[i] ^ ((key[i % 4] + i * 41) & 0xff);
  const size = new DataView(plain.buffer).getUint32(4, true), code = unzip(plain.subarray(8), size);
  return size >= 280 ? code.subarray(0, size - 24) : code; // (long ones end in a checksum)
}
