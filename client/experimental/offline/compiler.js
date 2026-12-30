// Luau's compiler (luau/compiler.cpp).
import { Buffer } from "buffer";
import { wasi } from "./wasi.js";
let module = null, x = null;
export function setCompiler(compiled) { module = compiled; }
const text = (p, n) => new TextDecoder().decode(new Uint8Array(x.memory.buffer, p, n));
function start() {
  x = new WebAssembly.Instance(module, { host: { fail: (p, n) => { throw Object.assign(new Error(text(p, n)), { luau: true }); } }, wasi_snapshot_preview1: wasi(() => x.memory) }).exports;
  x._initialize?.();
}
/** The bytecode of a script; an error has the text after a 0 byte as its stdout, like the program's. */
export function compile(source, { client = true, debug = 1 } = {}) {
  if (!x) start();
  const code = typeof source === "string" ? Buffer.from(source) : source;
  try {
    const p = x.c_alloc(code.length), size = x.c_alloc(4);
    new Uint8Array(x.memory.buffer, p, code.length).set(code);
    const out = x.c_compile(p, code.length, client ? 1 : 0, debug, size), n = new DataView(x.memory.buffer).getUint32(size, true);
    const result = Buffer.from(new Uint8Array(x.memory.buffer, out, n).slice());
    x.c_free(p); x.c_free(size); x.c_free(out);
    if (result[0] === 0) throw Object.assign(new Error(result.subarray(1).toString()), { stdout: result });
    return result;
  } catch (error) {
    if (error.stdout) throw error;
    x = null; // an error leaves its memory as it was in the middle of the work
    error.stdout = Buffer.concat([Buffer.of(0), Buffer.from(error.luau ? error.message : `:1: ${error.message}`)]);
    throw error;
  }
}
