// What the server's Node code expects to find around it, in a web worker.
import { Buffer } from "buffer";
export { Buffer };
globalThis.Buffer = Buffer;
export const process = { env: { SPILL: "memory", RECORD_CACHE: "memory", JOIN_DUMP: "0" }, argv: ["node", "/r/worker"], platform: "browser", pid: 1, version: "v22.0.0", versions: {}, exitCode: 0,
  memoryUsage: () => ({ rss: 0, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0 }), cwd: () => "/r", on() {}, once() {}, off() {}, exit() {},
  hrtime: { bigint: () => BigInt(Math.round(performance.now() * 1e6)) }, nextTick: (f, ...a) => queueMicrotask(() => f(...a)) };
globalThis.process = process;
// A page opened from a file has no shared memory; server/gameserver/datastore-file.mjs only sleeps with it while another server saves, and there is none.
globalThis.SharedArrayBuffer ??= ArrayBuffer;
const waiting = [], { port1, port2 } = new MessageChannel();
port1.onmessage = () => waiting.shift()?.();
export const setImmediate = (f, ...a) => { waiting.push(() => f(...a)); port2.postMessage(0); };
globalThis.setImmediate = setImmediate;
Number.prototype.unref ??= function () { return this; }; // (timers are numbers here)
crypto.randomUUID ??= () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = [...b].map((v) => v.toString(16).padStart(2, "0")).join(""); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
